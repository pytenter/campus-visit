import { useState, type CSSProperties } from 'react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { PickupPolicy } from '../simulation/config';
import type { SimStats } from '../simulation/stats';

export interface StatsHistoryPoint {
  time: number;
  queueTotal: number;
  agents: number;
  avgWait: number;
  p95Wait: number;
}

interface StatsPanelProps {
  stats: SimStats;
  history: StatsHistoryPoint[];
  policy?: PickupPolicy;
}

export function StatsPanel({ stats, history, policy }: StatsPanelProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const busyWindow = stats.perWindow.reduce<(typeof stats.perWindow)[number] | undefined>(
    (busiest, window) => window.queueLength > (busiest?.queueLength ?? 0) ? window : busiest,
    undefined,
  );
  const windowUtilization = stats.perWindow.length === 0 ? 0 :
    stats.perWindow.reduce((sum, window) => sum + window.utilization, 0) / stats.perWindow.length;

  return (
    <section className="sim-card sim-live" aria-labelledby="sim-live-title">
      <div className="sim-card__header">
        <h2 id="sim-live-title">3D 实时统计</h2>
        <span className="sim-clock">仿真时间 <strong>{formatTime(stats.elapsedTime)}</strong></span>
      </div>
      <dl className="sim-metrics">
        <Metric label="在场人数" value={stats.currentAgents} />
        <Metric label="成功取餐" value={stats.totalPickedUp} tone="green" />
        <Metric label="取餐前放弃" value={stats.totalLeft} tone="warm" />
        <Metric label="总体 P95 等待" value={stats.totalPickedUp ? formatSeconds(stats.waitTimeP95) : '—'} />
        <Metric label="完成堂食" value={stats.totalServed} />
      </dl>

      <details className="sim-details sim-live__details" onToggle={(event) => setDetailsOpen(event.currentTarget.open)}>
        <summary>人群明细与趋势</summary>
        <div className="sim-live__detail-layout">
          <div className="sim-live__detail-metrics">
            <table className="sim-live-table">
              <thead>
                <tr><th scope="col">原始到达意向</th><th scope="col">到达</th><th scope="col">取餐</th><th scope="col">放弃</th><th scope="col">P95</th></tr>
              </thead>
              <tbody>
                {([
                  ['原有线上意向', stats.cohorts.preorder],
                  ['原有现场意向', stats.cohorts.walkIn],
                ] as const).map(([label, cohort]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td>{cohort.arrived}</td><td>{cohort.pickedUp}</td><td>{cohort.abandoned}</td>
                    <td>{cohort.pickedUp ? formatSeconds(cohort.waitTimeP95) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <dl className="sim-metrics sim-metrics--small">
              <Metric label="仍待取餐" value={stats.pendingPickup} />
              <Metric label="满队拒绝" value={stats.totalQueueRejections} />
              <Metric label="无座离开" value={stats.totalSeatFailures} />
              <Metric label="每分钟取餐" value={stats.throughputPerMinute.toFixed(1)} />
              <Metric label="平均等待" value={stats.totalPickedUp ? formatSeconds(stats.avgWaitTime) : '—'} />
              <Metric label="座位利用" value={formatPercent(stats.seatUtilization)} />
              <Metric label="峰值座位" value={formatPercent(stats.seatPeakUtilization)} />
              <Metric label="窗口利用" value={formatPercent(windowUtilization)} />
              {policy === 'timed-slots' && <Metric label="超额转现场" value={stats.slotFallbacks} />}
            </dl>
            <p className="sim-muted">
              {busyWindow ? `当前最长队列为 ${busyWindow.name}（${busyWindow.queueLength} 人）。` : '当前没有排队。'}
              {stats.hotspots[0] && ` 拥堵热点位于${stats.hotspots[0].label}。`}
            </p>
          </div>

          {detailsOpen && history.length > 1 && (
            <div className="sim-live__charts">
              <h3 className="sim-live__chart-title">排队与在场人数</h3>
              <ResponsiveContainer width="100%" height={112}>
                <AreaChart data={history} margin={chartMargin}>
                  <XAxis dataKey="time" tick={chartTick} tickFormatter={(value) => `${value} 秒`} />
                  <YAxis tick={chartTick} width={32} allowDecimals={false} />
                  <Tooltip contentStyle={tooltipStyle} labelFormatter={(value) => `第 ${value} 秒`} />
                  <Area type="monotone" dataKey="queueTotal" name="排队人数" stroke="#f0b287" fill="#f0b287" fillOpacity={0.18} dot={false} isAnimationActive={false} />
                  <Area type="monotone" dataKey="agents" name="在场人数" stroke="#91b7da" fill="#91b7da" fillOpacity={0.12} dot={false} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
              <h3 className="sim-live__chart-title">等待时间</h3>
              <ResponsiveContainer width="100%" height={112}>
                <AreaChart data={history} margin={chartMargin}>
                  <XAxis dataKey="time" tick={chartTick} tickFormatter={(value) => `${value} 秒`} />
                  <YAxis tick={chartTick} width={32} />
                  <Tooltip contentStyle={tooltipStyle} labelFormatter={(value) => `第 ${value} 秒`} />
                  <Area type="monotone" dataKey="avgWait" name="平均等待（秒）" stroke="#b8e7c9" fill="#b8e7c9" fillOpacity={0.14} dot={false} isAnimationActive={false} />
                  <Area type="monotone" dataKey="p95Wait" name="P95 等待（秒）" stroke="#f0b287" fill="transparent" dot={false} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </details>
    </section>
  );
}

function Metric({ label, value, tone }: { label: string; value: number | string; tone?: 'green' | 'warm' }) {
  return (
    <div className="sim-metric" data-tone={tone}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function formatSeconds(value: number) {
  return `${value.toFixed(1)} 秒`;
}

function formatPercent(value: number) {
  return `${(value * 100).toFixed(0)}%`;
}

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

const chartMargin = { top: 6, right: 8, bottom: 0, left: 0 };
const chartTick = { fill: '#a9bcb5', fontSize: 10 };
const tooltipStyle: CSSProperties = {
  background: '#152321',
  border: '1px solid #2e4140',
  borderRadius: 6,
  color: '#eff6f1',
  fontSize: 12,
};
