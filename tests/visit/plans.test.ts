import { expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/simulation/config';
import { SimulationEngine } from '../../src/simulation/engine';
import { comparePlans, recommendedPlan } from '../../src/visit/plans';
import { updateState } from '../../src/visit/state';
import type { VisitState } from '../../src/visit/state';

it('injects each crossed batch once and repeats them from zero after reset', () => {
  const engine = new SimulationEngine({ ...DEFAULT_CONFIG, arrivalRate: 0, visitorBatches: [
    { atSecond: 4, count: 3 }, { atSecond: 2, count: 2 },
  ] });
  engine.start();
  engine.step(1.5);
  expect(engine.stats.visitorsEntered).toBe(0);
  engine.step(1);
  expect(engine.stats.visitorsEntered).toBe(2);
  engine.step(2);
  engine.step(1);
  expect(engine.stats.visitorsEntered).toBe(5);
  expect(engine.stats.originalDinersEntered).toBe(0);
  expect(engine.agents.every((agent) => agent.source === 'visitor')).toBe(true);
  expect(engine.originalDinerWaitP95).toBeNull();
  engine.reset();
  engine.start();
  engine.step(4.5);
  expect(engine.stats.visitorsEntered).toBe(5);
});

it('splits an odd group with the extra visitor in the first batch and publishes a single-arrival plan as one task', async () => {
  const [single, split] = await comparePlans(31);
  expect([single.visitors, split.visitors]).toEqual([31, 31]);
  expect(split.groups.map((group) => group.count)).toEqual([16, 15]);
  const state: VisitState = {
    visits: [{ id: 'test', name: '验收团', count: 31, date: '2026-11-30', status: 'pending' }],
    tasks: [], ratings: [], credits: [], redemptions: [],
  };
  const published = updateState(state, { type: 'publish', visitId: 'test', plan: single.id, groups: single.groups });
  expect(published.tasks).toHaveLength(1);
  expect(published.tasks[0].count).toBe(31);
  expect(recommendedPlan([{ ...single, p95: 10, abandonRate: 0.02 }, { ...split, p95: 9, abandonRate: 0.03 }])).toBeUndefined();
  expect(recommendedPlan([{ ...single, p95: 10, abandonRate: 0.02 }, { ...split, p95: 9, abandonRate: 0.02 }])).toBe('split');
});
