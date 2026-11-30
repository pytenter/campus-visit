import { Agent, AgentState } from './agent';
import type { SimulationConfig, VisitorBatch } from './config';
import { DEFAULT_CONFIG, createScenarioConfig, minghuLunchPeak } from './config';
import type { CanteenLayout } from './layout';
import { createDefaultLayout, createScenarioLayout } from './layout';
import type { HeatmapCell, Hotspot, SimStats } from './stats';
import { createEmptyStats } from './stats';
import type { WindowLoad } from './routing';
import { selectWindowByPreference } from './routing';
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
  waitTimes: number[];
  maxQueueLength: number;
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
  const u1 = Math.max(random(), 1e-6);
  const u2 = Math.max(random(), 1e-6);
  const z0 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return Math.max(min, mean + z0 * std);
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
  private visitorBatches: VisitorBatch[] = [];
  private nextBatch = 0;
  private cycleTimes: number[] = [];
  private heatmap: number[][] = [];
  private heatmapCols = 0;
  private heatmapRows = 0;
  private random: () => number;
  private visitorRandom: () => number;

  /** FSM 执行器：负责状态转移条件检查，返回 effects 列表 */
  private fsmExecutor: StateMachineExecutor;

  /** 初始化仿真引擎，创建布局、窗口队列、随机数和 FSM 执行器。 */
  constructor(
    config: SimulationConfig = createScenarioConfig(minghuLunchPeak),
    private readonly collectHeatmap = true,
  ) {
    this.config = this.normalizeConfig(config);
    this.layout = this.createLayout();
    this.stats = createEmptyStats(this.config.windowCount, this.layout.windows);
    this.windowQueues = this.createWindowQueues();
    this.random = createSeededRandom(this.config.seed ?? 1);
    this.visitorRandom = createSeededRandom((this.config.seed ?? 1) ^ 0x9e3779b9);
    this.resetVisitorBatches();
    this.heatmap = [];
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
    this.cycleTimes = [];
    this.random = createSeededRandom(this.config.seed ?? 1);
    this.visitorRandom = createSeededRandom((this.config.seed ?? 1) ^ 0x9e3779b9);
    this.resetVisitorBatches();
    this.resetHeatmap();
  }

  private resetVisitorBatches() {
    this.visitorBatches = [...(this.config.visitorBatches ?? [])].sort((a, b) => a.atSecond - b.atSecond);
    this.nextBatch = 0;
  }

  get originalDinerWaitP95(): number | null {
    return this.originalDinerWaits.length ? percentile(this.originalDinerWaits, 0.95) : null;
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

  /** 当前窗口负载快照，包含正在服务的人 */
  getWindowLoads(): WindowLoad[] {
    return this.windowQueues.map((queue, index) => {
      const win = this.layout.windows[index];
      return {
        index,
        queueLength: queue.agents.length + (queue.serving ? 1 : 0),
        serviceMean: win?.serviceMean ?? this.config.serviceTime,
        queueCapacity: win?.queueCapacity,
      };
    });
  }

  /** 为 Agent 选择最优窗口，基于偏好和队列负载。 */
  chooseWindowForAgent(agent: Agent) {
    return selectWindowByPreference(agent, this.getWindowLoads());
  }

  /** 推进一个时间步，执行到达、移动、队列和统计更新。 */
  step(dt: number) {
    if (!this.running) return;

    this.stats.elapsedTime += dt;

    this.arrivalAccum += this.getArrivalRate() * dt;
    while (this.arrivalAccum >= 1) {
      this.arrivalAccum -= 1;
      this.spawnAgent();
    }

    while (this.visitorBatches[this.nextBatch]?.atSecond <= this.stats.elapsedTime) {
      const batch = this.visitorBatches[this.nextBatch++];
      for (let i = 0; i < batch.count; i++) this.spawnAgent('visitor');
    }

    for (const agent of this.agents) {
      this.updateAgent(agent, dt);
    }

    this.updateWindowQueues(dt);
    if (this.collectHeatmap) this.recordHeatmap(dt);
    this.updateStats();
  }

  private normalizeConfig(config: SimulationConfig): SimulationConfig {
    if (config.scenario) {
      return {
        ...DEFAULT_CONFIG,
        ...config,
        scenarioId: config.scenarioId ?? config.scenario.id,
        scenarioName: config.scenarioName ?? config.scenario.name,
        windowCount: config.scenario.windows.length,
        seatCount: config.seatCount ?? config.scenario.seats.count,
        // 优先使用传入的 arrivalProfile，其次使用场景的，最后使用 config 中的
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
      windowCount: config.windowCount,
      seatCount: config.seatCount,
    };
  }

  private createLayout(): CanteenLayout {
    // 如果选择了场景（如午高峰），调用 createScenarioLayout 并传入最新的 seatCount
    if (this.config.scenario) {
      return createScenarioLayout(this.config.scenario, this.config.seatCount);
    }
    
    // 如果没有场景，使用默认布局生成器（这一行原本就带了 seatCount）
    const layout = createDefaultLayout(this.config.windowCount, this.config.seatCount);
    layout.windows = layout.windows.map((win) => ({
      ...win,
      serviceMean: this.config.serviceTime,
      serviceStd: Math.max(0.5, this.config.serviceTime * 0.18),
    }));
    return layout;
  }

  private createWindowQueues(): WindowQueue[] {
    return this.layout.windows.map(() => ({
      agents: [],
      serving: null,
      busyTime: 0,
      servedCount: 0,
      waitTimes: [],
      maxQueueLength: 0,
    }));
  }

  private resetHeatmap() {
    const cellSize = this.config.heatmapCellSize ?? 1;
    this.heatmapCols = Math.max(1, Math.ceil(this.layout.width / cellSize));
    this.heatmapRows = Math.max(1, Math.ceil(this.layout.depth / cellSize));
    this.heatmap = Array.from({ length: this.heatmapRows }, () =>
      new Array(this.heatmapCols).fill(0),
    );
  }

  private getArrivalRate(): number {
    const profile = this.config.arrivalProfile;
    if (!profile) return this.config.arrivalRate;

    const t = this.stats.elapsedTime;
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
  private spawnAgent(source: Agent['source'] = 'diner') {
    const random = source === 'diner' ? this.random : this.visitorRandom;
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
    const agent = new Agent(spawn, this.config.moveSpeed, maxPatience, {
      id: source === 'diner' ? this.stats.originalDinersEntered : -(this.stats.visitorsEntered + 1),
      source,
      windowPreferences: this.createWindowPreferences(random),
      queueTolerance,
      enteredAtTime: this.stats.elapsedTime,
    });

    // 15% 的概率生成手机预点单的 VIP 顾客
    agent.isMobileOrder = random() < 0.15;
    // 20% 的人有“网红打卡/羊群效应”心理（由种子随机数确定，保证可复现）
    agent.isTrendFollower = random() < 0.2;
    this.agents.push(agent);
    this.stats.totalEntered++;
    if (source === 'diner') this.stats.originalDinersEntered++;
    else this.stats.visitorsEntered++;
  }

  private createWindowPreferences(random: () => number): number[] {
    const preferences = this.layout.windows.map((win) => win.id);
    if (preferences.length === 0) return preferences;

    for (let i = preferences.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [preferences[i], preferences[j]] = [preferences[j], preferences[i]];
    }

    const profile = this.config.agentProfile ?? DEFAULT_CONFIG.agentProfile;
    if ((profile?.preferenceNoise ?? 0) < random()) {
      const fastFirst = preferences
        .slice()
        .sort((a, b) => this.layout.windows[a].serviceMean - this.layout.windows[b].serviceMean);
      const favorite = preferences[0];
      return [favorite, ...fastFirst.filter((id) => id !== favorite)];
    }

    return preferences;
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
    agent.moveToward(dt);
    agent.stateTimer += dt;
    agent.patience -= dt;
    
    // 【新增】：在排队时调用跳槽检测
    this.trySwapQueue(agent, dt);

    this.updateQueueTarget(agent);
  }

  /** Ordering tick：走向窗口柜台（服务计时由 updateWindowQueues 管理） */
  private tickOrdering(agent: Agent, dt: number) {
    if (agent.target) {
      agent.moveToward(dt);
    }
  }

  private tickFindingSeat(agent: Agent, dt: number) {
    if (agent.assignedSeat < 0) {
      // 仍未找到座位：持续消耗耐心，耐心耗尽后由 RULE_FINDING_SEAT_TO_LEAVING 触发离开
      agent.patience -= dt;
      // 1. 尝试找空座
      const seat = this.layout.seats.find((candidate) => !candidate.occupied);
      if (seat) {
        seat.occupied = true;
        agent.assignedSeat = seat.id;
        agent.target = { ...seat.position };
      } else {
        // 2. 【新增】：全场爆满时的“巡逻逻辑”
        // 如果没有目标，或者已经走到了上一个巡逻点，就再随机选一个就餐区的新坐标
        if (!agent.target) {
          agent.target = {
            x: 18 + this.random() * 15, // 限制在就餐区 X 坐标范围 (18~33)
            z: 2 + this.random() * 18,  // 限制在就餐区 Z 坐标范围 (2~20)
          };
        }
        // 缓慢地在就餐区踱步（降低移动速度以表现“四处张望”的状态）
        const originalSpeed = agent.speed;
        agent.speed = originalSpeed * 0.6; 
        agent.moveToward(dt);
        agent.speed = originalSpeed; // 恢复速度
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

  // 在 engine.ts 修改 updateQueueTarget
  private updateQueueTarget(agent: Agent) {
    if (agent.assignedWindow < 0) return;
    const queue = this.windowQueues[agent.assignedWindow];
    if (!queue) return;

    const posInQueue = queue.agents.indexOf(agent);
    if (posInQueue < 0) return;

    const win = this.layout.windows[agent.assignedWindow];
    
    // 【新增】：利用 agent.id 生成伪随机偏移量，让他左右稍微错开一点站着
    // 用 Math.sin(agent.id) 可以保证同一个人的偏移是固定的，不会发生抖动
    const jitterX = Math.sin(agent.id * 12.3) * 0.25; 
    const jitterZ = Math.cos(agent.id * 7.8) * 0.25;

    agent.target = {
      x: win.queueStart.x + win.queueDirection.x * posInQueue * 1.2 + jitterX,
      z: win.queueStart.z + win.queueDirection.z * posInQueue * 1.2 + jitterZ,
    };
  }

  private handleChoosingWindow(agent: Agent) {
    const loads = this.getWindowLoads();

    // 【目标 6】：刚进来发现爆满，按概率止步放弃
    const allCrowded = loads.length > 0 && loads.every(load => load.queueLength > 7);
    if (allCrowded && this.random() < 0.6) {
      agent.target = { ...this.layout.exit };
      agent.state = AgentState.Leaving;
      this.recordQueueAbandonment(agent);
      return;
    }

    const choice = this.chooseWindowForAgent(agent);
    if (choice.windowIndex < 0) {
      agent.target = { ...this.layout.exit };
      agent.state = AgentState.Leaving;
      return;
    }

    agent.assignedWindow = choice.windowIndex;
    agent.fallbackLevel = choice.fallbackLevel;
    agent.waitStartTime = this.stats.elapsedTime;

    const queue = this.windowQueues[choice.windowIndex];

    // ==========================================
    // 【修改点】：手机预点单插队逻辑 (Jockeying Priority)
    // ==========================================
    if (agent.isMobileOrder) {
      // 插入到排队队列的【最前面】（索引 0）
      queue.agents.unshift(agent); 
      // 走得比平时快 1.5 倍以表现优越感
      agent.speed *= 1.5; 
    } else {
      // 普通人老老实实加到队尾
      queue.agents.push(agent); 
    }
    // ==========================================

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
          if (durationKey === 'serviceTime') {
            agent.stateDuration = samplePositiveNormal(
              this.random,
              this.config.serviceTime,
              this.config.serviceTime * 0.18,
              0.5,
            );
          } else if (durationKey === 'diningTime') {
            agent.stateDuration = samplePositiveNormal(
              this.random,
              this.config.diningTime,
              this.config.diningTime * 0.2,
              2,
            );
          }
          break;
        }

        case 'dequeue_agent':
          this.removeFromQueue(agent);
          break;

        case 'release_seat':
          if (agent.assignedSeat >= 0) {
            const seat = this.layout.seats[agent.assignedSeat];
            if (seat) seat.occupied = false;
          }
          break;

        default:
          break;
      }
    }
  }

  private onStateTransition(agent: Agent, fromState: AgentState, toState: AgentState) {
    if (toState !== AgentState.Leaving) return;

    agent.target = { ...this.layout.exit };

    // 统计逻辑修改
    if (fromState === AgentState.Queuing) {
      this.recordQueueAbandonment(agent);
    }

    if (fromState === AgentState.FindingSeat) {
      // 【修改点】：既然他在找座位时放弃了，也应该计入“放弃离开”总数
      this.stats.totalLeft++; 
      this.stats.totalSeatFailures++; // 同时保留这个指标，记录是因为没座才放弃的
    }

    if (fromState === AgentState.Dining) {
      this.stats.totalServed++;
      this.cycleTimes.push(this.stats.elapsedTime - agent.enteredAtTime);
    }
  }

  private recordQueueAbandonment(agent: Agent) {
    this.stats.totalLeft++;
    if (agent.source === 'diner') this.stats.originalDinersAbandonedQueue++;
  }

  /** 更新窗口队列状态，处理服务进入、出队和订单完成。 */
  private updateWindowQueues(dt: number) {
    for (let i = 0; i < this.windowQueues.length; i++) {
      const queue = this.windowQueues[i];
      const win = this.layout.windows[i];

      if (!queue.serving && queue.agents.length > 0) {
        const first = queue.agents[0];
        const dx = first.position.x - win.queueStart.x;
        const dz = first.position.z - win.queueStart.z;
        if (dx * dx + dz * dz < 0.5) {
          queue.agents.shift();
          queue.serving = first;
          first.state = AgentState.Ordering;
          first.stateTimer = 0;
          const baseDuration = this.sampleWindowServiceDuration(i);
          first.stateDuration = queue.agents.length > 8 ? baseDuration * 0.5 : baseDuration;
          first.target = {
            x: win.position.x + 1.5,
            z: win.position.z,
          };

          const waitTime = first.waitStartTime === null
            ? first.stateTimer
            : this.stats.elapsedTime - first.waitStartTime;
          queue.waitTimes.push(waitTime);
          this.waitTimes.push(waitTime);
          if (first.source === 'diner') this.originalDinerWaits.push(waitTime);
        }
      }

      if (queue.serving) {
        queue.busyTime += dt;
        queue.serving.stateTimer += dt;
        if (queue.serving.stateTimer >= queue.serving.stateDuration) {
          queue.serving.state = AgentState.FindingSeat;
          queue.serving.stateTimer = 0;
          queue.serving.servedAtTime = this.stats.elapsedTime;
          queue.servedCount++;
          queue.serving = null;
        }
      }

      queue.maxQueueLength = Math.max(
        queue.maxQueueLength,
        queue.agents.length + (queue.serving ? 1 : 0),
      );
    }
  }

  // 【新增】：目标 5 - 排队队伍之间的“跳槽”逻辑
  private trySwapQueue(agent: Agent, dt: number) {
    // 性能优化：不需要每一帧都算。假设顾客每秒只有 20% 的概率东张西望观察其他队伍
    if (this.random() > 0.2 * dt) return;

    const currentWinIdx = agent.assignedWindow;
    if (currentWinIdx < 0) return;

    const currentQueue = this.windowQueues[currentWinIdx];
    const currentLength = currentQueue.agents.length + (currentQueue.serving ? 1 : 0);

    // 触发条件：自己所在的队列超过 8 人
    if (currentLength > 8) {
      const loads = this.getWindowLoads();
      // 寻找：不是自己当前窗口，且排队人数少于 5 人的候选窗口
      const validCandidates = loads.filter(l => l.index !== currentWinIdx && l.queueLength < 5);

      if (validCandidates.length > 0) {
        // 找到符合条件中人最少的一个窗口
        validCandidates.sort((a, b) => a.queueLength - b.queueLength);
        const targetWinIdx = validCandidates[0].index;

        // 执行物理跳槽动作！
        // 1. 从原队列数组中把自己摘掉
        const idxInOld = currentQueue.agents.indexOf(agent);
        if (idxInOld >= 0) currentQueue.agents.splice(idxInOld, 1);

        // 2. 加塞到新队列的末尾
        const newQueue = this.windowQueues[targetWinIdx];
        newQueue.agents.push(agent);

        // 3. 更新自己的窗口绑定
        agent.assignedWindow = targetWinIdx;
        
        // 注意：我们不需要在这里改坐标，因为下一帧的 updateQueueTarget 会自动计算新队伍的队尾坐标，
        // 3D 引擎会自动让方块人平滑地从旧队伍走到新队伍！
      }
    }
  }

  private sampleWindowServiceDuration(windowIndex: number): number {
    const win = this.layout.windows[windowIndex];
    return samplePositiveNormal(
      this.random,
      win?.serviceMean ?? this.config.serviceTime,
      win?.serviceStd ?? this.config.serviceTime * 0.18,
      0.5,
    );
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
    const active = this.agents.filter((agent) => agent.state !== AgentState.Left);
    this.stats.currentAgents = active.length;

    this.stats.queueLengths = this.windowQueues.map(
      (queue) => queue.agents.length + (queue.serving ? 1 : 0),
    );

    const occupied = this.layout.seats.filter((seat) => seat.occupied).length;
    this.stats.seatUtilization = this.layout.seats.length > 0
      ? occupied / this.layout.seats.length
      : 0;
    this.stats.seatPeakUtilization = Math.max(
      this.stats.seatPeakUtilization,
      this.stats.seatUtilization,
    );

    this.stats.avgWaitTime = average(this.waitTimes);
    this.stats.waitTimeP95 = percentile(this.waitTimes, 0.95);
    this.stats.abandonRate = this.stats.totalEntered > 0
      ? this.stats.totalLeft / this.stats.totalEntered
      : 0;
    this.stats.avgCycleTime = average(this.cycleTimes);

    const elapsedMinutes = Math.max(this.stats.elapsedTime / 60, 1 / 60);
    const totalWindowServed = this.windowQueues.reduce(
      (sum, queue) => sum + queue.servedCount,
      0,
    );
    this.stats.throughputPerMinute = totalWindowServed / elapsedMinutes;

    this.stats.perWindow = this.windowQueues.map((queue, index) => {
      const win = this.layout.windows[index];
      return {
        id: win.id,
        name: win.name,
        category: win.category,
        queueLength: queue.agents.length + (queue.serving ? 1 : 0),
        isServing: queue.serving !== null,
        servedCount: queue.servedCount,
        avgWaitTime: average(queue.waitTimes),
        maxQueueLength: queue.maxQueueLength,
        utilization: this.stats.elapsedTime > 0
          ? Math.min(1, queue.busyTime / this.stats.elapsedTime)
          : 0,
        throughputPerMinute: queue.servedCount / elapsedMinutes,
        serviceMean: win.serviceMean,
      };
    });

    if (this.collectHeatmap) {
      const heatmapCells = this.buildHeatmapCells();
      this.stats.heatmap = heatmapCells;
      this.stats.hotspots = this.findHotspots(heatmapCells);
    }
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
