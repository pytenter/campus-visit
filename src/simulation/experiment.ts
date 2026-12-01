import { DEFAULT_TIMED_SLOT_CAPACITY, DEFAULT_TIMED_SLOT_SECONDS } from './config';
import type { PickupPolicy, SimulationConfig } from './config';
import { SimulationEngine } from './engine';

export const FIXED_STEP_SECONDS = 0.1;
const SEED_OFFSETS = [0, 104729, 209759];
const DRAIN_SECONDS = 300;

export const PICKUP_POLICIES: { id: PickupPolicy; title: string; description: string }[] = [
  { id: 'shared-priority', title: '共队优先', description: '预点单在共用窗口享有队列优先权。' },
  { id: 'dedicated', title: '专窗取餐', description: '将一个现有窗口和人员调为预点单专用，其余窗口服务现场顾客。' },
  { id: 'timed-slots', title: '分时限额与引导', description: `每 ${DEFAULT_TIMED_SLOT_SECONDS} 秒最多 ${DEFAULT_TIMED_SLOT_CAPACITY} 个预点单名额。预约者在对应窗口排队，其他学生可按预计等待选择窗口。各窗口先到先服务。` },
];

interface CohortObservations {
  arrived: number;
  pickedUp: number;
  abandoned: number;
  waits: readonly number[];
}

export interface CohortSummary {
  arrived: number;
  pickedUp: number;
  abandoned: number;
  pending: number;
  meanWait: number | null;
  p95Wait: number | null;
  pickupRate: number | null;
}

export interface PolicySummary {
  policy: PickupPolicy;
  total: CohortSummary;
  walkIn: CohortSummary;
  preorder: CohortSummary;
  p95Gap: number | null;
  seatFailures: number;
  slotFallbacks: number;
}

export interface ComparisonResult {
  scenarioName: string;
  windowCount: number;
  seatCount: number;
  runCount: number;
  arrivalSeconds: number;
  drainSeconds: number;
  summaries: PolicySummary[];
  runs: (PolicySummary & { seed: number })[];
}

function pool(observations: readonly CohortObservations[]): CohortObservations {
  const totals = { arrived: 0, pickedUp: 0, abandoned: 0, waits: [] as number[] };
  for (const observationsOfRun of observations) {
    totals.arrived += observationsOfRun.arrived;
    totals.pickedUp += observationsOfRun.pickedUp;
    totals.abandoned += observationsOfRun.abandoned;
    for (const wait of observationsOfRun.waits) totals.waits.push(wait);
  }
  return totals;
}

function summarize(observations: CohortObservations): CohortSummary {
  const { arrived, pickedUp, abandoned, waits } = observations;
  const sorted = [...waits].sort((a, b) => a - b);
  return {
    arrived,
    pickedUp,
    abandoned,
    pending: arrived - pickedUp - abandoned,
    meanWait: sorted.length ? sorted.reduce((sum, wait) => sum + wait, 0) / sorted.length : null,
    p95Wait: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
    pickupRate: arrived ? pickedUp / arrived : null,
  };
}

interface RunObservations {
  walkIn: CohortObservations;
  preorder: CohortObservations;
  seatFailures: number;
  slotFallbacks: number;
}

function summarizePolicy(policy: PickupPolicy, runs: readonly RunObservations[]): PolicySummary {
  const walkIn = pool(runs.map((run) => run.walkIn));
  const preorder = pool(runs.map((run) => run.preorder));
  const walkInSummary = summarize(walkIn);
  const preorderSummary = summarize(preorder);
  return {
    policy,
    total: summarize(pool([walkIn, preorder])),
    walkIn: walkInSummary,
    preorder: preorderSummary,
    p95Gap: walkInSummary.p95Wait === null || preorderSummary.p95Wait === null
      ? null
      : walkInSummary.p95Wait - preorderSummary.p95Wait,
    seatFailures: runs.reduce((sum, run) => sum + run.seatFailures, 0),
    slotFallbacks: runs.reduce((sum, run) => sum + run.slotFallbacks, 0),
  };
}

