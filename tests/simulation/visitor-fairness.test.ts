import { describe, expect, it } from 'vitest';
import type { Agent } from '../../src/simulation/agent';
import { DEFAULT_CONFIG } from '../../src/simulation/config';
import { SimulationEngine } from '../../src/simulation/engine';
import { stepEngine } from '../utils';

function arrivalProfile(agent: Agent) {
  return {
    id: agent.id,
    source: agent.source,
    enteredAtTime: agent.enteredAtTime,
    initialIntent: agent.initialIntent,
    maxPatience: agent.maxPatience,
    windowPreferences: agent.windowPreferences,
    queueTolerance: agent.queueTolerance,
    serviceVariation: agent.serviceVariation,
    diningDuration: agent.diningDuration,
  };
}

describe('visitor batches with fair pickup policies', () => {
  it('keeps visitor-only batches after the normal arrival cutoff out of original diner metrics', () => {
    const engine = new SimulationEngine({
      ...DEFAULT_CONFIG,
      arrivalRate: 0,
      arrivalCutoffSeconds: 0,
      visitorBatches: [{ atSecond: 2, count: 6 }, { atSecond: 3, count: 2 }],
      preorderShare: 0,
      windowCount: 1,
      moveSpeed: 30,
      serviceTime: 30,
      collectHeatmap: false,
    });
    engine.layout.windows[0].queueCapacity = 1;

    stepEngine(engine, 40, 0.25);

    expect(engine.stats.visitorsEntered).toBe(8);
    expect(engine.stats.totalEntered).toBe(8);
    expect(engine.stats.totalLeft).toBeGreaterThan(0);
    expect(engine.stats.originalDinersEntered).toBe(0);
    expect(engine.stats.originalDinersAbandonedQueue).toBe(0);
    expect(engine.originalDinerWaitP95).toBeNull();
    expect(engine.visitorWaitP95).not.toBeNull();
    expect(engine.visitorQueueAbandonRate).toBe(engine.stats.totalLeft / 8);
    engine.reset();
    expect(engine.visitorWaitP95).toBeNull();
    expect(engine.visitorQueueAbandonRate).toBeNull();
  });

  it.each(['shared-priority', 'dedicated', 'timed-slots'] as const)(
    'preserves the original arrival sample and counts both sources under %s',
    (pickupPolicy) => {
      const config = {
        ...DEFAULT_CONFIG,
        pickupPolicy,
        seed: 1234,
        arrivalRate: 2,
        arrivalCutoffSeconds: 8,
        preorderShare: 0.5,
        windowCount: 2,
        seatCount: 10,
        moveSpeed: 30,
        diningTime: 3,
        collectHeatmap: false,
      };
      const baseline = new SimulationEngine(config);
      const withVisitors = new SimulationEngine({
        ...config,
        visitorBatches: [{ atSecond: 1.5, count: 4 }, { atSecond: 3, count: 3 }],
      });

      stepEngine(baseline, 120, 0.25);
      stepEngine(withVisitors, 120, 0.25);

      expect(withVisitors.stats.originalDinersEntered).toBe(16);
      expect(withVisitors.stats.visitorsEntered).toBe(7);
      expect(withVisitors.stats.totalEntered).toBe(23);
      expect(baseline.visitorWaitP95).toBeNull();
      expect(new Set(withVisitors.agents.map(({ id }) => id)).size).toBe(23);
      expect(withVisitors.agents.filter(({ source }) => source === 'diner').map(arrivalProfile))
        .toEqual(baseline.agents.map(arrivalProfile));

      const cohorts = withVisitors.getCohortResults();
      expect(cohorts.walkIn.arrived + cohorts.preorder.arrived).toBe(23);
      expect(withVisitors.stats.originalDinersAbandonedQueue)
        .toBeLessThanOrEqual(withVisitors.stats.originalDinersEntered);
      expect(withVisitors.stats.heatmap).toEqual([]);
      expect(withVisitors.stats.hotspots).toEqual([]);

      const originalArrivals = withVisitors.agents.map(arrivalProfile);
      const originalCohorts = withVisitors.getCohortResults();
      withVisitors.reset();
      stepEngine(withVisitors, 120, 0.25);
      expect(withVisitors.agents.map(arrivalProfile)).toEqual(originalArrivals);
      expect(withVisitors.getCohortResults()).toEqual(originalCohorts);
      expect(withVisitors.stats.visitorsEntered).toBe(7);
    },
  );
});
