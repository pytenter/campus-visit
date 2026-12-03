import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { canRecommendPlan, groupingLabel, MAX_VISITORS, MIN_VISITORS, pickupPolicyLabel, rankPlans, VISIT_PLAN_COUNT, visitPlanLabel } from './plans';
import type { Plan, VisitGroup } from './plans';
import { comparePlansInBackground } from './plan-comparison';
import { canClaim, readState, REWARDS, rewardStock, STORAGE_KEY, studentBalance, STUDENTS, updateState } from './state';
import type { Action, Student, Task, Visit, VisitState, VisitStatus } from './state';
import { VisitorNotice } from './VisitorNotice';
import './visit.css';

const ROLES = ['访客端', '管理端', '学生端'] as const;
const STATUS: Record<VisitStatus, string> = {
  pending: '待安排', recruiting: '招募中', confirmed: '已确认', ended: '已结束',
};
const ROUTE = '校门集合 → 校园导览 → 明湖餐厅';
const Simulation = lazy(() => import('../App'));
type Dispatch = (action: Action) => boolean;

function GroupSummary({ group }: { group: VisitGroup }) {
  return <p className="group-summary"><strong>第 {group.number} 组</strong><span>{group.count} 人</span>
    <span>{group.meet} · {group.place}集合</span><span>{group.arrive} · 到达明湖餐厅</span></p>;
}

function VisitCard({ visit, children, visitor }: { visit: Visit; children?: ReactNode; visitor?: boolean }) {
  return <article className="visit-card">
    <header className="visit-card-header">
      <div><h3>{visit.name}</h3><p>{visit.date} 午间场 · {visit.count} 人</p></div>
      <span className={`visit-status ${visit.status}`}>
        {visitor && visit.status === 'recruiting' ? '讲解员招募中' : STATUS[visit.status]}
      </span>
    </header>
    {children}
  </article>;
}

function RatingForm({ task, dispatch }: { task: Task; dispatch: Dispatch }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    dispatch({ type: 'rate', taskId: task.id, stars: Number(fields.get('stars')), comment: String(fields.get('comment')) });
  }
  return <form className="inline-form" onSubmit={submit} aria-label={`第 ${task.number} 组评分`}>
    <label>星级<select name="stars" required defaultValue="">
      <option value="" disabled>选择星级</option>
      {[5, 4, 3, 2, 1].map((stars) => <option key={stars} value={stars}>{stars} 星</option>)}
    </select></label>
    <label>短评（选填）<input name="comment" maxLength={140} /></label>
    <button type="submit">提交评分</button>
  </form>;
}

function Visitor({ state, dispatch }: { state: VisitState; dispatch: Dispatch }) {
  const [draft, setDraft] = useState<Extract<Action, { type: 'book' }>>();
  function prepareBooking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft) return;
    const fields = new FormData(event.currentTarget);
    setDraft({ type: 'book', id: crypto.randomUUID(), name: String(fields.get('name')),
      count: Number(fields.get('count')), date: String(fields.get('date')) });
  }
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  return <>
    <section className="visit-card booking">
      <h2>提交参观预约</h2><p className="route">{ROUTE}</p>
      <form className="booking-form" onSubmit={prepareBooking}>
        <label>团名<input name="name" required pattern=".*\S.*" maxLength={60} placeholder="输入参观团名称" /></label>
        <label>人数<input name="count" type="number" min={MIN_VISITORS} max={MAX_VISITORS} step="1" required defaultValue={MAX_VISITORS} /></label>
        <label>意向场次<input name="date" aria-label="意向场次" type="date" required defaultValue={today} /><small>每日午间场</small></label>
        <button type="submit">提交预约</button>
      </form>
    </section>
    {draft && <VisitorNotice onCancel={() => setDraft(undefined)} onConfirm={() => {
      if (!dispatch(draft)) return false;
      setDraft(undefined);
      return true;
    }} />}
    <section className="visit-stack"><h2>我的预约</h2>
      {state.visits.length === 0 && <p className="empty">提交预约后，可在这里查看安排。</p>}
      {[...state.visits].reverse().map((visit) => <VisitCard key={visit.id} visit={visit} visitor>
        {(visit.status === 'confirmed' || visit.status === 'ended') && <div className="details">
          <h4>参观行程</h4><p className="route">{ROUTE}</p>
          {visit.plan && typeof visit.plan === 'object' && <p>餐厅取餐方式 · {pickupPolicyLabel(visit.plan.pickupPolicy)}</p>}
          {state.tasks.filter((task) => task.visitId === visit.id).map((task) => {
            const rating = state.ratings.find((item) => item.taskId === task.id);
            return <div className="group" key={task.id}>
              <GroupSummary group={task} /><p>讲解员 · {task.student}</p>
              {visit.status === 'ended' && (rating
                ? <p className="rating">已评分 · {rating.stars} 星 {rating.comment && `· ${rating.comment}`}</p>
                : <RatingForm task={task} dispatch={dispatch} />)}
            </div>;
          })}
        </div>}
      </VisitCard>)}
    </section>
  </>;
}

