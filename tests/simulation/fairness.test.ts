import { describe, expect, it } from 'vitest';
import { Agent, AgentState, type CustomerIntent } from '../../src/simulation/agent';
import { createScenarioConfig, DEFAULT_CONFIG, minghuLunchPeak } from '../../src/simulation/config';
import { SimulationEngine } from '../../src/simulation/engine';
import { createScenarioLayout, getScenarioSeatCapacity } from '../../src/simulation/layout';
import { selectWindowByPreference } from '../../src/simulation/routing';
import { runEngineUntil, stepEngine } from '../utils';

const pickupPolicies = ['shared-priority', 'dedicated', 'timed-slots'] as const;

function chooseAtWindow(engine: SimulationEngine, index: number, initialIntent: CustomerIntent) {
  const agent = new Agent(engine.layout.windows[index].queueStart, 80, 100, {
    initialIntent,
    windowPreferences: index === 0 ? [0] : [index, 0],
  });
  agent.state = AgentState.ChoosingWindow;
  engine.agents.push(agent);
  engine.stats.totalEntered++;
  return agent;
}

describe('queue capacity', () => {
  it('uses a slower open window when the preferred queue is full', () => {
    const choice = selectWindowByPreference(
      { windowPreferences: [0, 1], queueTolerance: 0 },
      [
        { index: 0, queueLength: 1, queueCapacity: 1, serviceMean: 1 },
        { index: 1, queueLength: 1, queueCapacity: 2, serviceMean: 8 },
      ],
    );

    expect(choice.windowIndex).toBe(1);
  });

  it('declines to assign an agent when all queues are full', () => {
    const choice = selectWindowByPreference(
      { windowPreferences: [0, 1], queueTolerance: 5 },
      [
        { index: 0, queueLength: 1, queueCapacity: 1, serviceMean: 1 },
        { index: 1, queueLength: 2, queueCapacity: 2, serviceMean: 8 },
      ],
    );

    expect(choice.windowIndex).toBe(-1);
  });

  it('counts a capacity turnaway once without exceeding queue capacity', () => {
    const engine = new SimulationEngine({ ...DEFAULT_CONFIG, windowCount: 1, arrivalRate: 0 });
    const window = engine.layout.windows[0];
    window.queueCapacity = 1;
    const first = chooseAtWindow(engine, 0, 'walkIn');
    const second = chooseAtWindow(engine, 0, 'walkIn');

    stepEngine(engine, 1, 0.25);

    expect(first.state).toBe(AgentState.Ordering);
    expect(second.state).toBe(AgentState.Leaving);
    expect(second.assignedWindow).toBe(-1);
    expect(engine.getWindowLoads()[0].queueLength).toBe(1);
    expect(engine.stats.totalLeft).toBe(1);
    expect(engine.stats.totalQueueRejections).toBe(1);

    stepEngine(engine, 8, 0.25);
    expect(engine.stats.totalLeft).toBe(1);
  });
});

describe('seat allocation', () => {
  it('keeps an available seat usable after a diner runs out of patience', () => {
    const engine = new SimulationEngine({ ...DEFAULT_CONFIG, seatCount: 1, arrivalRate: 0 });
    const impatient = new Agent({ x: 4, z: 4 }, 3, 0.25);
    const waiting = new Agent({ x: 4, z: 4 }, 3, 20);
    impatient.state = AgentState.FindingSeat;
    waiting.state = AgentState.FindingSeat;
    engine.agents.push(impatient, waiting);
    engine.stats.totalEntered = 2;

    stepEngine(engine, 1, 0.25);

    expect(impatient.state).toBe(AgentState.Leaving);
    expect(impatient.assignedSeat).toBe(-1);
    expect(waiting.assignedSeat).toBe(0);
    expect(engine.layout.seats[0].occupied).toBe(true);
    expect(engine.stats.totalSeatFailures).toBe(1);
    expect(engine.stats.totalLeft).toBe(0);
  });

  it('keeps expanded Minghu seating inside the dining hall', () => {
    const layout = createScenarioLayout(minghuLunchPeak, 120);
    const capacity = getScenarioSeatCapacity(minghuLunchPeak);

    expect(capacity).toBe(78);
    expect(layout.seats).toHaveLength(capacity);
    expect(new Set(layout.seats.map(({ position }) => `${position.x},${position.z}`)).size).toBe(capacity);
    for (const { position } of layout.seats) {
      expect(position.x).toBeGreaterThanOrEqual(0.5);
      expect(position.x).toBeLessThanOrEqual(layout.width - 0.5);
      expect(position.z).toBeGreaterThanOrEqual(0.5);
      expect(position.z).toBeLessThanOrEqual(layout.depth - 0.5);
    }
  });
});

