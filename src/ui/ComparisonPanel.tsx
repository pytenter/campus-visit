import type { PickupPolicy } from '../simulation/config';
import { PICKUP_POLICIES, type ComparisonResult, type PolicySummary } from '../simulation/experiment';

interface ComparisonPanelProps {
  result: ComparisonResult | null;
  status: 'idle' | 'running' | 'done' | 'error';
  progress: number;
  error?: string;
  policy: PickupPolicy;
  onExport: () => void;
  onPolicyChange: (policy: PickupPolicy) => void;
  onRun: () => void;
}

interface ComparisonRow {
  label: string;
  sublabel?: string;
  value: (summary: PolicySummary) => string;
}

const headlineRows: readonly ComparisonRow[] = [
  { label: '取餐成功率', value: ({ total }) => formatRate(total.pickupRate) },
  { label: '成功取餐', sublabel: '人', value: ({ total }) => formatCount(total.pickedUp) },
  { label: '取餐前放弃', sublabel: '人', value: ({ total }) => formatCount(total.abandoned) },
  { label: '总体 P95 等待', sublabel: '秒', value: ({ total }) => formatWait(total.p95Wait) },
  { label: '现场意向取餐成功率', value: ({ walkIn }) => formatRate(walkIn.pickupRate) },
  { label: '线上意向取餐成功率', value: ({ preorder }) => formatRate(preorder.pickupRate) },
  { label: '现场意向 P95', sublabel: '秒', value: ({ walkIn }) => formatWait(walkIn.p95Wait) },
  { label: '线上意向 P95', sublabel: '秒', value: ({ preorder }) => formatWait(preorder.p95Wait) },
  { label: '两组 P95 差值', sublabel: '现场 − 线上 · 秒', value: ({ p95Gap }) => formatSignedWait(p95Gap) },
];

const cohortRows: readonly ComparisonRow[] = [
  { label: '原有现场意向到达', sublabel: '人', value: ({ walkIn }) => formatCount(walkIn.arrived) },
  { label: '成功取餐／成功率', value: ({ walkIn }) => `${formatCount(walkIn.pickedUp)}／${formatRate(walkIn.pickupRate)}` },
  { label: '放弃／待结算', value: ({ walkIn }) => `${formatCount(walkIn.abandoned)}／${formatCount(walkIn.pending)}` },
  { label: '平均等待', sublabel: '秒', value: ({ walkIn }) => formatWait(walkIn.meanWait) },
  { label: '原有线上意向到达', sublabel: '人', value: ({ preorder }) => formatCount(preorder.arrived) },
  { label: '成功取餐／成功率', value: ({ preorder }) => `${formatCount(preorder.pickedUp)}／${formatRate(preorder.pickupRate)}` },
  { label: '放弃／待结算', value: ({ preorder }) => `${formatCount(preorder.abandoned)}／${formatCount(preorder.pending)}` },
  { label: '平均等待', sublabel: '秒', value: ({ preorder }) => formatWait(preorder.meanWait) },
  { label: '限额超额转现场', sublabel: '人', value: ({ slotFallbacks }) => formatCount(slotFallbacks) },
  { label: '取餐后无座离开', sublabel: '人', value: ({ seatFailures }) => formatCount(seatFailures) },
];