function percent(value: number | null) {
  return value === null ? '样本不足' : `${(value * 100).toFixed(2)}%`;
}

function waitTime(value: number | null) {
  return value === null ? '样本不足' : `${value.toFixed(2)} 秒`;
}

function MetricHeading({ label, explanation }: { label: string; explanation: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<DOMRect>();
  const open = anchor !== undefined;

  function show() {
    setAnchor(trigger.current?.getBoundingClientRect());
  }

  useEffect(() => {
    if (!open) return;
    const hide = () => setAnchor(undefined);
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !trigger.current?.contains(event.target)) hide();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') hide();
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [open]);

  const width = Math.min(220, window.innerWidth - 24);
  return <th scope="col">
    <button className="metric-help" ref={trigger} type="button" aria-describedby={id}
      onMouseEnter={show} onMouseLeave={() => {
        if (document.activeElement !== trigger.current) setAnchor(undefined);
      }} onFocus={show} onBlur={() => setAnchor(undefined)} onClick={show}>
      {label}
    </button>
    {createPortal(<span id={id} className="metric-tooltip" role="tooltip" hidden={!anchor} style={anchor && {
      width,
      left: Math.max(12, Math.min(anchor.left + (anchor.width - width) / 2, window.innerWidth - width - 12)),
      bottom: window.innerHeight - anchor.top + 8,
    }}>{explanation}</span>, document.body)}
  </th>;
}

function PlanEditor({ visit, dispatch }: { visit: Visit; dispatch: Dispatch }) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [showAllPlans, setShowAllPlans] = useState(false);
  const [selected, setSelected] = useState<Plan>();
  const [groups, setGroups] = useState<VisitGroup[]>([]);
  const [running, setRunning] = useState(false);
  const [completed, setCompleted] = useState(0);
  const [error, setError] = useState('');
  const comparison = useRef<AbortController>(null);

  useEffect(() => () => comparison.current?.abort(), []);

  function choosePlan(plan?: Plan) {
    setSelected(plan);
    setGroups(plan?.groups ?? []);
  }

  async function compare() {
    if (comparison.current) return;
    const request = new AbortController();
    comparison.current = request;
    setRunning(true);
    setCompleted(0);
    setError('');
    try {
      const results = await comparePlansInBackground(visit.count, setCompleted, request.signal);
      if (request.signal.aborted) return;
      const ranked = rankPlans(results);
      setPlans(ranked);
      setShowAllPlans(false);
      choosePlan(canRecommendPlan(ranked[0]) ? ranked[0] : undefined);
    } catch {
      if (!request.signal.aborted) setError('仿真运行失败，请重试。');
    } finally {
      comparison.current = null;
      if (!request.signal.aborted) setRunning(false);
    }
  }
  const recommendation = canRecommendPlan(plans[0]) ? plans[0] : undefined;
  const noPlanMeetsGuardrails = plans.every((plan) => plan.guardrails !== 'met')
    && plans.some((plan) => plan.guardrails === 'exceeded');
  const visiblePlans = showAllPlans ? plans : plans.slice(0, 3);
  function changeGroup(number: number, changes: Partial<VisitGroup>) {
    setGroups((current) => current.map((group) => group.number === number ? { ...group, ...changes } : group));
  }
  return <div className="details">
    <button type="button" disabled={running} onClick={() => void compare()}>{running ? '正在比较接待方案…' : '比较接待方案'}</button>
    {running && <p role="status">已计算 {completed}/{VISIT_PLAN_COUNT} 个组合</p>}
    {error && <p role="alert">{error}</p>}
    {plans.length > 0 && <>
      {!recommendation && <p>{noPlanMeetsGuardrails
        ? '没有方案同时满足原有就餐者的保障线，请手动对照并选择。'
        : '仿真样本不足，请手动选择方案。'}</p>}
      <div className="table-scroll"><table>
        <caption className="sr-only">明湖餐厅接待方案比较</caption>
        <thead><tr><th scope="col">分组与间隔</th><th scope="col">取餐方式</th><th scope="col">游客到达</th>
          <MetricHeading label="访客 P95" explanation="约 95% 排到窗口的访客，等待不超过此时长。" />
          <MetricHeading label="原有就餐者 P95" explanation="约 95% 排到窗口的原有就餐者，等待不超过此时长。" />
          <MetricHeading label="原有就餐者放弃率" explanation="原有就餐者中，因拥堵或排队过久而放弃的比例。" />
        </tr></thead>
        <tbody id={`plan-results-${visit.id}`}>{visiblePlans.map((plan) => <tr key={plan.id} className={selected?.id === plan.id ? 'selected' : ''}>
          <th scope="row"><label className="plan-option"><input type="radio" name={`plan-${visit.id}`}
            aria-label={visitPlanLabel(plan.choice)} disabled={running} checked={selected?.id === plan.id}
            onChange={() => choosePlan(plan)} />{groupingLabel(plan.choice.gapMinutes)}
            {plan.id === recommendation?.id && <small className="recommendation">推荐</small>}</label></th>
          <td>{pickupPolicyLabel(plan.choice.pickupPolicy)}</td>
          <td>{plan.groups.map((group) => `${group.arrive} · ${group.count} 人`).join(' / ')}</td>
          <td>{waitTime(plan.visitorP95)}</td><td>{waitTime(plan.p95)}</td><td>{percent(plan.abandonRate)}</td>
        </tr>)}</tbody>
      </table></div>
      {plans.length > 3 && <button className="plan-disclosure secondary-button" type="button" aria-expanded={showAllPlans}
        aria-controls={`plan-results-${visit.id}`} onClick={() => setShowAllPlans((show) => !show)}>
        {showAllPlans ? '收起其他方案' : `展开其他 ${plans.length - 3} 个方案`}
      </button>}
    </>}
    {selected && <form className="visit-stack plan-setup" onSubmit={(event) => {
      event.preventDefault();
      dispatch({ type: 'publish', visitId: visit.id, plan: selected.choice, groups });
    }}>
      <h4>分组与集合安排</h4>
      {groups.map((group) => <fieldset className="inline-form group-edit" key={group.number}>
        <legend>第 {group.number} 组 · {group.count} 人 · {group.arrive} 到达明湖餐厅</legend>
        <label>集合地点<input required value={group.place} maxLength={60} onChange={(event) => changeGroup(group.number, { place: event.target.value })} /></label>
        <label>集合时间<input type="time" required value={group.meet} onChange={(event) => changeGroup(group.number, { meet: event.target.value })} /></label>
        {group.meet >= group.arrive && <p className="form-hint">集合时间须早于到达餐厅时间。</p>}
      </fieldset>)}
      <button type="submit" disabled={running || groups.some((group) => !group.place.trim() || !group.meet || group.meet >= group.arrive)}>发布讲解任务</button>
    </form>}
  </div>;
}

