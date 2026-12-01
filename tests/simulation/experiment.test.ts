import { expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/simulation/config';
import { comparisonCsv, PICKUP_POLICIES, runComparison } from '../../src/simulation/experiment';

it('replays and reports paired comparisons across all policies and seeds', () => {
  const config = {
    ...DEFAULT_CONFIG,
    scenarioName: '测验, "高峰"',
    seed: 1234,
    arrivalRate: 2,
    arrivalCutoffSeconds: 9,
    preorderShare: 0.5,
    timedSlotCapacity: 1,
    seatCount: 4,
    windowCount: 2,
    maxPatience: 20,
    moveSpeed: 30,
    diningTime: 3,
  };
  const progress: number[] = [];
  const comparison = runComparison(config, (fraction) => progress.push(fraction));
  const replay = runComparison(config);

  expect(comparison).toEqual(replay);
  expect(comparison).toMatchObject({
    runCount: 3, arrivalSeconds: 9, windowCount: 2, seatCount: 4,
  });
  expect(comparison.runs).toHaveLength(9);
  expect(progress).toEqual(Array.from({ length: 9 }, (_, index) => (index + 1) / 9));

  const policies = PICKUP_POLICIES.map(({ id }) => id);
  expect(comparison.summaries.map(({ policy }) => policy)).toEqual(policies);
  const seeds = [...new Set(comparison.runs.map(({ seed }) => seed))];
  expect(seeds).toHaveLength(3);
  for (const seed of seeds) {
    const runs = comparison.runs.filter((run) => run.seed === seed);
    expect(runs.map(({ policy }) => policy)).toEqual(policies);
    expect(new Set(runs.map(({ walkIn }) => walkIn.arrived)).size).toBe(1);
    expect(new Set(runs.map(({ preorder }) => preorder.arrived)).size).toBe(1);
    expect(runs.every(({ total }) => total.arrived === 18)).toBe(true);
  }

  for (const { total, walkIn, preorder } of [...comparison.runs, ...comparison.summaries]) {
    expect(total.arrived).toBe(walkIn.arrived + preorder.arrived);
    expect(total.pickedUp).toBe(walkIn.pickedUp + preorder.pickedUp);
    expect(total.abandoned).toBe(walkIn.abandoned + preorder.abandoned);
    for (const cohort of [total, walkIn, preorder]) {
      expect(cohort.pending).toBe(0);
      expect(cohort.arrived).toBe(cohort.pickedUp + cohort.abandoned + cohort.pending);
    }
  }

  const csv = comparisonCsv(comparison);
  expect(csv).toBe(comparisonCsv(replay));
  expect(csv.split('\r\n')).toHaveLength(37);
  expect(csv).toContain('"测验, ""高峰"""');
});