export function ComparisonPanel({ result, status, progress, error, policy, onExport, onPolicyChange, onRun }: ComparisonPanelProps) {
  return (
    <section className="sim-card sim-comparison" aria-labelledby="comparison-title">
      <header className="sim-card__header sim-comparison__header">
        <div>
          <h2 id="comparison-title">三方案对照</h2>
          <p className="sim-comparison__subtitle">固定到达客流与人员配置，比较取餐效率和两组顾客的等待差距。</p>
        </div>
        <div className="sim-comparison__actions">
          <button type="button" className="sim-button sim-button--primary" onClick={onRun} disabled={status === 'running'}>
            {status === 'running' ? '对照运行中' : result ? '重跑对照' : '运行三方案'}
          </button>
          {result && (
            <button type="button" className="sim-button" onClick={onExport} disabled={status === 'running'}>
              导出 CSV
            </button>
          )}
        </div>
      </header>

      {status === 'running' && (
        <div className="sim-comparison__progress">
          <progress max={1} value={progress} aria-label="对照进度" />
          <span>{Math.round(progress * 100)}%</span>
        </div>
      )}
      {status === 'error' && (
        <p className="sim-comparison__error" role="alert">{error ?? '对照运行失败，请重试。'}</p>
      )}

      {result ? (
        <>
          <p className="sim-comparison__setup">
            <strong>{result.scenarioName}</strong>
            <span>{result.windowCount} 个窗口 · 按每窗 1 组人员计 · {result.seatCount} 个座位</span>
            <span>每方案 {result.runCount} 次 · {formatDuration(result.arrivalSeconds)}到达期 + {formatDuration(result.drainSeconds)}收尾</span>
          </p>
          <ComparisonTable
            label="取餐效率与等待差距"
            rows={headlineRows}
            summaries={result.summaries}
            policy={policy}
            onPolicyChange={onPolicyChange}
          />
          <p className="sim-comparison__note">
            P95 越低，代表 95% 的成功取餐者在更短时间内开始接受服务。差值为正表示现场意向组的 P95 更高，比较时也要看两组的放弃情况。
          </p>
          <details className="sim-details sim-comparison__detail">
            <summary>两组顾客分别发生了什么</summary>
            <ComparisonTable label="按原始到达意向统计" rows={cohortRows} summaries={result.summaries} policy={policy} />
          </details>
        </>
      ) : (
        status === 'idle' && (
          <p className="sim-comparison__empty">运行后可查看三种规则各自的取餐成功率、放弃人数和两组顾客的 P95 等待。</p>
        )
      )}

      <details className="sim-details sim-comparison__method">
        <summary>统计口径与模型局限</summary>
        <ul>
          <li>每个随机种子在三种方案中复用。各方案用同样的到达时间与最初意向，C 名额用完后改走现场队列，仍计在线上意向组。</li>
          <li>等待从进门计到窗口开始服务，只统计最终成功取餐的人。P95 是该组 95% 取餐者等待时间的上界，放弃与到期仍未取餐的人另计。</li>
          <li>取餐成功率以到达顾客为分母。取餐后找不到座位仍计成功取餐；窗口与人手配置跨方案固定，B 调用现有窗口。</li>
          <li>参数为课程仿真假设，模型未纳入真实客流校准、线上下单与备餐耗时、场外预约等待及系统运维成本。</li>
        </ul>
      </details>
    </section>
  );
}

function ComparisonTable({
  label,
  rows,
  summaries,
  policy,
  onPolicyChange,
}: {
  label: string;
  rows: readonly ComparisonRow[];
  summaries: readonly PolicySummary[];
  policy: PickupPolicy;
  onPolicyChange?: (policy: PickupPolicy) => void;
}) {
  return (
    <table className="sim-comparison__table" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">指标</th>
          {PICKUP_POLICIES.map((item, index) => {
            const code = String.fromCharCode(65 + index);
            const active = item.id === policy;
            return (
              <th key={item.id} scope="col" data-active={active}>
                {onPolicyChange ? (
                  <button
                    className="sim-comparison__policy"
                    type="button"
                    onClick={() => onPolicyChange(item.id)}
                    aria-label={`在 3D 中查看方案 ${code}：${item.title}`}
                    aria-pressed={active}
                  >
                    <span>{code}</span>
                    {item.title}
                  </button>
                ) : `${code} ${item.title}`}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={`${row.label}-${index}`}>
            <th scope="row">
              {row.label}
              {row.sublabel && <span>{row.sublabel}</span>}
            </th>
            {PICKUP_POLICIES.map((item) => {
              const summary = summaries.find((candidate) => candidate.policy === item.id);
              return <td key={item.id} data-active={item.id === policy}>{summary ? row.value(summary) : '—'}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function formatCount(value: number) {
  return value.toLocaleString('zh-CN');
}

function formatRate(value: number | null) {
  return value === null ? '—' : `${(value * 100).toFixed(1)}%`;
}

function formatWait(value: number | null) {
  return value === null ? '—' : value.toFixed(1);
}

function formatSignedWait(value: number | null) {
  if (value === null) return '—';
  const magnitude = Math.abs(value).toFixed(1);
  if (magnitude === '0.0') return magnitude;
  return `${value > 0 ? '+' : '−'}${magnitude}`;
}

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes === 0) return `${remainder} 秒`;
  return remainder === 0 ? `${minutes} 分钟` : `${minutes} 分 ${remainder} 秒`;
}