function TaskSettlement({ task, state, dispatch }: { task: Task; state: VisitState; dispatch: Dispatch }) {
  const [minutes, setMinutes] = useState('');
  const [stars, setStars] = useState('');
  const rating = state.ratings.find((item) => item.taskId === task.id);
  const credit = state.credits.find((item) => item.taskId === task.id);
  return <>
    <p className="rating">{rating ? `访客评分 · ${rating.stars} 星${rating.comment ? ` · ${rating.comment}` : ''}` : '访客尚未评分'}</p>
    {task.minutes !== undefined ? <p>已核销 · {task.minutes} 分钟{credit?.starsAtSettlement != null && ` · 核销评分 ${credit.starsAtSettlement} 星`}{credit && ` · 到账 ${credit.points} 分`}</p> : <form className="inline-form" onSubmit={(event) => {
      event.preventDefault();
      dispatch({ type: 'settle', taskId: task.id, minutes: Number(minutes), stars: Number(stars), at: new Date().toISOString() });
    }} aria-label={`第 ${task.number} 组核销`}>
      <label>服务时长（分钟）<input name="minutes" type="number" min="1" step="1" required value={minutes} onChange={(event) => setMinutes(event.target.value)} /></label>
      <label>核销评分<select name="stars" required value={stars} onChange={(event) => setStars(event.target.value)}>
        <option value="" disabled>选择星级</option>
        {[1, 2, 3, 4, 5].map((score) => <option key={score} value={score}>{score} 星</option>)}
      </select></label>
      <button type="submit" disabled={!Number.isSafeInteger(Number(minutes)) || Number(minutes) < 1 || !stars}>确认核销</button>
    </form>}
  </>;
}