export function getArrivalDuration(config: SimulationConfig) {
  const profile = config.arrivalProfile ?? config.scenario?.arrivalProfile;
  return config.arrivalCutoffSeconds ?? (profile
    ? profile.warmupSeconds + profile.sustainSeconds + profile.cooldownSeconds
    : 600);
}

/** 每个种子在三种规则中复用。三种规则使用相同的到达与收尾时段。 */
export function runComparison(baseConfig: SimulationConfig, onProgress?: (progress: number) => void): ComparisonResult {
  const arrivalSeconds = getArrivalDuration(baseConfig);
  const steps = Math.ceil((arrivalSeconds + DRAIN_SECONDS) / FIXED_STEP_SECONDS);
  const seeds = SEED_OFFSETS.map((offset) => ((baseConfig.seed ?? 1) + offset) >>> 0);
  const runs: ComparisonResult['runs'] = [];
  let windowCount = baseConfig.windowCount;
  let seatCount = baseConfig.seatCount;
  let completed = 0;
  const summaries = PICKUP_POLICIES.map(({ id }) => {
    const observations = seeds.map((seed): RunObservations => {
      const engine = new SimulationEngine({
        ...baseConfig,
        pickupPolicy: id,
        seed,
        arrivalCutoffSeconds: arrivalSeconds,
        collectHeatmap: false,
      });
      windowCount = engine.layout.windows.length;
      seatCount = engine.layout.seats.length;
      engine.start();
      for (let i = 1; i <= steps; i++) {
        engine.step(FIXED_STEP_SECONDS);
        if (i % 20 === 0) engine.cleanup();
      }
      const run = {
        ...engine.getCohortResults(),
        seatFailures: engine.stats.totalSeatFailures,
        slotFallbacks: engine.stats.slotFallbacks,
      };
      const summary = summarizePolicy(id, [run]);
      const reference = runs.find((previous) => previous.seed === seed);
      if (reference && (reference.walkIn.arrived !== summary.walkIn.arrived ||
        reference.preorder.arrived !== summary.preorder.arrived)) {
        throw new Error('各方案的到场样本不同，无法对照。');
      }
      runs.push({ ...summary, seed });
      onProgress?.(++completed / (seeds.length * PICKUP_POLICIES.length));
      return run;
    });
    return summarizePolicy(id, observations);
  });

  return {
    scenarioName: baseConfig.scenarioName ?? baseConfig.scenario?.name ?? '食堂高峰',
    windowCount,
    seatCount,
    runCount: seeds.length,
    arrivalSeconds,
    drainSeconds: DRAIN_SECONDS,
    summaries,
    runs,
  };
}

export function comparisonCsv(result: ComparisonResult) {
  const headline = [
    '场景', '窗口／人手', '座位数', '到达时长（秒）', '收尾时长（秒）', '方案', '种子', '原始意向', '到达',
    '取餐成功', '取餐前放弃', '未结算', '取餐成功率', '成功取餐者平均等待（秒）',
    '成功取餐者P95等待（秒）', '现场减预点单意向P95（秒）', '取餐后寻座失败', '限额转现场',
  ];
  const rows = [
    ...result.summaries.map((summary) => ({ ...summary, seed: '汇总' })),
    ...result.runs,
  ].flatMap((summary) => ([
    ['全部', summary.total], ['现场排队', summary.walkIn], ['预点单意向', summary.preorder],
  ] as const).map(([label, cohort]) => [
    result.scenarioName, result.windowCount, result.seatCount, result.arrivalSeconds, result.drainSeconds,
    PICKUP_POLICIES.find(({ id }) => id === summary.policy)?.title ?? summary.policy, summary.seed, label,
    cohort.arrived, cohort.pickedUp, cohort.abandoned, cohort.pending, cohort.pickupRate?.toFixed(4),
    cohort.meanWait?.toFixed(2), cohort.p95Wait?.toFixed(2),
    label === '全部' ? summary.p95Gap?.toFixed(2) : undefined,
    label === '全部' ? summary.seatFailures : undefined,
    label === '预点单意向' ? summary.slotFallbacks : undefined,
  ]));
  return [headline, ...rows].map((row) => row.map((value) =>
    typeof value === 'string' ? `"${value.replaceAll('"', '""')}"` : value ?? '',
  ).join(',')).join('\r\n');
}
