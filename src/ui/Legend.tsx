import { AgentState, STATE_COLORS } from '../simulation/agent';

const STATE_LABELS: Record<AgentState, string> = {
  [AgentState.Entering]: '进入',
  [AgentState.ChoosingWindow]: '选窗口',
  [AgentState.Queuing]: '排队',
  [AgentState.Ordering]: '服务',
  [AgentState.FindingSeat]: '找座',
  [AgentState.Dining]: '就餐',
  [AgentState.Leaving]: '离开',
  [AgentState.Left]: '已离开',
};

const visibleStates = Object.values(AgentState).filter((state) => state !== AgentState.Left);

export function Legend() {
  return (
    <ul className="sim-legend" aria-label="顾客状态图例">
      {visibleStates.map((state) => (
        <li key={state}>
          <span className="sim-legend__swatch" style={{ backgroundColor: STATE_COLORS[state] }} aria-hidden="true" />
          {STATE_LABELS[state]}
        </li>
      ))}
      <li>
        <span className="sim-legend__intent" aria-hidden="true" />
        绿环标记原有线上意向
      </li>
    </ul>
  );
}