function AdminVisit({ visit, state, dispatch }: { visit: Visit; state: VisitState; dispatch: Dispatch }) {
  const tasks = state.tasks.filter((task) => task.visitId === visit.id);
  const claimed = tasks.filter((task) => task.student).length;
  return <VisitCard visit={visit}>
    {visit.status === 'pending' ? <PlanEditor visit={visit} dispatch={dispatch} /> : <div className="details">
      <div className="section-heading"><h4>{visit.plan && visitPlanLabel(visit.plan)}</h4><strong>已认领 {claimed}/{tasks.length}</strong></div>
      {tasks.map((task) => <div className="group" key={task.id}>
        <GroupSummary group={task} /><p>{task.student ? `讲解员 · ${task.student}` : '待认领'}</p>
        {visit.status === 'ended' && <TaskSettlement task={task} state={state} dispatch={dispatch} />}
      </div>)}
      {visit.status === 'recruiting' && <button type="button" disabled={claimed !== tasks.length}
        onClick={() => dispatch({ type: 'confirm', visitId: visit.id })}>确认参观安排</button>}
      {visit.status === 'confirmed' && <button type="button" onClick={() => dispatch({ type: 'end', visitId: visit.id })}>结束场次</button>}
    </div>}
  </VisitCard>;
}

function StudentPage({ state, student, dispatch }: {
  state: VisitState; student: Student; dispatch: Dispatch;
}) {
  const [selection, setSelection] = useState<{ id: string; reward: typeof REWARDS[number] }>();
  const available = state.tasks.filter((task) => !task.student);
  const mine = state.tasks.filter((task) => task.student === student);
  const session = (task: Task) => state.visits.find((visit) => visit.id === task.visitId);
  const serviceMinutes = mine.reduce((total, task) => total + (task.minutes ?? 0), 0);
  const hours = Math.floor(serviceMinutes / 60);
  const minutes = serviceMinutes % 60;
  const balance = studentBalance(state, student);
  const credits = state.credits.filter((credit) => credit.student === student);
  const redemptions = state.redemptions.filter((item) => item.student === student);
  const ledger = [
    ...credits.map((credit) => {
      const task = state.tasks.find((item) => item.id === credit.taskId);
      const visit = state.visits.find((item) => item.id === task?.visitId);
      const title = visit ? `导览服务 · ${visit.name}` : '导览服务';
      const rating = credit.starsAtSettlement === undefined ? '历史结算'
        : credit.starsAtSettlement === null ? '核销时未评分' : `核销评分 ${credit.starsAtSettlement} 星`;
      const detail = task?.minutes !== undefined ? `第 ${task.number} 组 · ${task.minutes} 分钟 · ${task.count} 人 · ${rating}` : rating;
      return { id: `credit-${credit.taskId}`, title, detail, at: credit.at, points: credit.points };
    }),
    ...redemptions.map((item) => ({ id: `redeem-${item.id}`, title: `兑换 · ${item.rewardName}`, detail: null, at: item.at, points: -item.cost })),
  ].sort((first, second) => second.at.localeCompare(first.at));

  const formatDate = (date: Date) => date.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
  const today = formatDate(new Date());
  const yesterday = formatDate(new Date(Date.now() - 86_400_000));

  function renderLedger(entries: typeof ledger) {
    const days = new Map<string, typeof ledger>();
    for (const entry of entries) {
      const date = formatDate(new Date(entry.at));
      const day = days.get(date);
      if (day) day.push(entry);
      else days.set(date, [entry]);
    }
    return Array.from(days, ([date, day]) => <div className="ledger-day" key={date}>
      <h3>{date === today ? '今天' : date === yesterday ? '昨天' : date}</h3>
      <ul>{day.map((entry) => <li className="ledger-entry" key={entry.id}>
        <div><strong>{entry.title}</strong>{entry.detail && <small>{entry.detail}</small>}</div>
        <div className="ledger-amount">
          <strong className={entry.points < 0 ? 'credit-cost' : 'credit-earning'}>
            {entry.points < 0 ? `−${Math.abs(entry.points)}` : `+${entry.points}`} 分
          </strong>
          <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</time>
        </div>
      </li>)}</ul>
    </div>);
  }

  function redeem() {
    if (selection && dispatch({ type: 'redeem', student, id: selection.id, rewardId: selection.reward.id, at: new Date().toISOString() })) {
      setSelection(undefined);
    }
  }

  return <>
    <div className="student-metrics">
      <div className="visit-card student-metric" role="group" aria-labelledby="points-heading">
        <h2 id="points-heading"><span className="metric-icon metric-coin" aria-hidden="true" />积分余额</h2>
        <p className="metric-value" aria-live="polite"><span><strong>{balance}</strong> 分</span></p>
      </div>
      <div className="visit-card student-metric" role="group" aria-labelledby="service-heading">
        <h2 id="service-heading"><span className="metric-icon metric-clock" aria-hidden="true" />累计服务时长</h2>
        <p className="metric-value" aria-live="polite">
          {hours > 0 && <span><strong>{hours}</strong> 小时</span>}
          {(minutes > 0 || hours === 0) && <> <span><strong>{minutes}</strong> 分钟</span></>}
        </p>
      </div>
    </div>
    <section className="visit-stack student-section"><h2>可认领任务</h2>
      {available.length === 0 && <p className="empty student-empty">当前没有待认领任务。</p>}
      {available.map((task) => <article className="visit-card" key={task.id}>
        <h3>{session(task)?.name} · {session(task)?.date}</h3><GroupSummary group={task} />
        <button type="button" disabled={!canClaim(state, task, student)} onClick={() => dispatch({ type: 'claim', taskId: task.id, student })}>认领第 {task.number} 组</button>
        {!canClaim(state, task, student) && <small className="form-hint">每名学生在同一场次可认领一组。</small>}
      </article>)}
    </section>
    <section className="visit-stack student-section"><h2>我的任务</h2>
      {mine.length === 0 && <p className="empty student-empty">你还没有认领讲解任务。</p>}
      {mine.map((task) => <article className="visit-card" key={task.id}><h3>{session(task)?.name} · {session(task)?.date}</h3>
        <GroupSummary group={task} /><p>{task.minutes === undefined ? '已认领' : `已核销 · ${task.minutes} 分钟`}</p>
      </article>)}
    </section>
    <section className="visit-stack student-section" aria-labelledby="rewards-heading">
        <h2 id="rewards-heading">积分兑换</h2>
        {selection && <div className="visit-card reward-confirmation visit-stack" role="group" aria-label="确认兑换信息">
          <p>花费 <strong>{selection.reward.cost} 分</strong>兑换「{selection.reward.name}」，兑换后剩余 {balance - selection.reward.cost} 分。</p>
          <div className="inline-form">
            <button type="button" onClick={redeem}>确认兑换</button>
            <button className="secondary-button" type="button" onClick={() => setSelection(undefined)}>取消</button>
          </div>
        </div>}
        <div className="reward-grid">
          {REWARDS.map((reward) => {
            const stock = rewardStock(state, reward);
            return <article className="visit-card reward" key={reward.id}>
              <h3>{reward.name}</h3>
              <div className="reward-price"><strong>{reward.cost}<small> 分</small></strong><span>剩余 {stock} 份</span></div>
              <progress aria-label={`${reward.name}兑换进度`} value={Math.min(balance, reward.cost)} max={reward.cost} />
              <button type="button" aria-label={`兑换${reward.name}`} disabled={stock === 0 || balance < reward.cost}
                onClick={() => setSelection({ id: crypto.randomUUID(), reward })}>
                {stock === 0 ? '已兑完' : balance < reward.cost ? `还差 ${reward.cost - balance} 分` : '兑换'}
              </button>
            </article>;
          })}
        </div>
    </section>
    <section className="visit-stack student-section" aria-labelledby="redemptions-heading">
      <h2 id="redemptions-heading">我的兑换</h2>
      {redemptions.length === 0 ? <p className="empty student-empty">暂无兑换记录。</p> : <div className="visit-card records-card">
        {[...redemptions].reverse().map((item) => <div className="credit redemption" key={item.id}>
          <strong>{item.rewardName} · 已扣 {item.cost} 分</strong>
          <span>演示凭证 <code>{item.id}</code></span>
        </div>)}
      </div>}
    </section>
    <section className="visit-stack student-section" aria-labelledby="ledger-heading">
      <h2 id="ledger-heading">积分流水</h2>
      {ledger.length === 0 ? <p className="empty student-empty">暂无积分流水。</p> : <div className="visit-card records-card">
        {renderLedger(ledger.slice(0, 5))}
        {ledger.length > 5 && <details className="older-credits">
          <summary>查看更早的 {ledger.length - 5} 条记录</summary>
          {renderLedger(ledger.slice(5))}
        </details>}
      </div>}
    </section>
  </>;
}

