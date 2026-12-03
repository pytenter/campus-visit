import type { CustomerIntent } from './agent';
import { Agent, AgentState } from './agent';
import type { SimulationConfig, VisitorBatch } from './config';
import {
  DEFAULT_CONFIG,
  DEFAULT_PREORDER_SHARE,
  DEFAULT_TIMED_SLOT_CAPACITY,
  DEFAULT_TIMED_SLOT_SECONDS,
  MINGHU_BASE_WINDOW_COUNT,
  createScenarioConfig,
  minghuLunchPeak,
} from './config';
import type { CanteenLayout } from './layout';
import { createDefaultLayout, createScenarioLayout } from './layout';
import type { CohortResult, CohortStats, HeatmapCell, Hotspot, SimStats } from './stats';
import { createEmptyStats } from './stats';
import type { WindowLoad } from './routing';
import { canJoinWindow, estimateWindowWait, selectWindowByPreference } from './routing';
import { StateMachineExecutor } from './state-machine/executor';
import { STATE_TRANSITION_RULES } from './state-machine/rules';
import type { Effect } from './state-machine/types';

/** 窗口队列 */
interface WindowQueue {
  agents: Agent[];
  /** 当前正在服务的 Agent */
  serving: Agent | null;
  busyTime: number;
  servedCount: number;
  totalWaitTime: number;
  maxQueueLength: number;
}

type CohortObservations = Omit<CohortResult, 'waits'> & { waits: number[] };

function emptyCohort(): CohortObservations {
  return { arrived: 0, pickedUp: 0, abandoned: 0, waits: [] };
}

const FSM_MANAGED_STATES = new Set<AgentState>([
  AgentState.Entering,
  AgentState.Queuing,
  AgentState.FindingSeat,
  AgentState.Dining,
  AgentState.Leaving,
]);

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

export function samplePositiveNormal(
  random: () => number,
  mean: number,
  std: number,
  min = 0.5,
): number {
  if (std <= 0) return Math.max(min, mean);
  return Math.max(min, mean + sampleStandardNormal(random) * std);
}

