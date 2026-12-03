import { createScenarioConfig, minghuLunchPeak } from '../simulation/config';
import type { PickupPolicy, SimulationConfig } from '../simulation/config';
import { SimulationEngine } from '../simulation/engine';
import { PICKUP_POLICIES } from '../simulation/experiment';

const ARRIVAL_GAPS = [null, 5, 10, 15] as const;
type ArrivalGap = typeof ARRIVAL_GAPS[number];
export const MIN_VISITORS = 2;
export const MAX_VISITORS = 60;

export interface PlanChoice {
  gapMinutes: ArrivalGap;
  pickupPolicy: PickupPolicy;
}

export type SavedVisitPlan = 'single' | 'split' | PlanChoice;

export interface VisitGroup {
  number: number;
  count: number;
  meet: string;
  place: string;
  arrive: string;
}

interface DinerMetrics {
  p95: number | null;
  abandonRate: number | null;
}

export interface Plan extends DinerMetrics {
  id: string;
  choice: PlanChoice;
  groups: VisitGroup[];
  visitorP95: number | null;
  visitorAbandonRate: number | null;
  guardrails: 'met' | 'exceeded' | 'unavailable';
  visitors: number;
}

const PLAN_CHOICES = ARRIVAL_GAPS.flatMap((gapMinutes) => PICKUP_POLICIES.map(({ id: pickupPolicy }) => ({ gapMinutes, pickupPolicy })));
export const VISIT_PLAN_COUNT = PLAN_CHOICES.length;

const FIRST_ARRIVAL_MINUTE = 12 * 60;
const FIRST_ARRIVAL_SECOND = 300;
const STEP_SECONDS = 0.25;
const DURATION_SECONDS = 1800;
const CLEANUP_SECONDS = 15;
const MAX_DINER_ABANDON_RATE_INCREASE = 0.01;
const MAX_DINER_P95_INCREASE_SECONDS = 20;

export function pickupPolicyLabel(policy: PickupPolicy) {
  return PICKUP_POLICIES.find(({ id }) => id === policy)?.title ?? policy;
}

export function groupingLabel(gapMinutes: ArrivalGap) {
  return gapMinutes === null ? '1 组集中到达' : `2 组 · 间隔 ${gapMinutes} 分钟`;
}

export function visitPlanLabel(plan: SavedVisitPlan) {
  if (typeof plan === 'string') return plan === 'single' ? '集中到达' : '两批错峰';
  return `${groupingLabel(plan.gapMinutes)} · ${pickupPolicyLabel(plan.pickupPolicy)}`;
}

export function isSupportedPlan(choice: PlanChoice) {
  return PLAN_CHOICES.some(({ gapMinutes, pickupPolicy }) => choice.gapMinutes === gapMinutes && choice.pickupPolicy === pickupPolicy);
}

export function isValidVisitCount(count: number) {
  return Number.isInteger(count) && count >= MIN_VISITORS && count <= MAX_VISITORS;
}

function clockTime(minutes: number) {
  const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
  return `${hours}:${String(minutes % 60).padStart(2, '0')}`;
}

export function visitGroups(count: number, gapMinutes: ArrivalGap): VisitGroup[] {
  const firstSize = Math.ceil(count / 2);
  const sizes = gapMinutes === null ? [count] : [firstSize, count - firstSize];
  return sizes.map((size, index) => {
    const arrivalMinute = FIRST_ARRIVAL_MINUTE + index * (gapMinutes ?? 0);
    return { number: index + 1, count: size, place: '校门', meet: clockTime(arrivalMinute - 15), arrive: clockTime(arrivalMinute) };
  });
}

