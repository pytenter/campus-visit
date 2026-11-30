import type { ServiceWindow } from './layout';
import type { CustomerIntent } from './agent';

export interface WindowRuntimeStats {
  id: number;
  name: string;
  category: string;
  queueLength: number;
  isServing: boolean;
  servedCount: number;
  avgWaitTime: number;
  maxQueueLength: number;
  utilization: number;
  throughputPerMinute: number;
  serviceMean: number;
  preorderOnly?: boolean;
}

export interface CohortResult {
  arrived: number;
  pickedUp: number;
  abandoned: number;
  /** 入场到开始窗口服务的秒数，仅完成取餐时记样本。 */
  waits: readonly number[];
}

export interface CohortStats {
  arrived: number;
  pickedUp: number;
  abandoned: number;
  pending: number;
  avgWaitTime: number;
  waitTimeP95: number;
}

export interface QueueRecommendation {
  index: number;
  name: string;
  queueLength: number;
  estimatedWait: number;
}

export interface HeatmapCell {
  x: number;
  z: number;
  value: number;
  normalized: number;
}

export interface Hotspot {
  x: number;
  z: number;
  intensity: number;
  label: string;
}

/** 实时统计数据 */
/** 定义仿真运行时统计数据结构，用于 UI 和分析展示。 */
export interface SimStats {
  /** 仿真已运行时间（秒） */
  elapsedTime: number;
  /** 当前在食堂内的人数 */
  currentAgents: number;
  /** 总共进入过的人数 */
  totalEntered: number;
  originalDinersEntered: number;
  visitorsEntered: number;
  originalDinersAbandonedQueue: number;
  /** 已完成用餐离开的人数 */
  totalServed: number;
  /** 在完成取餐前放弃的人数，包括满队拒绝。 */
  totalLeft: number;
  totalPickedUp: number;
  totalQueueRejections: number;
  totalSeekingSeat: number;
  pendingPickup: number;
  slotFallbacks: number;
  cohorts: Record<CustomerIntent, CohortStats>;
  recommendedQueues: QueueRecommendation[];
  /** 各窗口当前排队人数 */
  queueLengths: number[];
  /** 实际就餐占用的座位比例 (0-1)，不含走向座位的预约。 */
  seatUtilization: number;
  /** 座位峰值利用率 (0-1) */
  seatPeakUtilization: number;
  /** 完成取餐者入场到开始窗口服务的平均秒数 */
  avgWaitTime: number;
  /** 95 分位等待时间（秒） */
  waitTimeP95: number;
  /** 在完成取餐前放弃的人数占全部入场者的比例 (0-1) */
  abandonRate: number;
  /** 窗口总吞吐（人/分钟） */
  throughputPerMinute: number;
  /** 因找不到座位直接离开的人数 */
  totalSeatFailures: number;
  /** 完成就餐者从进门到实际出门的平均秒数 */
  avgCycleTime: number;
  /** 各窗口独立统计 */
  perWindow: WindowRuntimeStats[];
  /** 地面停留热力网格 */
  heatmap: HeatmapCell[];
  /** 拥堵热点 Top N */
  hotspots: Hotspot[];
}

function createEmptyCohortStats(): CohortStats {
  return { arrived: 0, pickedUp: 0, abandoned: 0, pending: 0, avgWaitTime: 0, waitTimeP95: 0 };
}

/** 创建初始统计对象，用于仿真开始或重置时初始化。 */
export function createEmptyStats(windowCount: number, windows?: ServiceWindow[]): SimStats {
  return {
    elapsedTime: 0,
    currentAgents: 0,
    totalEntered: 0,
    originalDinersEntered: 0,
    visitorsEntered: 0,
    originalDinersAbandonedQueue: 0,
    totalServed: 0,
    totalLeft: 0,
    totalPickedUp: 0,
    totalQueueRejections: 0,
    totalSeekingSeat: 0,
    pendingPickup: 0,
    slotFallbacks: 0,
    cohorts: { walkIn: createEmptyCohortStats(), preorder: createEmptyCohortStats() },
    recommendedQueues: [],
    queueLengths: new Array(windowCount).fill(0),
    seatUtilization: 0,
    seatPeakUtilization: 0,
    avgWaitTime: 0,
    waitTimeP95: 0,
    abandonRate: 0,
    throughputPerMinute: 0,
    totalSeatFailures: 0,
    avgCycleTime: 0,
    perWindow: Array.from({ length: windowCount }, (_, index) => {
      const win = windows?.[index];
      return {
        id: win?.id ?? index,
        name: win?.name ?? `${index + 1}号窗口`,
        category: win?.category ?? '常规',
        queueLength: 0,
        isServing: false,
        servedCount: 0,
        avgWaitTime: 0,
        maxQueueLength: 0,
        utilization: 0,
        throughputPerMinute: 0,
        serviceMean: win?.serviceMean ?? 0,
        preorderOnly: win?.preorderOnly,
      };
    }),
    heatmap: [],
    hotspots: [],
  };
}
