import type { PickupPolicy, SimulationScenario } from '../simulation/config';
import { PICKUP_POLICIES } from '../simulation/experiment';
import type { CameraViewMode } from '../scene/cameraViews';

interface ControlPanelProps {
  scenarios: readonly SimulationScenario[];
  scenarioId: string;
  policy: PickupPolicy;
  extraWindowCount: number;
  showHeatmap: boolean;
  isRunning: boolean;
  speed: number;
  activeView: CameraViewMode;
  demoActive: boolean;
  seatCount: number;
  seatLimit: number;
  onScenarioChange: (scenarioId: string) => void;
  onPolicyChange: (policy: PickupPolicy) => void;
  onExtraWindowChange: (count: number) => void;
  onHeatmapToggle: (visible: boolean) => void;
  onStart: () => void;
  onPause: () => void;
  onReset: () => void;
  onSpeedChange: (speed: number) => void;
  onViewChange: (view: CameraViewMode) => void;
  onDemoToggle: () => void;
  onSeatCountChange: (count: number) => void;
}

const speedOptions = [1, 2, 4, 8];
const viewOptions: { id: CameraViewMode; label: string }[] = [
  { id: 'overview', label: '总览' },
  { id: 'queue', label: '窗口' },
  { id: 'seating', label: '座区' },
  { id: 'entrance', label: '入口' },
  { id: 'cruise', label: '巡航' },
];

export function ControlPanel({
  scenarios,
  scenarioId,
  policy,
  extraWindowCount,
  showHeatmap,
  isRunning,
  speed,
  activeView,
  demoActive,
  seatCount,
  seatLimit,
  onScenarioChange,
  onPolicyChange,
  onExtraWindowChange,
  onHeatmapToggle,
  onStart,
  onPause,
  onReset,
  onSpeedChange,
  onViewChange,
  onDemoToggle,
  onSeatCountChange,
}: ControlPanelProps) {
  const currentPolicy = PICKUP_POLICIES.find((item) => item.id === policy);
  const baseWindowCount = scenarios.find((scenario) => scenario.id === scenarioId)?.windows.length ?? 6;

  return (
    <section className="sim-card sim-control" aria-labelledby="sim-control-title">
      <div className="sim-card__header">
        <h2 id="sim-control-title">3D 推演</h2>
        <span className="sim-run-state" data-running={isRunning}>
          {isRunning ? '运行中' : '未运行'}
        </span>
      </div>

      <fieldset className="sim-control__group">
        <legend>取餐方案</legend>
        <div className="sim-policy-picker">
          {PICKUP_POLICIES.map((item, index) => (
            <button
              key={item.id}
              type="button"
              className="sim-button sim-policy-button"
              onClick={() => onPolicyChange(item.id)}
              aria-pressed={item.id === policy}
            >
              <span className="sim-policy-code">{String.fromCharCode(65 + index)}</span>
              <span>{item.title}</span>
            </button>
          ))}
        </div>
        <p className="sim-policy-description">{currentPolicy?.description}</p>
      </fieldset>

      <div className="sim-control__settings">
        <fieldset className="sim-control__group">
          <legend>食堂时段</legend>
          <div className="sim-segment">
            {scenarios.map((scenario) => (
              <button
                key={scenario.id}
                type="button"
                className="sim-button"
                onClick={() => onScenarioChange(scenario.id)}
                aria-pressed={scenario.id === scenarioId}
              >
                {scenario.period === 'lunch' ? '午高峰' : '晚高峰'}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="sim-select-field">
          仿真倍速
          <select value={speed} onChange={(event) => onSpeedChange(Number(event.target.value))}>
            {speedOptions.map((option) => (
              <option key={option} value={option}>{option}×</option>
            ))}
          </select>
        </label>
      </div>

      <div className="sim-control__actions">
        <button type="button" className="sim-button sim-button--primary" onClick={isRunning ? onPause : onStart}>
          {isRunning ? '暂停' : '开始'}
        </button>
        <button type="button" className="sim-button" onClick={onReset}>重置</button>
        <button type="button" className="sim-button" onClick={onDemoToggle} aria-pressed={demoActive}>
          {demoActive ? '退出导览' : '自动导览'}
        </button>
      </div>

      <fieldset className="sim-control__group">
        <legend>观察视角</legend>
        <div className="sim-segment sim-segment--views">
          {viewOptions.map((option) => (
            <button
              key={option.id}
              type="button"
              className="sim-button"
              onClick={() => onViewChange(option.id)}
              aria-pressed={activeView === option.id}
            >
              {option.label}
            </button>
          ))}
        </div>
      </fieldset>

      <div className="sim-control__footer">
        <label className="sim-toggle">
          <input
            type="checkbox"
            checked={showHeatmap}
            onChange={(event) => onHeatmapToggle(event.target.checked)}
          />
          <span>拥堵热力图</span>
        </label>
        <details className="sim-details sim-control__advanced">
          <summary>窗口与座位</summary>
          <div className="sim-control__advanced-fields">
            <label className="sim-select-field">
              窗口数量
              <select value={extraWindowCount} onChange={(event) => onExtraWindowChange(Number(event.target.value))}>
                {[0, 1, 2].map((count) => (
                  <option key={count} value={count}>
                    {count === 0 ? `维持 ${baseWindowCount} 窗` : `增设 ${count} 窗（共 ${baseWindowCount + count} 窗）`}
                  </option>
                ))}
              </select>
            </label>
            <label className="sim-select-field" htmlFor="seat-count">
              <span>座位数量 <strong>{seatCount}</strong></span>
              <input
                id="seat-count"
                type="range"
                min={20}
                max={seatLimit}
                step={1}
                value={seatCount}
                onChange={(event) => onSeatCountChange(Number(event.target.value))}
              />
            </label>
            <p className="sim-muted">一次对照中的三组方案使用同一套窗口与座位配置。</p>
          </div>
        </details>
      </div>
    </section>
  );
}
