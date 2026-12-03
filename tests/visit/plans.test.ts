import { expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/simulation/config';
import { SimulationEngine } from '../../src/simulation/engine';
import { canRecommendPlan, comparePlans, dinerGuardrailStatus, rankPlans } from '../../src/visit/plans';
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

it('runs all 12 combinations and publishes only the exact groups from the selected plan', async () => {
  const plans = await comparePlans(31);
  expect(plans).toHaveLength(12);
  expect(new Set(plans.map((plan) => plan.id)).size).toBe(12);
  expect(plans.every((plan) => plan.visitors === 31)).toBe(true);
  expect(plans.every((plan) => plan.visitorAbandonRate !== null && plan.guardrails !== 'unavailable')).toBe(true);
  for (const gap of [5, 10, 15] as const) {
    const rows = plans.filter((plan) => plan.choice.gapMinutes === gap);
    expect(rows.map((plan) => plan.choice.pickupPolicy)).toEqual(['shared-priority', 'dedicated', 'timed-slots']);
    for (const plan of rows) {
      expect(plan.groups.map((group) => group.count)).toEqual([16, 15]);
      expect(plan.groups[1].arrive).toBe(`12:${String(gap).padStart(2, '0')}`);
    }
  }
  const single = plans[0];
  const split = plans[3];
  const state: VisitState = {
    visits: [{ id: 'test', name: '验收团', count: 31, date: '2026-11-30', status: 'pending' }],
    tasks: [], ratings: [], credits: [], redemptions: [],
  };
  const published = updateState(state, { type: 'publish', visitId: 'test', plan: single.choice, groups: single.groups });
  expect(published.tasks).toHaveLength(1);
  expect(published.tasks[0].count).toBe(31);
  expect(published.visits[0].plan).toEqual(single.choice);
  const wrongGroups = [split.groups[0], { ...split.groups[1], arrive: '12:15' }];
  expect(updateState(state, { type: 'publish', visitId: 'test', plan: split.choice, groups: wrongGroups })).toBe(state);
});

it('allows up to one percentage point and twenty seconds above the no-visitor baseline', () => {
  const baseline = { p95: 100, abandonRate: 0.12 };
  expect(dinerGuardrailStatus({ p95: 120, abandonRate: 0.13 }, baseline)).toBe('met');
  expect(dinerGuardrailStatus({ p95: 120.25, abandonRate: 0.12 }, baseline)).toBe('exceeded');
  expect(dinerGuardrailStatus({ p95: 100, abandonRate: 0.131 }, baseline)).toBe('exceeded');
  expect(dinerGuardrailStatus({ p95: null, abandonRate: 0.12 }, baseline)).toBe('unavailable');
});

it('compares each policy against its own no-visitor baseline for a 60-person visit', async () => {
  const plans = await comparePlans(60);
  const split = plans.filter((plan) => plan.choice.gapMinutes === 15);
  expect(split.map(({ choice, guardrails }) => [choice.pickupPolicy, guardrails])).toEqual([
    ['shared-priority', 'met'], ['dedicated', 'exceeded'], ['timed-slots', 'exceeded'],
  ]);
  expect(rankPlans(plans)[0].choice).toEqual({ gapMinutes: 10, pickupPolicy: 'shared-priority' });
});

it('enforces diner guardrails before ranking by visitor abandonment, visitor P95 and guide count', () => {
  const single = { id: 'one', choice: { gapMinutes: null, pickupPolicy: 'dedicated' }, groups: [
    { number: 1, count: 60, place: '校门', meet: '11:45', arrive: '12:00' },
  ], p95: 120, visitorP95: 10, abandonRate: 0.13, visitorAbandonRate: 0.02, guardrails: 'met', visitors: 60 } as const;
  const one = { ...single, groups: [...single.groups] };
  const two = { ...one, id: 'two', groups: [...one.groups, { ...one.groups[0], number: 2 }], p95: 100, abandonRate: 0.12, visitorP95: 9, visitorAbandonRate: 0.03 };
  expect(rankPlans([two, one]).map(({ id }) => id)).toEqual(['one', 'two']);
  expect(rankPlans([one, { ...two, visitorAbandonRate: 0.02 }])[0].id).toBe('two');
  expect(rankPlans([{ ...two, visitorP95: 10, visitorAbandonRate: 0.02 }, one])[0].id).toBe('one');
  const exceeded = { ...two, guardrails: 'exceeded', visitorAbandonRate: 0 } as const;
  expect(rankPlans([exceeded, one])[0].id).toBe('one');
  const [manualChoice] = rankPlans([exceeded, { ...one, visitorP95: null }]);
  expect(canRecommendPlan(manualChoice)).toBe(false);
});
