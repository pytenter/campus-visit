import type { Agent } from './agent';

export interface WindowLoad {
  index: number;
  queueLength: number;
  serviceMean: number;
  queueCapacity?: number;
  estimatedWait?: number;
}

export interface WindowChoice {
  windowIndex: number;
  fallbackLevel: number;
  estimatedWait: number;
}

export function estimateWindowWait(load: WindowLoad): number {
  return load.estimatedWait ?? load.queueLength * Math.max(0.5, load.serviceMean);
}

export function canJoinWindow(load: WindowLoad): boolean {
  return load.queueCapacity === undefined || load.queueLength < load.queueCapacity;
}

/**
 * 偏好优先、队长容忍度降级的窗口选择。
 * 若所有偏好窗口都超过容忍阈值，则选择预计等待时间最低的可加入窗口。
 */
/** 根据 Agent 偏好和队列负载选择最合适的窗口。 */
export function selectWindowByPreference(
  agent: Pick<Agent, 'windowPreferences' | 'queueTolerance'> & { isTrendFollower?: boolean },
  loads: WindowLoad[],
): WindowChoice {
  if (loads.length === 0) {
    return { windowIndex: -1, fallbackLevel: 0, estimatedWait: Infinity };
  }

  const byIndex = new Map(loads.map((load) => [load.index, load]));
  const preferences =
    agent.windowPreferences.length > 0
      ? agent.windowPreferences
      : loads.map((load) => load.index);

  for (let fallbackLevel = 0; fallbackLevel < preferences.length; fallbackLevel++) {
    const load = byIndex.get(preferences[fallbackLevel]);
    if (!load || !canJoinWindow(load)) continue;
    if (load.queueLength <= agent.queueTolerance) {
      return {
        windowIndex: load.index,
        fallbackLevel,
        estimatedWait: estimateWindowWait(load),
      };
    }
  }

  // 20% 的人有“网红打卡/羊群效应”心理（是否从众在 Agent 生成时由种子随机数确定，保证可复现）
  const isTrendFollower = agent.isTrendFollower ?? false;

  const fallback = loads
    .filter(canJoinWindow)
    // 正常人挑等待最短的队 (a-b)，从众者反而去挤等待最长的队 (b-a)
    .sort((a, b) => isTrendFollower
        ? estimateWindowWait(b) - estimateWindowWait(a)
        : estimateWindowWait(a) - estimateWindowWait(b)
    )[0];

  if (!fallback) {
    return { windowIndex: -1, fallbackLevel: preferences.length, estimatedWait: Infinity };
  }

  return {
    windowIndex: fallback.index,
    fallbackLevel: preferences.length,
    estimatedWait: estimateWindowWait(fallback),
  };
}
