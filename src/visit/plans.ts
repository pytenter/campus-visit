import { createScenarioConfig, minghuLunchPeak } from '../simulation/config';
import { SimulationEngine } from '../simulation/engine';

export type PlanId = 'single' | 'split';

export interface VisitGroup {
  number: number;
  count: number;
  meet: string;
  place: string;
  arrive: string;
}

export interface Plan {
  id: PlanId;
  groups: VisitGroup[];
  p95: number | null;
  abandonRate: number | null;
  peakSeats: number;
  visitors: number;
}

export const PLAN_LABELS: Record<PlanId, string> = { single: '集中到达', split: '两批错峰' };

const ARRIVALS = [
  { atSecond: 300, meet: '11:45', arrive: '12:00' },
  { atSecond: 1200, meet: '12:00', arrive: '12:15' },
] as const;
const STEP_SECONDS = 0.25;
const DURATION_SECONDS = 1800;
const CLEANUP_SECONDS = 15;
const CHUNK_SECONDS = 60;

export async function comparePlans(count: number): Promise<Plan[]> {
  const first = Math.ceil(count / 2);
  const single = await runPlan('single', [count]);
  const split = await runPlan('split', [first, count - first]);
  return [single, split];
}

async function runPlan(id: PlanId, sizes: number[]): Promise<Plan> {
  const groups = sizes.map((count, index) => ({
    number: index + 1, count, place: '校门', meet: ARRIVALS[index].meet, arrive: ARRIVALS[index].arrive,
  }));
  const engine = new SimulationEngine({
    ...createScenarioConfig(minghuLunchPeak),
    collectHeatmap: false,
    visitorBatches: groups.map((group, index) => ({ atSecond: ARRIVALS[index].atSecond, count: group.count })),
  });
  engine.start();
  for (let from = 0; from < DURATION_SECONDS; from += CHUNK_SECONDS) {
    // Yield before each block so controls and status updates can paint.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const end = Math.min(from + CHUNK_SECONDS, DURATION_SECONDS);
    while (engine.stats.elapsedTime < end) {
      engine.step(STEP_SECONDS);
      if (engine.stats.elapsedTime % CLEANUP_SECONDS === 0) engine.cleanup();
    }
  }
  const stats = engine.stats;
  return {
    id,
    groups,
    p95: engine.originalDinerWaitP95,
    abandonRate: stats.originalDinersEntered ? stats.originalDinersAbandonedQueue / stats.originalDinersEntered : null,
    peakSeats: stats.seatPeakUtilization,
    visitors: stats.visitorsEntered,
  };
}

export function recommendedPlan(plans: Plan[]): PlanId | undefined {
  const [first, second] = plans;
  if (!first || !second || first.p95 === null || second.p95 === null
    || first.abandonRate === null || second.abandonRate === null) return undefined;
  if (first.p95 < second.p95 && first.abandonRate <= second.abandonRate) return first.id;
  if (second.p95 < first.p95 && second.abandonRate <= first.abandonRate) return second.id;
}