describe('seeded simulation', () => {
  it('replays positions, states and statistics in independent engines with the same seed', () => {
    const config = {
      ...DEFAULT_CONFIG,
      seed: 1234,
      arrivalRate: 2,
      windowCount: 2,
      seatCount: 10,
    };
    const first = new SimulationEngine(config);
    const second = new SimulationEngine(config);

    stepEngine(first, 80, 0.25);
    stepEngine(second, 80, 0.25);

    expect(first.stats.totalEntered).toBeGreaterThan(0);
    expect(first.agents).toEqual(second.agents);
    expect(first.stats).toEqual(second.stats);
  });

  it('gives every pickup policy the same finite arrival stream and initial cohorts', () => {
    const engines = pickupPolicies.map((pickupPolicy) => new SimulationEngine({
      ...DEFAULT_CONFIG,
      pickupPolicy,
      seed: 1234,
      arrivalRate: 2,
      arrivalCutoffSeconds: 12.25,
      preorderShare: 0.5,
      timedSlotCapacity: 1,
      moveSpeed: 30,
      diningTime: 3,
      seatCount: 8,
      windowCount: 2,
      collectHeatmap: false,
    }));

    const arrivalStreams = engines.map((engine) => {
      stepEngine(engine, 160, 0.25);
      expect(engine.stats.totalEntered).toBe(24);
      const { walkIn, preorder } = engine.getCohortResults();
      expect(walkIn.arrived).toBeGreaterThan(0);
      expect(preorder.arrived).toBeGreaterThan(0);
      expect(walkIn.arrived + preorder.arrived).toBe(engine.stats.totalEntered);
      return engine.agents.map(({
        enteredAtTime, initialIntent, maxPatience, windowPreferences, queueTolerance, serviceVariation, diningDuration,
      }) => ({
        enteredAtTime, initialIntent, maxPatience, windowPreferences, queueTolerance, serviceVariation, diningDuration,
      }));
    });

    expect(arrivalStreams[1]).toEqual(arrivalStreams[0]);
    expect(arrivalStreams[2]).toEqual(arrivalStreams[0]);
  });
});

