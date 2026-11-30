import { lazy, Suspense, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { comparePlans, PLAN_LABELS, recommendedPlan } from './plans';
import type { Plan, VisitGroup } from './plans';
import { canClaim, readState, STORAGE_KEY, STUDENTS, updateState } from './state';
import type { Action, Student, Task, Visit, VisitState, VisitStatus } from './state';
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
  function book(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    dispatch({ type: 'book', id: crypto.randomUUID(), name: String(fields.get('name')),
      count: Number(fields.get('count')), date: String(fields.get('date')) });
  }
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  return <>
    <section className="visit-card booking">
      <h2>提交参观预约</h2><p className="route">{ROUTE}</p>
      <form className="booking-form" onSubmit={book}>
        <label>团名<input name="name" required maxLength={60} placeholder="输入参观团名称" /></label>
        <label>人数<input name="count" type="number" min="2" max="60" step="1" required defaultValue="60" /></label>
        <label>意向场次<input name="date" aria-label="意向场次" type="date" required defaultValue={today} /><small>每日午间场</small></label>
        <button type="submit">提交预约</button>
      </form>
    </section>
    <section className="visit-stack"><h2>我的预约</h2>
      {state.visits.length === 0 && <p className="empty">提交预约后，可在这里查看安排。</p>}
      {[...state.visits].reverse().map((visit) => <VisitCard key={visit.id} visit={visit} visitor>
        {(visit.status === 'confirmed' || visit.status === 'ended') && <div className="details">
          <h4>参观行程</h4><p className="route">{ROUTE}</p>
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

function PlanEditor({ visit, dispatch }: { visit: Visit; dispatch: Dispatch }) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [selected, setSelected] = useState<Plan>();
  const [groups, setGroups] = useState<VisitGroup[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');

  async function compare() {
    setRunning(true);
    setError('');
    try {
      setPlans(await comparePlans(visit.count));
      setSelected(undefined);
      setGroups([]);
    } catch {
      setError('仿真运行失败，请重试。');
    } finally {
      setRunning(false);
    }
  }
  const recommendation = recommendedPlan(plans);
  function changeGroup(number: number, changes: Partial<VisitGroup>) {
    setGroups((current) => current.map((group) => group.number === number ? { ...group, ...changes } : group));
  }
  return <div className="details">
    <button type="button" disabled={running} onClick={() => void compare()}>{running ? '正在计算两套方案…' : '比较接待方案'}</button>
    {error && <p role="alert">{error}</p>}
    {plans.length > 0 && <>
      <p className="table-note">仿真估算 · 明湖餐厅午高峰 · {recommendation ? `${PLAN_LABELS[recommendation]}推荐` : '由管理员选择'}</p>
      <div className="table-scroll"><table>
        <caption className="sr-only">明湖餐厅接待方案比较</caption>
        <thead><tr><th scope="col">方案</th><th scope="col">游客到达</th><th scope="col">原有就餐者 P95 排队</th><th scope="col">原有就餐者放弃率</th><th scope="col">峰值座位利用率</th><th scope="col">讲解员</th></tr></thead>
        <tbody>{plans.map((plan) => <tr key={plan.id} className={selected?.id === plan.id ? 'selected' : ''}>
          <th scope="row"><label className="plan-option"><input type="radio" name={`plan-${visit.id}`} disabled={running}
            checked={selected?.id === plan.id} onChange={() => { setSelected(plan); setGroups(plan.groups); }} />
            {PLAN_LABELS[plan.id]}</label>{plan.id === recommendation && <small className="recommendation">推荐</small>}</th>
          <td>{plan.groups.map((group) => `${group.arrive} · ${group.count} 人`).join(' / ')}<small>实际注入 {plan.visitors} 人</small></td>
          <td>{plan.p95 === null ? '样本不足' : `${plan.p95.toFixed(1)} 秒`}</td>
          <td>{percent(plan.abandonRate)}</td><td>{percent(plan.peakSeats)}</td><td>{plan.groups.length} 名</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    {selected && <form className="visit-stack" onSubmit={(event) => {
      event.preventDefault();
      dispatch({ type: 'publish', visitId: visit.id, plan: selected.id, groups });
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
  const rating = state.ratings.find((item) => item.taskId === task.id);
  return <>
    <p className="rating">{rating ? `访客评分 · ${rating.stars} 星${rating.comment ? ` · ${rating.comment}` : ''}` : '访客尚未评分'}</p>
    {task.minutes !== undefined ? <p>已核销 · {task.minutes} 分钟</p> : <form className="inline-form" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      dispatch({ type: 'settle', taskId: task.id, minutes: Number(fields.get('minutes')), at: new Date().toISOString() });
    }} aria-label={`第 ${task.number} 组核销`}>
      <label>服务时长（分钟）<input name="minutes" type="number" min="1" step="1" required /></label>
      <button type="submit">确认核销</button>
    </form>}
  </>;
}

function AdminVisit({ visit, state, dispatch }: { visit: Visit; state: VisitState; dispatch: Dispatch }) {
  const tasks = state.tasks.filter((task) => task.visitId === visit.id);
  const claimed = tasks.filter((task) => task.student).length;
  return <VisitCard visit={visit}>
    {visit.status === 'pending' ? <PlanEditor visit={visit} dispatch={dispatch} /> : <div className="details">
      <div className="section-heading"><h4>{visit.plan && PLAN_LABELS[visit.plan]}</h4><strong>已认领 {claimed}/{tasks.length}</strong></div>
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

function StudentPage({ state, student, setStudent, dispatch }: {
  state: VisitState; student: Student; setStudent: (student: Student) => void; dispatch: Dispatch;
}) {
  const available = state.tasks.filter((task) => !task.student);
  const mine = state.tasks.filter((task) => task.student === student);
  const credits = state.credits.filter((credit) => credit.student === student);
  const session = (task: Task) => state.visits.find((visit) => visit.id === task.visitId);
  return <>
    <section className="visit-card identity"><label>当前学生<select value={student} onChange={(event) => setStudent(event.target.value as Student)}>
      {STUDENTS.map((item) => <option key={item}>{item}</option>)}
    </select></label></section>
    <section className="visit-stack"><h2>可认领任务</h2>
      {available.length === 0 && <p className="empty">当前没有待认领任务。</p>}
      {available.map((task) => <article className="visit-card" key={task.id}>
        <h3>{session(task)?.name} · {session(task)?.date}</h3><GroupSummary group={task} />
        <button type="button" disabled={!canClaim(state, task, student)} onClick={() => dispatch({ type: 'claim', taskId: task.id, student })}>认领第 {task.number} 组</button>
        {!canClaim(state, task, student) && <small className="form-hint">每名学生在同一场次可认领一组。</small>}
      </article>)}
    </section>
    <section className="visit-stack"><h2>我的任务</h2>
      {mine.length === 0 && <p className="empty">你还没有认领讲解任务。</p>}
      {mine.map((task) => <article className="visit-card" key={task.id}><h3>{session(task)?.name} · {session(task)?.date}</h3>
        <GroupSummary group={task} /><p>{task.minutes === undefined ? '已认领' : `已核销 · ${task.minutes} 分钟`}</p>
      </article>)}
    </section>
    <section className="visit-card points"><h2>积分余额</h2>
      <p className="balance"><strong>{credits.reduce((total, credit) => total + credit.points, 0)}</strong> 分</p>
      <h3>到账记录</h3>
      {credits.length === 0 && <p>暂无到账记录，每满 30 分钟得 1 分。</p>}
      {credits.map((credit) => {
        const task = mine.find((item) => item.id === credit.taskId);
        return <div className="credit" key={credit.taskId}>
          {task && <span>{session(task)?.name} · 第 {task.number} 组 · {task.minutes} 分钟</span>}
          <time dateTime={credit.at}>{new Date(credit.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</time>
          <strong>+{credit.points} 分</strong>
        </div>;
      })}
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
  const scheduled = state.visits.filter((visit) => visit.status !== 'pending');

  return <div className="visit-app">
    <header className="site-header"><div className="site-bar"><span className="brand-mark" aria-hidden="true">校</span>
      <span className="site-name">校园访客预约与志愿导览</span>
      <nav aria-label="角色切换">{ROLES.map((item) => <button key={item} type="button" aria-pressed={role === item}
        onClick={() => { setRole(item); setMessage(''); }}>{item}</button>)}</nav>
    </div></header>
    <main className="visit-main">
      <div className="page-heading"><h1>{{ 访客端: '校园参观预约', 管理端: '接待安排', 学生端: '志愿导览任务' }[role]}</h1>
        {role === '管理端' && <a className="simulation-link" href="?view=simulation">明湖餐厅 3D 仿真 ↗</a>}
      </div>
      {message && <p className="form-alert" role="alert">{message}</p>}
      {role === '访客端' && <Visitor state={state} dispatch={dispatch} />}
      {role === '管理端' && <>
        <section className="visit-stack"><h2>待处理预约 <small>{pending.length}</small></h2>
          {pending.length === 0 && <p className="empty">当前没有待处理预约。</p>}
          {[...pending].reverse().map((visit) => <AdminVisit key={visit.id} visit={visit} state={state} dispatch={dispatch} />)}
        </section>
        <section className="visit-stack"><h2>已发布场次</h2>
          {scheduled.length === 0 && <p className="empty">发布讲解任务后，场次会显示在这里。</p>}
          {[...scheduled].reverse().map((visit) => <AdminVisit key={visit.id} visit={visit} state={state} dispatch={dispatch} />)}
        </section>
      </>}
      {role === '学生端' && <StudentPage state={state} student={student} setStudent={setStudent} dispatch={dispatch} />}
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
