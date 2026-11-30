import { useRef, useState, useCallback, useEffect } from 'react';
import type { RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { SimulationEngine } from './simulation/engine';
import type { PickupPolicy, SimulationConfig } from './simulation/config';
import {
  MINGHU_SCENARIOS,
  createScenarioConfig,
  getScenarioById,
  minghuLunchPeak,
} from './simulation/config';
import { getScenarioSeatCapacity } from './simulation/layout';
import type { SimStats } from './simulation/stats';
import { AgentState } from './simulation/agent';
import { Canteen } from './scene/Canteen';
import { VoxelAgent } from './scene/VoxelAgent';
import { ControlPanel } from './ui/ControlPanel';
import { StatsPanel } from './ui/StatsPanel';
import type { StatsHistoryPoint } from './ui/StatsPanel';
import { Legend } from './ui/Legend';
import { ComparisonPanel } from './ui/ComparisonPanel';
import { comparisonCsv, FIXED_STEP_SECONDS, getArrivalDuration, PICKUP_POLICIES } from './simulation/experiment';
import type { ComparisonResult } from './simulation/experiment';
import type { ComparisonResponse } from './simulation/comparison.worker';
import type { CameraPose, CameraViewMode } from './scene/cameraViews';
import { easeInOutCubic, getCameraPose, getIntroPose } from './scene/cameraViews';
import './App.css';

const HISTORY_INTERVAL_SECONDS = 5;
const INITIAL_SCENARIO_ID = minghuLunchPeak.id;
const INTRO_DURATION = 2.4;
const DEMO_DURATION = 35;

const DEMO_PHASES = [
  { at: 0, view: 'overview', heatmap: false, subtitle: '进入高峰，观察两组学生怎样使用同一组窗口。' },
  { at: 7, view: 'queue', heatmap: false, subtitle: '看队伍如何分流。绿色光环标记原本有预点单意向的学生。' },
  { at: 15, view: 'queue', heatmap: true, subtitle: '热力层显示累计停留，结合队长定位压力较大的窗口。' },
  { at: 24, view: 'overview', heatmap: true, subtitle: '下方三方案对照使用同一批学生。比较两组的长等待与取餐成功率。' },
] as const;

/* Clone the engine stats object for safe React state updates. */
function cloneStats(stats: SimStats): SimStats {
  return {
    ...stats,
    queueLengths: [...stats.queueLengths],
    perWindow: stats.perWindow.map((win) => ({ ...win })),
    heatmap: stats.heatmap.map((cell) => ({ ...cell })),
    hotspots: stats.hotspots.map((spot) => ({ ...spot })),
  };
}

/** 每帧推进仿真引擎并定期更新统计、清理已离开 Agent。 */
function SimulationLoop({
  engine,
  speedRef,
  onStatsUpdate,
}: {
  engine: SimulationEngine;
  speedRef: RefObject<number>;
  onStatsUpdate: (stats: SimStats) => void;
}) {
  const cleanupTimer = useRef(0);
  const statsTimer = useRef(0);
  const accumulator = useRef(0);

  useFrame((_, delta) => {
    if (!engine.isRunning) return;
    const baseDt = Math.min(delta, 0.1);
    accumulator.current += baseDt * speedRef.current;
    while (accumulator.current >= FIXED_STEP_SECONDS) {
      engine.step(FIXED_STEP_SECONDS);
      accumulator.current -= FIXED_STEP_SECONDS;
      cleanupTimer.current += FIXED_STEP_SECONDS;
      if (cleanupTimer.current >= 2 - 1e-8) {
        engine.cleanup();
        cleanupTimer.current = 0;
      }
    }

    statsTimer.current += baseDt;
    if (statsTimer.current >= 0.25) {
      statsTimer.current = 0;
      onStatsUpdate(cloneStats(engine.stats));
    }
  });

  return null;
}

/** 控制相机开场、视角切换与巡航动画。 */
function CameraDirector({
  width,
  depth,
  viewMode,
  controlsRef,
}: {
  width: number;
  depth: number;
  viewMode: CameraViewMode;
  controlsRef: RefObject<OrbitControlsImpl | null>;
}) {
  const { camera, clock } = useThree();
  const introRef = useRef({
    elapsed: 0,
    done: false,
    from: getIntroPose(width, depth),
    to: getCameraPose('overview', width, depth),
  });
  const transitionRef = useRef<{
    elapsed: number;
    duration: number;
    from: CameraPose;
    to: CameraPose;
  } | null>(null);
  const cruiseAngleRef = useRef(-0.6);

  const applyPose = useCallback((pose: CameraPose) => {
    const controls = controlsRef.current;
    camera.position.set(...pose.position);
    if (controls) {
      controls.target.set(...pose.target);
      controls.update();
    } else {
      camera.lookAt(...pose.target);
    }
  }, [camera, controlsRef]);

  useEffect(() => {
    const introFrom = getIntroPose(width, depth);
    const introTo = getCameraPose('overview', width, depth);
    introRef.current = {
      elapsed: 0,
      done: false,
      from: introFrom,
      to: introTo,
    };
    transitionRef.current = null;
    applyPose(introFrom);
  }, [applyPose, depth, width]);

  useEffect(() => {
    if (!introRef.current.done || viewMode === 'cruise') return;
    const controls = controlsRef.current;
    const currentTarget = controls?.target ?? new THREE.Vector3(width / 2, 0, depth / 2);
    transitionRef.current = {
      elapsed: 0,
      duration: 1.45,
      from: {
        position: camera.position.toArray() as [number, number, number],
        target: currentTarget.toArray() as [number, number, number],
      },
      to: getCameraPose(viewMode, width, depth),
    };
  }, [camera, controlsRef, depth, viewMode, width]);

  useFrame((_, delta) => {
    const controls = controlsRef.current;

    if (!introRef.current.done) {
      const intro = introRef.current;
      intro.elapsed += delta;
      const t = Math.min(1, intro.elapsed / INTRO_DURATION);
      const eased = easeInOutCubic(t);
      const pose = interpolatePose(intro.from, intro.to, eased);
      applyPose(pose);
      if (t >= 1) {
        intro.done = true;
      }
      return;
    }

    if (viewMode === 'cruise') {
      cruiseAngleRef.current += delta * 0.2;
      const center = new THREE.Vector3(width / 2, 0.1, depth / 2);
      const radius = Math.max(width, depth) * 0.72;
      const height = 17 + Math.sin(clock.elapsedTime * 0.35) * 1.2;
      camera.position.set(
        center.x + Math.sin(cruiseAngleRef.current) * radius,
        height,
        center.z + Math.cos(cruiseAngleRef.current) * radius,
      );
      if (controls) {
        controls.target.copy(center);
        controls.update();
      } else {
        camera.lookAt(center);
      }
      return;
    }

    const transition = transitionRef.current;
    if (!transition) return;
    transition.elapsed += delta;
    const t = Math.min(1, transition.elapsed / transition.duration);
    applyPose(interpolatePose(transition.from, transition.to, easeInOutCubic(t)));
    if (t >= 1) {
      transitionRef.current = null;
    }
  });

  return null;
}

function interpolatePose(from: CameraPose, to: CameraPose, t: number): CameraPose {
  return {
    position: [
      THREE.MathUtils.lerp(from.position[0], to.position[0], t),
      THREE.MathUtils.lerp(from.position[1], to.position[1], t),
      THREE.MathUtils.lerp(from.position[2], to.position[2], t),
    ],
    target: [
      THREE.MathUtils.lerp(from.target[0], to.target[0], t),
      THREE.MathUtils.lerp(from.target[1], to.target[1], t),
      THREE.MathUtils.lerp(from.target[2], to.target[2], t),
    ],
  };
}

/** 应用主入口：组合仿真引擎、3D 场景、UI 控制和 Demo 逻辑。 */
function App() {
  const [scenarioId, setScenarioId] = useState(INITIAL_SCENARIO_ID);
  const [extraWindowCount, setExtraWindowCount] = useState(0);
  const [seatCount, setSeatCount] = useState(minghuLunchPeak.seats.count);
  const [policy, setPolicy] = useState<PickupPolicy>('shared-priority');
  const [engine] = useState(() => new SimulationEngine(createLiveConfig(
    INITIAL_SCENARIO_ID, 0, minghuLunchPeak.seats.count, 'shared-priority',
  )));
  const [revision, setRevision] = useState(0);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [cameraView, setCameraView] = useState<CameraViewMode>('overview');
  const [demoActive, setDemoActive] = useState(false);
  const [demoSubtitle, setDemoSubtitle] = useState('');
  const [stats, setStats] = useState<SimStats>(() => cloneStats(engine.stats));
  const [statsHistory, setStatsHistory] = useState<StatsHistoryPoint[]>([]);
  const [running, setRunning] = useState(false);
  const [speed, setSpeed] = useState(1);
  const speedRef = useRef(1);
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const demoRestoreRef = useRef({
    speed: 1,
    showHeatmap: true,
  });
  const [comparison, setComparison] = useState<ComparisonResult | null>(null);
  const [comparisonStatus, setComparisonStatus] = useState<'idle' | 'running' | 'done' | 'error'>('idle');
  const [comparisonProgress, setComparisonProgress] = useState(0);
  const [comparisonError, setComparisonError] = useState('');
  const comparisonWorker = useRef<Worker | null>(null);
  const sceneSection = useRef<HTMLElement | null>(null);
  useEffect(() => () => comparisonWorker.current?.terminate(), []);

  const resetWithConfig = useCallback((config: SimulationConfig) => {
    engine.pause();
    engine.reset(config);
    setRunning(false);
    setStats(cloneStats(engine.stats));
    setStatsHistory([]);
    setRevision((current) => current + 1);
  }, [engine]);

  function clearComparison() {
    comparisonWorker.current?.terminate();
    comparisonWorker.current = null;
    setComparison(null);
    setComparisonStatus('idle');
    setComparisonProgress(0);
    setComparisonError('');
  }

  function handleScenarioChange(nextScenarioId: string) {
    if (nextScenarioId === scenarioId) return;
    stopDemo();
    clearComparison();
    const count = Math.min(seatCount, getScenarioSeatCapacity(getScenarioById(nextScenarioId)));
    setScenarioId(nextScenarioId);
    setSeatCount(count);
    resetWithConfig(createLiveConfig(nextScenarioId, extraWindowCount, count, policy));
  }

  function handleSeatCountChange(count: number) {
    stopDemo();
    clearComparison();
    setSeatCount(count);
    resetWithConfig(createLiveConfig(scenarioId, extraWindowCount, count, policy));
  }

  function handleExtraWindowChange(count: number) {
    stopDemo();
    clearComparison();
    setExtraWindowCount(count);
    resetWithConfig(createLiveConfig(scenarioId, count, seatCount, policy));
  }

  function handlePolicyChange(nextPolicy: PickupPolicy) {
    if (nextPolicy === policy) return;
    const resume = running && !demoActive;
    stopDemo();
    setPolicy(nextPolicy);
    resetWithConfig(createLiveConfig(scenarioId, extraWindowCount, seatCount, nextPolicy));
    if (resume) handleStart();
  }

  const handleStart = useCallback(() => {
    engine.start();
    setRunning(true);
  }, [engine]);

  const handlePause = useCallback(() => {
    engine.pause();
    setRunning(false);
  }, [engine]);

  function handleReset() {
    stopDemo();
    resetWithConfig(createLiveConfig(scenarioId, extraWindowCount, seatCount, policy));
  }

  const handleSpeedChange = useCallback((nextSpeed: number) => {
    setSpeed(nextSpeed);
    speedRef.current = nextSpeed;
  }, []);

  const handleViewChange = useCallback((view: CameraViewMode) => {
    setCameraView((current) => (view === 'cruise' && current === 'cruise' ? 'overview' : view));
  }, []);

  const finishDemo = useCallback(() => {
    setDemoActive(false);
    setDemoSubtitle('');
    setCameraView('overview');
    setShowHeatmap(demoRestoreRef.current.showHeatmap);
    setSpeed(demoRestoreRef.current.speed);
    speedRef.current = demoRestoreRef.current.speed;
    engine.pause();
    setRunning(false);
    setStats(cloneStats(engine.stats));
  }, [engine]);

  function stopDemo() {
    if (demoActive) finishDemo();
  }

  function startDemo() {
    demoRestoreRef.current = {
      speed,
      showHeatmap,
    };
    const config = createLiveConfig(scenarioId, extraWindowCount, seatCount, policy);
    resetWithConfig(config);
    engine.start();
    const warmup = config.arrivalProfile?.warmupSeconds ?? 0;
    const steps = Math.round(warmup / FIXED_STEP_SECONDS);
    for (let i = 1; i <= steps; i++) {
      engine.step(FIXED_STEP_SECONDS);
      if (i % 20 === 0) engine.cleanup();
    }
    setStats(cloneStats(engine.stats));
    setDemoActive(true);
    setDemoSubtitle(DEMO_PHASES[0].subtitle);
    setCameraView('overview');
    setShowHeatmap(false);
    setSpeed(8);
    speedRef.current = 8;
    setRunning(true);
    if (comparisonStatus !== 'done') startComparison();
  }

  function startComparison() {
    if (comparisonWorker.current) return;
    setComparison(null);
    setComparisonProgress(0);
    setComparisonError('');
    setComparisonStatus('running');
    try {
      const worker = new Worker(new URL('./simulation/comparison.worker.ts', import.meta.url), { type: 'module' });
      comparisonWorker.current = worker;
      function releaseWorker() {
        worker.terminate();
        comparisonWorker.current = null;
      }
      worker.onmessage = ({ data }: MessageEvent<ComparisonResponse>) => {
        if (comparisonWorker.current !== worker) return;
        if (data.type === 'progress') {
          setComparisonProgress(data.progress);
          return;
        }
        releaseWorker();
        if (data.type === 'done') {
          setComparison(data.result);
          setComparisonStatus('done');
        } else {
          setComparisonError(data.message);
          setComparisonStatus('error');
        }
      };
      worker.onerror = () => {
        if (comparisonWorker.current !== worker) return;
        releaseWorker();
        setComparisonError('仿真进程未能完成，可以重试。');
        setComparisonStatus('error');
      };
      worker.postMessage(createLiveConfig(scenarioId, extraWindowCount, seatCount, policy));
    } catch {
      comparisonWorker.current?.terminate();
      comparisonWorker.current = null;
      setComparisonError('无法启动对照实验，可以重试。');
      setComparisonStatus('error');
    }
  }

  function exportComparison() {
    if (!comparison) return;
    const url = URL.createObjectURL(new Blob(['\uFEFF', comparisonCsv(comparison)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${comparison.scenarioName}-取餐规则对照.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function updateLiveStats(nextStats: SimStats) {
    setStats(nextStats);
    setStatsHistory((previous) => {
      const time = Math.floor((nextStats.elapsedTime + 1e-8) / HISTORY_INTERVAL_SECONDS) * HISTORY_INTERVAL_SECONDS;
      if (time === 0 || (previous.at(-1)?.time ?? 0) >= time) return previous;
      return [...previous, {
        time,
        queueTotal: nextStats.queueLengths.reduce((total, length) => total + length, 0),
        agents: nextStats.currentAgents,
        avgWait: nextStats.avgWaitTime,
        p95Wait: nextStats.waitTimeP95,
      }];
    });
  }

  useEffect(() => {
    if (!demoActive) return undefined;

    const startedAt = performance.now();
    const id = window.setInterval(() => {
      const elapsed = (performance.now() - startedAt) / 1000;
      if (elapsed >= DEMO_DURATION) {
        finishDemo();
        return;
      }

      const phase = DEMO_PHASES
        .filter((candidate) => elapsed >= candidate.at)
        .at(-1) ?? DEMO_PHASES[0];
      setCameraView(phase.view);
      setShowHeatmap(phase.heatmap);
      setDemoSubtitle(phase.subtitle);
    }, 250);

    return () => window.clearInterval(id);
  }, [demoActive, finishDemo]);

  const visibleAgents = engine.agents.filter((agent) => agent.state !== AgentState.Left);
  const scenario = getScenarioById(scenarioId);
  const policyLabel = PICKUP_POLICIES.find(({ id }) => id === policy)?.title;
  const guidance = policy === 'timed-slots' ? stats.recommendedQueues[0] : undefined;

  return (
    <main className="canteen-app">
      <header className="canteen-heading">
        <div>
          <div className="canteen-course">设计思维·创新课程 / 食堂高峰仿真</div>
          <h1>高峰取餐，怎样分流才公平？</h1>
          <p>同样的客流和人手，比较现场排队与预点单学生的等待和取餐机会。</p>
        </div>
        <a className="canteen-compare-link" href="#comparison">查看三方案对照 <span aria-hidden="true">↓</span></a>
      </header>
      <div className="canteen-grid">
        <section className="canteen-scene" ref={sceneSection} aria-label="食堂三维仿真">
          <div className="canteen-scene-heading">
            <div><strong>{scenario.name}</strong><span>{policyLabel}</span></div>
            <span>{engine.layout.windows.length} 窗口 / {engine.layout.seats.length} 座 · 模拟 {Math.floor(stats.elapsedTime)} 秒</span>
          </div>
          {guidance && <p className="canteen-guidance">预计较快：{guidance.name} · 窗口排队约 {Math.ceil(guidance.estimatedWait)} 秒</p>}
          <div className="canteen-canvas">
            <Canvas
              shadows="percentage"
              dpr={[1, 1.75]}
              camera={{ position: [18, 22, -10], fov: 48 }}
              gl={{ antialias: true }}
              style={{ width: '100%', height: '100%' }}
            >
              <CameraDirector
                width={engine.layout.width}
                depth={engine.layout.depth}
                viewMode={cameraView}
                controlsRef={controlsRef}
              />
              <color attach="background" args={['#11181C']} />
              <fog attach="fog" args={['#11181C', 34, 76]} />
              <hemisphereLight color="#DDEEFF" groundColor="#1F1713" intensity={0.42} />
              <ambientLight color="#F5F0E8" intensity={0.42} />
              <directionalLight
                color="#FFF6DE"
                position={[18, 28, 8]}
                intensity={1.55}
                castShadow
                shadow-mapSize-width={2048}
                shadow-mapSize-height={2048}
              />
              <spotLight
                color="#8FD3FF"
                position={[engine.layout.entrance.x, 8, -3]}
                target-position={[engine.layout.entrance.x, 0, 2]}
                intensity={16}
                distance={26}
                angle={0.52}
                penumbra={0.78}
              />
              <spotLight
                color="#FFE6A3"
                position={[5, 8, engine.layout.depth / 2]}
                intensity={10}
                distance={30}
                angle={0.68}
                penumbra={0.88}
              />

              <Canteen
                layout={engine.layout}
                queueLengths={stats.queueLengths}
                perWindow={stats.perWindow}
                heatmap={stats.heatmap}
                showHeatmap={showHeatmap}
                warningThreshold={10}
                recommendedWindow={guidance?.index}
              />

              {visibleAgents.map((agent) => (
                <VoxelAgent key={agent.id} agent={agent} />
              ))}

              <SimulationLoop
                key={revision}
                engine={engine}
                speedRef={speedRef}
                onStatsUpdate={updateLiveStats}
              />

              <OrbitControls
                ref={controlsRef}
                target={[engine.layout.width / 2, 0, engine.layout.depth / 2]}
                makeDefault
                maxPolarAngle={Math.PI / 2.15}
                enableDamping
                dampingFactor={0.08}
              />
            </Canvas>
          {demoSubtitle && <div className="canteen-subtitle" role="status">{demoSubtitle}</div>}
          </div>
          <Legend />
        </section>
        <div className="canteen-control">
          <ControlPanel
            scenarios={MINGHU_SCENARIOS}
            scenarioId={scenarioId}
            extraWindowCount={extraWindowCount}
            showHeatmap={showHeatmap}
            isRunning={running}
            speed={speed}
            activeView={cameraView}
            demoActive={demoActive}
            onScenarioChange={handleScenarioChange}
            onExtraWindowChange={handleExtraWindowChange}
            onHeatmapToggle={setShowHeatmap}
            onStart={handleStart}
            onPause={handlePause}
            onReset={handleReset}
            onSpeedChange={handleSpeedChange}
            onViewChange={handleViewChange}
            onDemoToggle={demoActive ? finishDemo : startDemo}
            seatCount={seatCount}
            onSeatCountChange={handleSeatCountChange}
            seatLimit={getScenarioSeatCapacity(scenario)}
            policy={policy}
            onPolicyChange={handlePolicyChange}
          />
        </div>
      </div>
      <div className="canteen-results" id="comparison">
        <ComparisonPanel
          result={comparison}
          status={comparisonStatus}
          progress={comparisonProgress}
          error={comparisonError}
          policy={policy}
          onExport={exportComparison}
          onPolicyChange={(nextPolicy) => {
            handlePolicyChange(nextPolicy);
            sceneSection.current?.scrollIntoView({ block: 'start' });
          }}
          onRun={startComparison}
        />
      </div>
      <div className="canteen-live">
        <StatsPanel stats={stats} history={statsHistory} policy={policy} />
      </div>
    </main>
  );
}

function createLiveConfig(scenarioId: string, extraWindowCount: number, seatCount: number, policy: PickupPolicy): SimulationConfig {
  const config = createScenarioConfig(getScenarioById(scenarioId), extraWindowCount);
  return {
    ...config,
    seatCount,
    pickupPolicy: policy,
    arrivalCutoffSeconds: getArrivalDuration(config),
  };
}

export default App;