describe('pickup policies', () => {
  it.each([
    ['shared-priority', ['alreadyServing', 'firstPreorder', 'secondPreorder', 'firstWalkIn', 'secondWalkIn']],
    ['timed-slots', ['alreadyServing', 'firstWalkIn', 'firstPreorder', 'secondWalkIn', 'secondPreorder']],
  ] as const)('uses the correct service order under %s', (pickupPolicy, expected) => {
    const engine = new SimulationEngine({
      ...DEFAULT_CONFIG,
      pickupPolicy,
      arrivalRate: 0,
      windowCount: 1,
      collectHeatmap: false,
    });
    const alreadyServing = chooseAtWindow(engine, 0, 'walkIn');
    stepEngine(engine, 1, 0.25);
    expect(alreadyServing.state).toBe(AgentState.Ordering);

    const patrons = {
      alreadyServing,
      firstWalkIn: chooseAtWindow(engine, 0, 'walkIn'),
      firstPreorder: chooseAtWindow(engine, 0, 'preorder'),
      secondWalkIn: chooseAtWindow(engine, 0, 'walkIn'),
      secondPreorder: chooseAtWindow(engine, 0, 'preorder'),
    };
    const serviceOrder = new Set<string>();
    engine.start();
    for (let step = 0; step < 240 && serviceOrder.size < expected.length; step++) {
      for (const [name, agent] of Object.entries(patrons)) {
        if (agent.state === AgentState.Ordering) serviceOrder.add(name);
      }
      engine.step(0.25);
    }
    engine.pause();

    expect([...serviceOrder]).toEqual(expected);
  });

  it.each([0, 2])('reassigns window six and preserves staffing with %i extra windows', (extraWindows) => {
    const config = { ...createScenarioConfig(minghuLunchPeak, extraWindows), arrivalCutoffSeconds: 0 };
    const shared = new SimulationEngine({ ...config, pickupPolicy: 'shared-priority' });
    const dedicated = new SimulationEngine({ ...config, pickupPolicy: 'dedicated' });
    const timed = new SimulationEngine({ ...config, pickupPolicy: 'timed-slots' });
    const pickupIndex = 5;
    const walkIn = chooseAtWindow(dedicated, pickupIndex, 'walkIn');
    const preorder = chooseAtWindow(dedicated, 0, 'preorder');

    stepEngine(dedicated, 1, 0.25);

    const staff = (engine: SimulationEngine) => engine.layout.windows.map(
      ({ id, position, queueCapacity, serviceMean, serviceStd }) => ({
        id, position, queueCapacity, serviceMean, serviceStd,
      }),
    );
    expect(staff(dedicated)).toEqual(staff(shared));
    expect(staff(timed)).toEqual(staff(shared));
    expect(dedicated.layout.windows.filter((window) => window.preorderOnly).map((window) => window.id))
      .toEqual([pickupIndex]);
    expect(preorder.assignedWindow).toBe(pickupIndex);
    expect(walkIn.assignedWindow).toBe(0);
  });

  it('enforces the cap for each time slot and keeps overflow in its original cohort', () => {
    const engine = new SimulationEngine({
      ...DEFAULT_CONFIG,
      pickupPolicy: 'timed-slots',
      arrivalRate: 2,
      arrivalCutoffSeconds: 5.75,
      preorderShare: 1,
      timedSlotSeconds: 2,
      timedSlotCapacity: 1,
      moveSpeed: 80,
    });

    stepEngine(engine, 40, 0.25);

    const reserved = engine.agents.filter((agent) => agent.isMobileOrder);
    const slots = new Set(reserved.map((agent) => Math.floor(agent.enteredAtTime / 2)));
    expect(reserved).toHaveLength(3);
    expect([...slots]).toEqual([0, 1, 2]);
    expect(engine.stats.slotFallbacks).toBe(engine.stats.totalEntered - reserved.length);
    expect(engine.getCohortResults().walkIn.arrived).toBe(0);
    expect(engine.getCohortResults().preorder.arrived).toBe(engine.stats.totalEntered);
  });

  it('uses the faster of two preferred windows for timed-slot guidance', () => {
    const config = { ...DEFAULT_CONFIG, arrivalRate: 0, windowCount: 2 };
    const shared = new SimulationEngine({ ...config, pickupPolicy: 'shared-priority' });
    const timed = new SimulationEngine({ ...config, pickupPolicy: 'timed-slots' });
    for (const engine of [shared, timed]) {
      const serving = chooseAtWindow(engine, 0, 'walkIn');
      stepEngine(engine, 1, 0.25);
      expect(serving.state).toBe(AgentState.Ordering);
    }
    const patron = new Agent({ x: 10, z: 10 }, 3, 90, { windowPreferences: [0, 1] });

    expect(shared.chooseWindowForAgent(patron).windowIndex).toBe(0);
    expect(timed.chooseWindowForAgent(patron)).toMatchObject({
      windowIndex: 1, estimatedWait: 0,
    });
  });
});

describe('pickup accounting', () => {
  it('records entry-to-service wait at pickup and counts a later seat failure separately', () => {
    const engine = new SimulationEngine({
      ...DEFAULT_CONFIG,
      pickupPolicy: 'shared-priority',
      arrivalRate: 2,
      arrivalCutoffSeconds: 0.75,
      preorderShare: 1,
      windowCount: 1,
      seatCount: 0,
      serviceTime: 3,
      maxPatience: 18,
      moveSpeed: 80,
      collectHeatmap: false,
    });

    expect(runEngineUntil(engine, (current) => current.agents[0]?.state === AgentState.Ordering, 10, 0.25))
      .toBe(true);
    const agent = engine.agents[0];
    const wait = engine.stats.elapsedTime - agent.enteredAtTime;
    expect(wait).toBeGreaterThan(0);
    expect(engine.stats.pendingPickup).toBe(1);
    expect(engine.getCohortResults().preorder.waits).toEqual([]);

    expect(runEngineUntil(engine, () => agent.state === AgentState.FindingSeat, 10, 0.25)).toBe(true);
    expect(engine.getCohortResults().preorder).toEqual({
      arrived: 1, pickedUp: 1, abandoned: 0, waits: [wait],
    });
    expect(engine.stats.pendingPickup).toBe(0);

    expect(runEngineUntil(engine, () => agent.state === AgentState.Left, 40, 0.25)).toBe(true);
    expect(engine.stats.totalEntered).toBe(1);
    expect(engine.stats.totalPickedUp).toBe(1);
    expect(engine.stats.totalSeatFailures).toBe(1);
    expect(engine.stats.totalLeft).toBe(0);
    expect(engine.stats.totalServed).toBe(0);
  });
});