function sampleStandardNormal(random: () => number): number {
  const u1 = Math.max(random(), 1e-6);
  const u2 = Math.max(random(), 1e-6);
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** 仿真引擎核心，负责 Agent 生命周期、队列、热力图和统计更新。 */
export class SimulationEngine {
  config: SimulationConfig;
  layout: CanteenLayout;
  agents: Agent[] = [];
  stats: SimStats;

  private windowQueues: WindowQueue[];
  private arrivalAccum = 0;
  private running = false;
  private waitTimes: number[] = [];
  private originalDinerWaits: number[] = [];
  private visitorWaits: number[] = [];
  private visitorQueueAbandonments = 0;
  private visitorBatches: VisitorBatch[] = [];
  private nextBatch = 0;
  private reportedPickupCount = 0;
  private totalCycleTime = 0;
  private cohorts = { walkIn: emptyCohort(), preorder: emptyCohort() };
  private currentSlot = -1;
  private bookedInSlot = 0;
  private heatmap: number[][] = [];
  private heatmapCols = 0;
  private heatmapRows = 0;
  private customerRandom: () => number;
  private visitorRandom: () => number;
  private movementRandom: () => number;

  /** FSM 执行器：负责状态转移条件检查，返回 effects 列表 */
  private fsmExecutor: StateMachineExecutor;

  /** 初始化仿真引擎，创建布局、窗口队列、随机数和 FSM 执行器。 */
  constructor(config: SimulationConfig = createScenarioConfig(minghuLunchPeak)) {
    this.config = this.normalizeConfig(config);
    this.layout = this.createLayout();
    this.stats = createEmptyStats(this.config.windowCount, this.layout.windows);
    this.windowQueues = this.createWindowQueues();
    this.customerRandom = createSeededRandom(this.config.seed ?? 1);
    this.visitorRandom = createSeededRandom((this.config.seed ?? 1) ^ 0x85ebca6b);
    this.resetVisitorBatches();
    this.movementRandom = createSeededRandom((this.config.seed ?? 1) ^ 0x9e3779b9);
    this.resetHeatmap();

    const fsmRules = STATE_TRANSITION_RULES.filter(
      (rule) => !(rule.fromState === AgentState.Queuing && rule.toState === AgentState.Ordering),
    );
    this.fsmExecutor = new StateMachineExecutor(fsmRules);
  }

  /** 重置仿真 */
  /** 重置仿真状态，用于重新开始或切换场景时清理旧数据。 */
  reset(config?: SimulationConfig) {
    if (config) this.config = this.normalizeConfig(config);
    this.layout = this.createLayout();
    this.agents = [];
    this.stats = createEmptyStats(this.config.windowCount, this.layout.windows);
    this.windowQueues = this.createWindowQueues();
    this.arrivalAccum = 0;
    this.waitTimes = [];
    this.originalDinerWaits = [];
    this.visitorWaits = [];
    this.visitorQueueAbandonments = 0;
    this.reportedPickupCount = 0;
    this.totalCycleTime = 0;
    this.cohorts = { walkIn: emptyCohort(), preorder: emptyCohort() };
    this.currentSlot = -1;
    this.bookedInSlot = 0;
    this.customerRandom = createSeededRandom(this.config.seed ?? 1);
    this.visitorRandom = createSeededRandom((this.config.seed ?? 1) ^ 0x85ebca6b);
    this.resetVisitorBatches();
    this.movementRandom = createSeededRandom((this.config.seed ?? 1) ^ 0x9e3779b9);
    this.resetHeatmap();
  }

  private resetVisitorBatches() {
    this.visitorBatches = [...(this.config.visitorBatches ?? [])].sort((a, b) => a.atSecond - b.atSecond);
    this.nextBatch = 0;
  }

  /** 原有就餐者加入队列到开始服务的 P95；与公平对照的进门到服务口径分开记录。 */
  get originalDinerWaitP95(): number | null {
    return this.originalDinerWaits.length ? percentile(this.originalDinerWaits, 0.95) : null;
  }

  get visitorWaitP95(): number | null {
    return this.visitorWaits.length ? percentile(this.visitorWaits, 0.95) : null;
  }

  get visitorQueueAbandonRate(): number | null {
    return this.stats.visitorsEntered ? this.visitorQueueAbandonments / this.stats.visitorsEntered : null;
  }

  get isRunning() {
    return this.running;
  }

  /** 开始仿真运行。 */
  start() {
    this.running = true;
  }

  /** 暂停仿真运行。 */
  pause() {
    this.running = false;
  }

  getCohortResults(): Record<CustomerIntent, CohortResult> {
    const { walkIn, preorder } = this.cohorts;
    return {
      walkIn: { ...walkIn, waits: [...walkIn.waits] },
      preorder: { ...preorder, waits: [...preorder.waits] },
    };
  }

  /** 当前窗口负载快照，包含正在服务的人 */
  getWindowLoads(): WindowLoad[] {
    return this.windowQueues.map((queue, index) => {
      const win = this.layout.windows[index];
      const serviceMean = Math.max(0.5, win.serviceMean);
      const remainingService = queue.serving
        ? Math.max(0.5, serviceMean - queue.serving.stateTimer)
        : 0;
      return {
        index,
        queueLength: queue.agents.length + (queue.serving ? 1 : 0),
        serviceMean,
        queueCapacity: win.queueCapacity,
        estimatedWait: remainingService + queue.agents.length * serviceMean,
      };
    });
  }

  /** 为 Agent 选择最优窗口，基于偏好和队列负载。 */
  chooseWindowForAgent(agent: Agent) {
    let loads = this.getWindowLoads();
    const policy = this.config.pickupPolicy;
    if (policy === 'dedicated') {
      loads = loads.filter(({ index }) =>
        Boolean(this.layout.windows[index].preorderOnly) === agent.isMobileOrder);
    }

    if (policy === 'timed-slots') {
      if (agent.isMobileOrder) {
        // 已下单顾客的餐品绑在原先选择的窗口，仍与现场顾客同队。
        const favorite = loads.find(({ index }) => index === agent.windowPreferences[0]) ?? loads[0];
        return selectWindowByPreference(agent, favorite ? [favorite] : []);
      }

      const available = loads.filter(canJoinWindow);
      const preferred = agent.windowPreferences
        .map((index) => available.find((load) => load.index === index))
        .filter((load) => load !== undefined)
        .slice(0, 2);
      const quickest = (preferred.length > 0 ? preferred : available)
        .reduce<WindowLoad | undefined>((best, candidate) =>
          !best || estimateWindowWait(candidate) < estimateWindowWait(best) ? candidate : best,
        undefined);
      return quickest
        ? {
            windowIndex: quickest.index,
            fallbackLevel: Math.max(0, agent.windowPreferences.indexOf(quickest.index)),
            estimatedWait: estimateWindowWait(quickest),
          }
        : { windowIndex: -1, fallbackLevel: 0, estimatedWait: Infinity };
    }

    return selectWindowByPreference(agent, loads);
  }

  /** 推进一个时间步，执行到达、移动、队列和统计更新。 */
  step(dt: number) {
    if (!this.running || !Number.isFinite(dt) || dt <= 0) return;

    const previousTime = this.stats.elapsedTime;
    this.stats.elapsedTime += dt;
    const arrivalEnd = Math.min(this.stats.elapsedTime, this.config.arrivalCutoffSeconds ?? Infinity);
    if (arrivalEnd > previousTime) {
      this.arrivalAccum += this.getArrivalRate((previousTime + arrivalEnd) / 2) * (arrivalEnd - previousTime);
      while (this.arrivalAccum >= 1 - 1e-9) {
        this.arrivalAccum = Math.max(0, this.arrivalAccum - 1);
        this.spawnAgent(arrivalEnd);
      }
    }

    while (this.visitorBatches[this.nextBatch]?.atSecond <= this.stats.elapsedTime) {
      const batch = this.visitorBatches[this.nextBatch++];
      for (let i = 0; i < batch.count; i++) this.spawnAgent(this.stats.elapsedTime, 'visitor');
    }

    for (const agent of this.agents) {
      this.updateAgent(agent, dt);
    }

    this.updateWindowQueues(dt);
    if (this.config.collectHeatmap !== false) this.recordHeatmap(dt);
    this.updateStats();
  }

  private normalizeConfig(config: SimulationConfig): SimulationConfig {
    const policyConfig = {
      pickupPolicy: config.pickupPolicy ?? 'shared-priority',
      preorderShare: Math.max(0, Math.min(1, config.preorderShare ?? DEFAULT_PREORDER_SHARE)),
      timedSlotSeconds: Math.max(0.1, config.timedSlotSeconds ?? DEFAULT_TIMED_SLOT_SECONDS),
      timedSlotCapacity: Math.max(0, Math.floor(config.timedSlotCapacity ?? DEFAULT_TIMED_SLOT_CAPACITY)),
    };
    if (config.scenario) {
      return {
        ...DEFAULT_CONFIG,
        ...config,
        ...policyConfig,
        scenarioId: config.scenarioId ?? config.scenario.id,
        scenarioName: config.scenarioName ?? config.scenario.name,
        windowCount: config.scenario.windows.length,
        seatCount: config.seatCount ?? config.scenario.seats.count,
        arrivalProfile: config.arrivalProfile ?? config.scenario.arrivalProfile,
        agentProfile: config.agentProfile ?? config.scenario.agentProfile,
        diningTime: config.diningTime ?? config.scenario.diningTime,
        moveSpeed: config.moveSpeed ?? config.scenario.moveSpeed,
        maxPatience: config.maxPatience ?? config.scenario.maxPatience,
        seed: config.seed ?? config.scenario.seed,
      };
    }

    return {
      ...DEFAULT_CONFIG,
      ...config,
      ...policyConfig,
      windowCount: config.windowCount,
      seatCount: config.seatCount,
    };
  }

  private createLayout(): CanteenLayout {
    const { scenario, seatCount, serviceTime, windowCount } = this.config;
    const layout = scenario
      ? createScenarioLayout(scenario, seatCount)
      : createDefaultLayout(windowCount, seatCount);
    this.config.seatCount = layout.seats.length;
    if (!scenario) {
      for (const win of layout.windows) {
        win.serviceMean = serviceTime;
        win.serviceStd = Math.max(0.5, serviceTime * 0.18);
      }
    }
    if (this.config.pickupPolicy === 'dedicated' && layout.windows.length > 0) {
      const win = layout.windows[Math.min(MINGHU_BASE_WINDOW_COUNT, layout.windows.length) - 1];
      win.preorderOnly = true;
      win.name = `${win.id + 1}号 预点单取餐`;
      win.category = '预点单取餐';
    }
    return layout;
  }

  private createWindowQueues(): WindowQueue[] {
    return this.layout.windows.map(() => ({
      agents: [],
      serving: null,
      busyTime: 0,
      servedCount: 0,
      totalWaitTime: 0,
      maxQueueLength: 0,
    }));
  }

  private resetHeatmap() {
    if (this.config.collectHeatmap === false) {
      this.heatmap = [];
      this.heatmapCols = 0;
      this.heatmapRows = 0;
      return;
    }
    const cellSize = this.config.heatmapCellSize ?? 1;
    this.heatmapCols = Math.max(1, Math.ceil(this.layout.width / cellSize));
    this.heatmapRows = Math.max(1, Math.ceil(this.layout.depth / cellSize));
    this.heatmap = Array.from({ length: this.heatmapRows }, () =>
      new Array(this.heatmapCols).fill(0),
    );
  }

  private getArrivalRate(t: number): number {
    const profile = this.config.arrivalProfile;
    if (!profile) return this.config.arrivalRate;

    if (t < profile.warmupSeconds) {
      const k = t / Math.max(profile.warmupSeconds, 1);
      return profile.baseRate + (profile.peakRate - profile.baseRate) * k;
    }

    const plateauEnd = profile.warmupSeconds + profile.sustainSeconds;
    if (t < plateauEnd) return profile.peakRate;

    const cooldownEnd = plateauEnd + profile.cooldownSeconds;
    if (t < cooldownEnd) {
      const k = (t - plateauEnd) / Math.max(profile.cooldownSeconds, 1);
      return profile.peakRate + (profile.baseRate - profile.peakRate) * k;
    }

    return profile.baseRate;
  }

  /** 生成新的 Agent，设置初始位置、偏好、耐心和队列容忍度。 */
  private spawnAgent(enteredAtTime: number, source: Agent['source'] = 'diner') {
    // 访客采用独立随机流和负 ID，保持各错峰方案中的原有客流样本一致。
    const random = source === 'diner' ? this.customerRandom : this.visitorRandom;
    const jitter = (random() - 0.5) * 4;
    const spawn = {
      x: this.layout.entrance.x + jitter,
      z: this.layout.entrance.z - 1,
    };
    const profile = this.config.agentProfile ?? DEFAULT_CONFIG.agentProfile;
    const queueTolerance = Math.round(
      samplePositiveNormal(
        random,
        profile?.queueToleranceMean ?? 5,
        profile?.queueToleranceStd ?? 1.5,
        0,
      ),
    );
    const maxPatience = samplePositiveNormal(
      random,
      this.config.maxPatience,
      this.config.maxPatience * 0.12,
      15,
    );
    const intent = random() < (this.config.preorderShare ?? DEFAULT_PREORDER_SHARE)
      ? 'preorder'
      : 'walkIn';
    // 窗口增减改变可选窗口数，但不改变生成后续顾客时的随机数位置。
    const preferenceRandom = createSeededRandom(Math.floor(random() * 0x100000000));
    const agent = new Agent(spawn, this.config.moveSpeed, maxPatience, {
      id: source === 'diner' ? this.stats.originalDinersEntered : -(this.stats.visitorsEntered + 1),
      source,
      windowPreferences: this.createWindowPreferences(preferenceRandom),
      queueTolerance,
      enteredAtTime,
      initialIntent: intent,
      serviceVariation: sampleStandardNormal(random),
      diningDuration: samplePositiveNormal(random, this.config.diningTime, this.config.diningTime * 0.2, 2),
    });
    agent.isTrendFollower = random() < 0.2;
    if (agent.isMobileOrder && this.config.pickupPolicy === 'timed-slots') {
      this.bookPickupSlot(agent);
    }
    this.agents.push(agent);
    this.cohorts[intent].arrived++;
    this.stats.totalEntered++;
    if (source === 'diner') this.stats.originalDinersEntered++;
    else this.stats.visitorsEntered++;
  }

  private bookPickupSlot(agent: Agent) {
    const slotTime = this.config.timedSlotSeconds ?? DEFAULT_TIMED_SLOT_SECONDS;
    const slot = Math.floor((agent.enteredAtTime + 1e-9) / slotTime);
    if (slot !== this.currentSlot) {
      this.currentSlot = slot;
      this.bookedInSlot = 0;
    }
    if (this.bookedInSlot < (this.config.timedSlotCapacity ?? DEFAULT_TIMED_SLOT_CAPACITY)) {
      this.bookedInSlot++;
    } else {
      agent.isMobileOrder = false;
      this.stats.slotFallbacks++;
    }
  }

  private createWindowPreferences(random: () => number): number[] {
    const profile = this.config.agentProfile ?? DEFAULT_CONFIG.agentProfile;
    const prefersFastFallback = random() > (profile?.preferenceNoise ?? 0);
    const regularCount = this.layout.windows.length - (this.config.extraWindowCount ?? 0);
    const preferences = this.layout.windows.map((_, index) => ({ index, priority: random() }))
      .sort((a, b) => a.priority - b.priority);
    const favorite = preferences.find(({ index }) => index < regularCount) ?? preferences[0];
    if (!favorite) return [];
    const fallback = preferences.filter(({ index }) => index !== favorite.index);
    if (prefersFastFallback) {
      fallback.sort((a, b) => this.layout.windows[a.index].serviceMean - this.layout.windows[b.index].serviceMean);
    }
    return [favorite.index, ...fallback.map(({ index }) => index)];
  }

  /** 推进单个 Agent 的状态机和动作行为。 */
  private updateAgent(agent: Agent, dt: number) {
    switch (agent.state) {
      case AgentState.Entering:
        this.tickEntering(agent, dt);
        break;

      case AgentState.ChoosingWindow:
        this.handleChoosingWindow(agent);
        return;

      case AgentState.Queuing:
        this.tickQueuing(agent, dt);
        break;

      case AgentState.Ordering:
        this.tickOrdering(agent, dt);
        return;

      case AgentState.FindingSeat:
        this.tickFindingSeat(agent, dt);
        break;

      case AgentState.Dining:
        this.tickDining(agent, dt);
        break;

      case AgentState.Leaving:
        this.tickLeaving(agent, dt);
        break;

      default:
        return;
    }

    if (!FSM_MANAGED_STATES.has(agent.state)) return;

    const result = this.fsmExecutor.execute(agent, dt);
    if (result.transitioned) {
      this.applyEffects(result.effects, agent);
    }
  }

  /** Entering tick：设置目标并向入口移动 */
  private tickEntering(agent: Agent, dt: number) {
    if (!agent.target) {
      agent.target = { x: this.layout.entrance.x, z: this.layout.entrance.z + 2 };
    }
    agent.moveToward(dt);
  }

  /** Queuing tick：继续向排队位置移动，减少耐心值 */
  private tickQueuing(agent: Agent, dt: number) {
    this.updateQueueTarget(agent);
    agent.moveToward(dt);
    agent.stateTimer += dt;
    agent.patience -= dt;
  }

  /** Ordering tick：走向窗口柜台（服务计时由 updateWindowQueues 管理） */
  private tickOrdering(agent: Agent, dt: number) {
    if (agent.target) {
      agent.moveToward(dt);
    }
  }

  private tickFindingSeat(agent: Agent, dt: number) {
    if (agent.assignedSeat < 0) {
      agent.patience -= dt;
      // 已耗尽耐心的顾客会在本步离开，不先占下一个空座。
      if (agent.patience <= 0) return;
      const seat = this.layout.seats.find((candidate) => !candidate.occupied);
      if (seat) {
        seat.occupied = true;
        agent.assignedSeat = seat.id;
        agent.target = { ...seat.position };
      } else {
        if (!agent.target) {
          agent.target = {
            x: this.layout.width * (0.52 + this.movementRandom() * 0.4),
            z: this.layout.depth * (0.1 + this.movementRandom() * 0.8),
          };
        }
        agent.moveToward(dt * 0.6);
      }
      return;
    }
    agent.moveToward(dt);
  }

  private tickDining(agent: Agent, dt: number) {
    agent.stateTimer += dt;
  }

  private tickLeaving(agent: Agent, dt: number) {
    agent.moveToward(dt);
  }

  private updateQueueTarget(agent: Agent) {
    if (agent.assignedWindow < 0) return;
    const queue = this.windowQueues[agent.assignedWindow];
    if (!queue) return;

    const posInQueue = queue.agents.indexOf(agent);
    if (posInQueue < 0) return;

    const win = this.layout.windows[agent.assignedWindow];
    const jitterX = Math.sin(agent.id * 12.3) * 0.10;
    const jitterZ = Math.cos(agent.id * 7.8) * 0.18;

    agent.target = {
      x: win.queueStart.x + win.queueDirection.x * posInQueue * 0.7 + jitterX,
      z: win.queueStart.z + win.queueDirection.z * posInQueue * 0.7 + jitterZ,
    };
  }

  private handleChoosingWindow(agent: Agent) {
    const choice = this.chooseWindowForAgent(agent);
    if (choice.windowIndex < 0) {
      this.stats.totalQueueRejections++;
      this.onStateTransition(agent, agent.state, AgentState.Leaving);
      agent.state = AgentState.Leaving;
      return;
    }

    agent.assignedWindow = choice.windowIndex;
    agent.fallbackLevel = choice.fallbackLevel;
    agent.waitStartTime = this.stats.elapsedTime;

    const queue = this.windowQueues[choice.windowIndex];

    const firstWalkIn = this.config.pickupPolicy === 'shared-priority' && agent.isMobileOrder
      ? queue.agents.findIndex((waiting) => !waiting.isMobileOrder)
      : -1;
    if (firstWalkIn >= 0) queue.agents.splice(firstWalkIn, 0, agent);
    else queue.agents.push(agent);

    queue.maxQueueLength = Math.max(
      queue.maxQueueLength,
      queue.agents.length + (queue.serving ? 1 : 0),
    );
    this.updateQueueTarget(agent);

    agent.state = AgentState.Queuing;
    agent.stateTimer = 0;
  }

  private applyEffects(effects: Effect[], agent: Agent) {
    for (const effect of effects) {
      switch (effect.type) {
        case 'update_state': {
          const newState = effect.payload.state as AgentState;
          this.onStateTransition(agent, agent.state, newState);
          agent.state = newState;
          break;
        }

        case 'reset_timer':
          agent.stateTimer = 0;
          break;

        case 'set_duration': {
          const durationKey = effect.payload.duration as string;
          if (durationKey === 'diningTime') {
            agent.stateDuration = agent.diningDuration ?? Math.max(2, this.config.diningTime);
          }
          break;
        }

        case 'dequeue_agent':
          this.removeFromQueue(agent);
          break;

        case 'release_seat':
          this.releaseSeat(agent);
          break;

        default:
          break;
      }
    }
  }

  private onStateTransition(agent: Agent, fromState: AgentState, toState: AgentState) {
    if (toState === AgentState.Left && agent.finishedDining) {
      this.stats.totalServed++;
      this.totalCycleTime += this.stats.elapsedTime - agent.enteredAtTime;
    }

    if (toState !== AgentState.Leaving) return;
    agent.target = { ...this.layout.exit };
    if (fromState === AgentState.Queuing || fromState === AgentState.ChoosingWindow) {
      this.recordQueueAbandonment(agent);
    }
    if (fromState === AgentState.FindingSeat) {
      this.releaseSeat(agent);
      this.stats.totalSeatFailures++;
    }
    if (fromState === AgentState.Dining) {
      agent.finishedDining = true;
    }
  }

  private releaseSeat(agent: Agent) {
    const seat = this.layout.seats[agent.assignedSeat];
    if (seat) seat.occupied = false;
    agent.assignedSeat = -1;
  }

  private recordQueueAbandonment(agent: Agent) {
    this.stats.totalLeft++;
    this.cohorts[agent.initialIntent].abandoned++;
    if (agent.source === 'diner') this.stats.originalDinersAbandonedQueue++;
    else this.visitorQueueAbandonments++;
  }

  /** 更新窗口队列状态，处理服务进入、出队和订单完成。 */
  private updateWindowQueues(dt: number) {
    for (let i = 0; i < this.windowQueues.length; i++) {
      const queue = this.windowQueues[i];
      const win = this.layout.windows[i];

      const serving = queue.serving;
      if (serving) {
        const serviceStep = Math.min(dt, serving.stateDuration - serving.stateTimer);
        queue.busyTime += serviceStep;
        serving.stateTimer += serviceStep;
        if (serving.stateDuration - serving.stateTimer <= 1e-9) {
          this.completePickup(queue, serving);
        }
      }

      if (!queue.serving && queue.agents.length > 0) {
        const first = queue.agents[0];
        const dx = first.position.x - win.queueStart.x;
        const dz = first.position.z - win.queueStart.z;
        if (dx * dx + dz * dz <= 0.25 * 0.25) {
          queue.agents.shift();
          queue.serving = first;
          first.state = AgentState.Ordering;
          first.stateTimer = 0;
          first.stateDuration = Math.max(0.5, win.serviceMean + first.serviceVariation * win.serviceStd);
          first.serviceStartedAtTime = this.stats.elapsedTime;
          const queueWait = this.stats.elapsedTime - (first.waitStartTime ?? this.stats.elapsedTime);
          const waits = first.source === 'diner' ? this.originalDinerWaits : this.visitorWaits;
          waits.push(queueWait);
          first.target = {
            x: win.position.x + 1.5,
            z: win.position.z,
          };
        }
      }

      queue.maxQueueLength = Math.max(
        queue.maxQueueLength,
        queue.agents.length + (queue.serving ? 1 : 0),
      );
    }
  }

  private completePickup(queue: WindowQueue, agent: Agent) {
    const wait = (agent.serviceStartedAtTime ?? this.stats.elapsedTime) - agent.enteredAtTime;
    const cohort = this.cohorts[agent.initialIntent];
    cohort.pickedUp++;
    cohort.waits.push(wait);
    this.waitTimes.push(wait);
    this.stats.totalPickedUp++;
    queue.totalWaitTime += wait;
    queue.servedCount++;
    queue.serving = null;
    agent.state = AgentState.FindingSeat;
    agent.stateTimer = 0;
    agent.servedAtTime = this.stats.elapsedTime;
  }

  private removeFromQueue(agent: Agent) {
    if (agent.assignedWindow >= 0) {
      const queue = this.windowQueues[agent.assignedWindow];
      const idx = queue?.agents.indexOf(agent) ?? -1;
      if (idx >= 0) queue.agents.splice(idx, 1);
    }
  }

  /** 根据 Agent 当前位置累积热力图权重。 */
  private recordHeatmap(dt: number) {
    const cellSize = this.config.heatmapCellSize ?? 1;
    for (const agent of this.agents) {
      if (agent.state === AgentState.Left) continue;
      const col = Math.floor(agent.position.x / cellSize);
      const row = Math.floor(agent.position.z / cellSize);
      if (row < 0 || row >= this.heatmapRows || col < 0 || col >= this.heatmapCols) {
        continue;
      }
      this.heatmap[row][col] += dt;
    }
  }

  /** 重新计算实时统计指标并生成热力图/热点数据。 */
  private updateStats() {
    let activeCount = 0;
    let seekingSeat = 0;
    let diningCount = 0;
    for (const agent of this.agents) {
      if (agent.state !== AgentState.Left) activeCount++;
      if (agent.state === AgentState.FindingSeat && agent.assignedSeat < 0) seekingSeat++;
      if (agent.state === AgentState.Dining && agent.assignedSeat >= 0) diningCount++;
    }
    this.stats.currentAgents = activeCount;
    this.stats.totalSeekingSeat = seekingSeat;
    this.stats.pendingPickup = this.stats.totalEntered - this.stats.totalPickedUp - this.stats.totalLeft;

    this.stats.queueLengths = this.windowQueues.map(
      (queue) => queue.agents.length + (queue.serving ? 1 : 0),
    );

    this.stats.seatUtilization = this.layout.seats.length > 0
      ? diningCount / this.layout.seats.length
      : 0;
    this.stats.seatPeakUtilization = Math.max(
      this.stats.seatPeakUtilization,
      this.stats.seatUtilization,
    );

    if (this.reportedPickupCount !== this.stats.totalPickedUp) {
      this.stats.avgWaitTime = average(this.waitTimes);
      this.stats.waitTimeP95 = percentile(this.waitTimes, 0.95);
      this.reportedPickupCount = this.stats.totalPickedUp;
    }
    const walkIn = this.summarizeCohort(this.cohorts.walkIn, this.stats.cohorts.walkIn);
    const preorder = this.summarizeCohort(this.cohorts.preorder, this.stats.cohorts.preorder);
    if (walkIn !== this.stats.cohorts.walkIn || preorder !== this.stats.cohorts.preorder) {
      this.stats.cohorts = { walkIn, preorder };
    }
    this.stats.abandonRate = this.stats.totalEntered > 0
      ? this.stats.totalLeft / this.stats.totalEntered
      : 0;
    this.stats.avgCycleTime = this.stats.totalServed > 0
      ? this.totalCycleTime / this.stats.totalServed
      : 0;

    const elapsedMinutes = Math.max(this.stats.elapsedTime / 60, 1 / 60);
    this.stats.throughputPerMinute = this.stats.totalPickedUp / elapsedMinutes;

    this.stats.perWindow = this.windowQueues.map((queue, index) => {
      const win = this.layout.windows[index];
      return {
        id: win.id,
        name: win.name,
        category: win.category,
        queueLength: queue.agents.length + (queue.serving ? 1 : 0),
        isServing: queue.serving !== null,
        servedCount: queue.servedCount,
        avgWaitTime: queue.servedCount > 0 ? queue.totalWaitTime / queue.servedCount : 0,
        maxQueueLength: queue.maxQueueLength,
        utilization: this.stats.elapsedTime > 0
          ? Math.min(1, queue.busyTime / this.stats.elapsedTime)
          : 0,
        throughputPerMinute: queue.servedCount / elapsedMinutes,
        serviceMean: win.serviceMean,
        preorderOnly: win.preorderOnly,
      };
    });

    if (this.config.pickupPolicy === 'timed-slots') {
      this.stats.recommendedQueues = this.getWindowLoads()
        .filter(canJoinWindow)
        .map((load) => ({
          index: load.index,
          name: this.layout.windows[load.index].name,
          queueLength: load.queueLength,
          estimatedWait: estimateWindowWait(load),
        }))
        .sort((a, b) => a.estimatedWait - b.estimatedWait);
    }

    if (this.config.collectHeatmap !== false) {
      const heatmapCells = this.buildHeatmapCells();
      this.stats.heatmap = heatmapCells;
      this.stats.hotspots = this.findHotspots(heatmapCells);
    }
  }

  private summarizeCohort(observations: CohortObservations, previous: CohortStats): CohortStats {
    const { arrived, pickedUp, abandoned, waits } = observations;
    if (arrived === previous.arrived && pickedUp === previous.pickedUp && abandoned === previous.abandoned) {
      return previous;
    }
    const newWaits = pickedUp !== previous.pickedUp;
    return {
      arrived,
      pickedUp,
      abandoned,
      pending: arrived - pickedUp - abandoned,
      avgWaitTime: newWaits ? average(waits) : previous.avgWaitTime,
      waitTimeP95: newWaits ? percentile(waits, 0.95) : previous.waitTimeP95,
    };
  }

  private buildHeatmapCells(): HeatmapCell[] {
    const cellSize = this.config.heatmapCellSize ?? 1;
    let maxValue = 0;
    for (const row of this.heatmap) {
      for (const value of row) {
        maxValue = Math.max(maxValue, value);
      }
    }
    if (maxValue <= 0) return [];

    const cells: HeatmapCell[] = [];
    for (let row = 0; row < this.heatmapRows; row++) {
      for (let col = 0; col < this.heatmapCols; col++) {
        const value = this.heatmap[row][col];
        if (value <= 0) continue;
        cells.push({
          x: col * cellSize + cellSize / 2,
          z: row * cellSize + cellSize / 2,
          value,
          normalized: value / maxValue,
        });
      }
    }
    return cells;
  }

  private findHotspots(cells: HeatmapCell[]): Hotspot[] {
    const hotspots: Hotspot[] = [];
    const sorted = cells
      .filter((cell) => cell.normalized >= 0.15)
      .slice()
      .sort((a, b) => b.value - a.value);

    for (const cell of sorted) {
      const tooClose = hotspots.some((spot) => {
        const dx = spot.x - cell.x;
        const dz = spot.z - cell.z;
        return dx * dx + dz * dz < 6.25;
      });
      if (tooClose) continue;
      hotspots.push({
        x: cell.x,
        z: cell.z,
        intensity: cell.normalized,
        label: this.describeHotspot(cell),
      });
      if (hotspots.length >= 3) break;
    }

    return hotspots;
  }

  private describeHotspot(cell: HeatmapCell): string {
    const nearestWindow = this.layout.windows
      .map((win) => ({
        win,
        distance: Math.abs(win.queueStart.z - cell.z) + Math.max(0, win.queueStart.x - cell.x),
      }))
      .sort((a, b) => a.distance - b.distance)[0];

    if (
      nearestWindow &&
      Math.abs(nearestWindow.win.queueStart.z - cell.z) < 1.4 &&
      cell.x >= nearestWindow.win.position.x &&
      cell.x <= nearestWindow.win.queueStart.x + 18
    ) {
      return `${nearestWindow.win.name}排队区`;
    }

    const entranceDx = cell.x - this.layout.entrance.x;
    const entranceDz = cell.z - this.layout.entrance.z;
    if (entranceDx * entranceDx + entranceDz * entranceDz < 16) {
      return '主入口缓冲区';
    }

    const seatZoneX = this.layout.width * 0.48;
    if (cell.x >= seatZoneX) return '座位区通道';

    return '公共通道';
  }

  /** 清理已离开的 Agent，避免旧对象在内存中长期保留。 */
  cleanup() {
    this.agents = this.agents.filter((agent) => agent.state !== AgentState.Left);
  }
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
  return sorted[index];
}