function VisitWorkspace() {
  const [role, setRole] = useState<typeof ROLES[number]>('访客端');
  const [student, setStudent] = useState<Student>('学生 A');
  const [state, setState] = useState(readState);
  const current = useRef(state);
  const [message, setMessage] = useState('');
  const dispatch: Dispatch = (action) => {
    const next = updateState(current.current, action);
    if (next === current.current) {
      setMessage('操作未完成，请检查输入或当前场次状态。');
      return false;
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      setMessage('浏览器未能保存本次操作，请检查本地存储设置后重试。');
      return false;
    }
    current.current = next;
    setState(next);
    setMessage('');
    return true;
  };
  const pending = state.visits.filter((visit) => visit.status === 'pending');
  const active = state.visits.filter((visit) => visit.status === 'recruiting' || visit.status === 'confirmed');
  const awaitingSettlement = new Set(state.tasks
    .filter((task) => task.student && task.minutes === undefined)
    .map((task) => task.visitId));
  const ended = state.visits.filter((visit) => visit.status === 'ended').reverse().sort((a, b) =>
    Number(awaitingSettlement.has(b.id)) - Number(awaitingSettlement.has(a.id)) || b.date.localeCompare(a.date),
  );

  return <div className="visit-app">
    <header className="site-header"><div className="site-bar"><span className="brand-mark" aria-hidden="true">校</span>
      <span className="site-name">校园访客预约与志愿导览</span>
      <nav aria-label="角色切换">{ROLES.map((item) => <button key={item} type="button" aria-pressed={role === item}
        onClick={() => { setRole(item); setMessage(''); }}>{item}</button>)}</nav>
    </div></header>
    <main className="visit-main">
      <div className="page-heading"><h1>{{ 访客端: '校园参观预约', 管理端: '接待安排', 学生端: '志愿导览任务' }[role]}</h1>
        {role === '管理端' && <a className="simulation-link" href="?view=simulation">明湖餐厅 3D 仿真 ↗</a>}
        {role === '学生端' && <label className="student-selector">当前学生
          <select value={student} onChange={(event) => setStudent(event.target.value as Student)}>
            {STUDENTS.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>}
      </div>
      {message && <p className="form-alert" role="alert">{message}</p>}
      {role === '访客端' && <Visitor state={state} dispatch={dispatch} />}
      {role === '管理端' && <>
        <section className="visit-stack"><h2>待处理预约 <small>{pending.length}</small></h2>
          {pending.length === 0 && <p className="empty">当前没有待处理预约。</p>}
          {[...pending].reverse().map((visit) => <AdminVisit key={visit.id} visit={visit} state={state} dispatch={dispatch} />)}
        </section>
        <section className="visit-stack" aria-labelledby="active-visits-heading"><h2 id="active-visits-heading">正在进行场次</h2>
          {active.length === 0 && <p className="empty">暂无正在进行的场次。</p>}
          {[...active].reverse().map((visit) => <AdminVisit key={visit.id} visit={visit} state={state} dispatch={dispatch} />)}
        </section>
        <section className="visit-stack" aria-labelledby="ended-visits-heading"><h2 id="ended-visits-heading">已结束场次</h2>
          {ended.length === 0 && <p className="empty">暂无已结束的场次。</p>}
          {ended.map((visit) => <AdminVisit key={visit.id} visit={visit} state={state} dispatch={dispatch} />)}
        </section>
      </>}
      {role === '学生端' && <StudentPage key={student} state={state} student={student} dispatch={dispatch} />}
    </main>
  </div>;
}

export default function VisitApp() {
  if (new URLSearchParams(window.location.search).get('view') === 'simulation') {
    return <>
      <a className="simulation-return" href="?">返回校园预约</a>
      <Suspense fallback={<p>正在载入明湖餐厅 3D 仿真…</p>}><Simulation /></Suspense>
    </>;
  }
  return <VisitWorkspace />;
}