export async function comparePlans(count: number, onProgress?: (completed: number) => void, signal?: AbortSignal): Promise<Plan[]> {
  if (!isValidVisitCount(count)) throw new RangeError(`预约人数须为 ${MIN_VISITORS}–${MAX_VISITORS} 人的整数。`);
  signal?.throwIfAborted();
  const baseConfig = { ...createScenarioConfig(minghuLunchPeak), collectHeatmap: false };
  const baselines = new Map<PickupPolicy, DinerMetrics>();
  const results: Plan[] = [];
  for (const choice of PLAN_CHOICES) {
    if (signal) {
      // In environments without a worker, yield between runs so the page remains responsive.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal.throwIfAborted();
    }
    let baseline = baselines.get(choice.pickupPolicy);
    if (!baseline) {
      baseline = dinerMetrics(simulate({ ...baseConfig, pickupPolicy: choice.pickupPolicy }));
      baselines.set(choice.pickupPolicy, baseline);
    }
    results.push(runPlan(choice, count, baseConfig, baseline));
    onProgress?.(results.length);
  }
  return results;
}

function simulate(config: SimulationConfig) {
  const engine = new SimulationEngine(config);
  engine.start();
  while (engine.stats.elapsedTime < DURATION_SECONDS) {
    engine.step(STEP_SECONDS);
    if (engine.stats.elapsedTime % CLEANUP_SECONDS === 0) engine.cleanup();
  }
  return engine;
}

function dinerMetrics(engine: SimulationEngine): DinerMetrics {
  const { originalDinersEntered, originalDinersAbandonedQueue } = engine.stats;
  return { p95: engine.originalDinerWaitP95, abandonRate: originalDinersEntered ? originalDinersAbandonedQueue / originalDinersEntered : null };
}

export function dinerGuardrailStatus(metrics: DinerMetrics, baseline: DinerMetrics): Plan['guardrails'] {
  if (metrics.abandonRate === null || baseline.abandonRate === null || metrics.p95 === null || baseline.p95 === null) return 'unavailable';
  return metrics.abandonRate <= baseline.abandonRate + MAX_DINER_ABANDON_RATE_INCREASE
    && metrics.p95 <= baseline.p95 + MAX_DINER_P95_INCREASE_SECONDS ? 'met' : 'exceeded';
}

function runPlan(choice: PlanChoice, count: number, baseConfig: SimulationConfig, baseline: DinerMetrics): Plan {
  const groups = visitGroups(count, choice.gapMinutes);
  const engine = simulate({
    ...baseConfig,
    pickupPolicy: choice.pickupPolicy,
    visitorBatches: groups.map((group, index) => ({
      atSecond: FIRST_ARRIVAL_SECOND + index * (choice.gapMinutes ?? 0) * 60, count: group.count,
    })),
  });
  const metrics = dinerMetrics(engine);
  return {
    id: `${choice.gapMinutes ?? 'single'}-${choice.pickupPolicy}`,
    choice,
    groups,
    ...metrics,
    visitorP95: engine.visitorWaitP95,
    visitorAbandonRate: engine.visitorQueueAbandonRate,
    guardrails: dinerGuardrailStatus(metrics, baseline),
    visitors: engine.stats.visitorsEntered,
  };
}

export function canRecommendPlan(plan: Plan | undefined): plan is Plan & { visitorAbandonRate: number; visitorP95: number } {
  return plan !== undefined && plan.guardrails === 'met' && plan.visitorAbandonRate !== null && plan.visitorP95 !== null;
}

export function rankPlans(plans: Plan[]): Plan[] {
  const ranked = plans.filter(canRecommendPlan)
    .sort((a, b) => a.visitorAbandonRate - b.visitorAbandonRate || a.visitorP95 - b.visitorP95 || a.groups.length - b.groups.length);
  const alternatives = plans.filter((plan) => !canRecommendPlan(plan)).sort((a, b) =>
    (a.abandonRate ?? Infinity) - (b.abandonRate ?? Infinity)
      || (a.p95 ?? Infinity) - (b.p95 ?? Infinity) || a.groups.length - b.groups.length,
  );
  return [...ranked, ...alternatives];
}
