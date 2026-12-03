import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import VisitApp from '../../src/visit/VisitApp';
import { readState, REWARDS, rewardStock, STORAGE_KEY, studentBalance, updateState } from '../../src/visit/state';
import type { Action, VisitState } from '../../src/visit/state';

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

function tickNotice(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

it('requires five visible seconds and explicit confirmation, and restarts the timer after cancel', () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    render(<VisitApp />);
    const name = screen.getByLabelText('团名');
    fireEvent.change(name, { target: { value: '访客须知测试团' } });
    click('提交预约');
    const notice = within(screen.getByRole('dialog', { name: '访客须知' }));
    expect(notice.getAllByRole('listitem')).toHaveLength(5);
    expect(notice.getByRole('img', { name: '华南理工大学广州国际校区地图' })).toBeVisible();
    expect(notice.getByRole('link', { name: /放大校园地图/ })).toHaveAttribute('target', '_blank');
    tickNotice(1000);
    expect(notice.getByRole('button', { name: '请阅读须知（4 秒）' })).toBeDisabled();
    click('返回修改');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(name).toHaveValue('访客须知测试团');

    click('提交预约');
    expect(screen.getByRole('button', { name: '请阅读须知（5 秒）' })).toBeDisabled();
    tickNotice(2000);
    hidden.mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    tickNotice(5000);
    expect(screen.getByRole('button', { name: '请阅读须知（3 秒）' })).toBeDisabled();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    tickNotice(3000);
    expect(readState().visits).toHaveLength(0);
    const confirm = screen.getByRole('button', { name: '已阅读，提交预约' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(readState().visits).toHaveLength(1);
  } finally {
    hidden.mockRestore();
    vi.useRealTimers();
  }
});

it('uses real 60-person results to publish, confirm, rate and settle a visit across reloads', async () => {
  const app = render(<VisitApp />);
  fireEvent.change(screen.getByLabelText('团名'), { target: { value: '60 人验收团' } });
  expect(screen.getByLabelText('人数')).toHaveValue(60);
  vi.useFakeTimers();
  try {
    click('提交预约');
    tickNotice(5000);
    click('已阅读，提交预约');
  } finally {
    vi.useRealTimers();
  }
  expect(screen.getByText('待安排')).toBeVisible();
  click('管理端');
  click('比较接待方案');
  const table = await screen.findByRole('table', { name: '明湖餐厅接待方案比较' }, { timeout: 7000 });
  const rows = within(table).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(3);
  const firstChoice = within(rows[0]).getByRole('radio');
  expect(firstChoice).toBeChecked();
  expect(firstChoice).toHaveAccessibleName('2 组 · 间隔 10 分钟 · 共队优先');
  expect(within(rows[0]).getByText('推荐')).toBeVisible();
  expect(screen.getAllByText('推荐')).toHaveLength(1);
  expect(screen.queryByText(/已选 ·/)).not.toBeInTheDocument();
  expect(within(table).getAllByRole('columnheader').slice(-3).map((cell) => cell.textContent))
    .toEqual(['访客 P95', '原有就餐者 P95', '原有就餐者放弃率']);
  const visitorMetric = within(table).getByRole('button', { name: '访客 P95' });
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  fireEvent.mouseEnter(visitorMetric);
  const visitorTooltip = screen.getByRole('tooltip');
  expect(visitorTooltip).toHaveTextContent('约 95% 排到窗口的访客，等待不超过此时长。');
  expect(visitorTooltip).toHaveStyle({ top: '', bottom: `${window.innerHeight - visitorMetric.getBoundingClientRect().top + 8}px` });
  fireEvent.mouseLeave(visitorMetric);
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  fireEvent.focus(within(table).getByRole('button', { name: '原有就餐者 P95' }));
  expect(screen.getByRole('tooltip')).toHaveTextContent('约 95% 排到窗口的原有就餐者，等待不超过此时长。');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  fireEvent.click(within(table).getByRole('button', { name: '原有就餐者放弃率' }));
  expect(screen.getByRole('tooltip')).toHaveTextContent('原有就餐者中，因拥堵或排队过久而放弃的比例。');
  fireEvent.pointerDown(firstChoice);
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  for (const row of rows) {
    expect(within(row).queryByText(/实际注入/)).not.toBeInTheDocument();
    expect(within(row).getAllByText(/\d\.\d{2} 秒/)).toHaveLength(2);
    expect(within(row).getByText(/\d\.\d{2}%/)).toBeVisible();
  }
  const disclosure = screen.getByRole('button', { name: '展开其他 9 个方案' });
  expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(disclosure);
  expect(within(table).getAllByRole('radio')).toHaveLength(12);
  expect(firstChoice).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '收起其他方案' }));
  expect(within(table).getAllByRole('radio')).toHaveLength(3);
  const splitChoice = within(table).getByRole('radio', { name: '2 组 · 间隔 15 分钟 · 共队优先' });
  const gap = Number(splitChoice.getAttribute('aria-label')?.match(/间隔 (\d+) 分钟/)?.[1]);
  const secondArrival = `12:${String(gap).padStart(2, '0')}`;
  fireEvent.click(splitChoice);
  expect(firstChoice).not.toBeChecked();
  expect(splitChoice).toBeChecked();
  fireEvent.change(screen.getAllByLabelText('集合地点')[0], { target: { value: '东门' } });
  click('发布讲解任务');
  expect(readState().tasks.map(({ count, arrive }) => [count, arrive])).toEqual([[30, '12:00'], [30, secondArrival]]);
  expect(readState().visits[0].plan).toEqual({ gapMinutes: gap, pickupPolicy: 'shared-priority' });

  click('访客端');
  expect(screen.getByText('讲解员招募中')).toBeVisible();
  expect(screen.queryByText('参观行程')).not.toBeInTheDocument();
  click('学生端');
  click('认领第 1 组');
  expect(screen.getByRole('group', { name: '累计服务时长' })).toHaveTextContent('0 分钟');
  expect(screen.getByRole('button', { name: '认领第 2 组' })).toBeDisabled();
  click('管理端');
  expect(screen.getByText('已认领 1/2')).toBeVisible();
  expect(screen.getByRole('button', { name: '确认参观安排' })).toBeDisabled();
  click('学生端');
  fireEvent.change(screen.getByLabelText('当前学生'), { target: { value: '学生 B' } });
  click('认领第 2 组');
  click('管理端');
  expect(screen.getByText('已认领 2/2')).toBeVisible();
  click('确认参观安排');
  click('访客端');
  expect(screen.getByText('参观行程')).toBeVisible();
  expect(screen.getByText('11:45 · 东门集合')).toBeVisible();
  expect(screen.getByText(`${secondArrival} · 到达明湖餐厅`)).toBeVisible();
  expect(screen.getByText('餐厅取餐方式 · 共队优先')).toBeVisible();
  expect(screen.queryByRole('button', { name: '提交评分' })).not.toBeInTheDocument();

  click('管理端');
  expect(within(screen.getByRole('region', { name: '正在进行场次' })).getByText('60 人验收团')).toBeVisible();
  click('结束场次');
  expect(within(screen.getByRole('region', { name: '已结束场次' })).getByText('60 人验收团')).toBeVisible();
  expect(within(screen.getByRole('region', { name: '正在进行场次' })).queryByText('60 人验收团')).not.toBeInTheDocument();
  click('访客端');
  const rating = within(screen.getByRole('form', { name: '第 1 组评分' }));
  fireEvent.change(rating.getByLabelText('星级'), { target: { value: '5' } });
  fireEvent.change(rating.getByLabelText('短评（选填）'), { target: { value: '时间安排合适' } });
  fireEvent.click(rating.getByRole('button', { name: '提交评分' }));
  expect(screen.queryByRole('form', { name: '第 1 组评分' })).not.toBeInTheDocument();
  click('管理端');
  expect(screen.getByText('访客评分 · 5 星 · 时间安排合适')).toBeVisible();
  expect(screen.getByText('访客尚未评分')).toBeVisible();
  const unsettled = readState();
  const attempt = { type: 'settle', taskId: unsettled.tasks[0].id, minutes: 60, stars: 0, at: '2026-11-30T05:00:00Z' } as const;
  expect(updateState(unsettled, attempt)).toBe(unsettled);
  expect(updateState(unsettled, { ...attempt, stars: 4, minutes: 0 })).toBe(unsettled);
  for (const number of [1, 2]) {
    const settlement = within(screen.getByRole('form', { name: `第 ${number} 组核销` }));
    const confirm = settlement.getByRole('button', { name: '确认核销' });
    fireEvent.change(settlement.getByLabelText('服务时长（分钟）'), { target: { value: '60' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(settlement.getByLabelText('核销评分'), { target: { value: number === 1 ? '4' : '3' } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
  }

  app.unmount();
  render(<VisitApp />);
  click('管理端');
  expect(screen.queryByRole('button', { name: '确认核销' })).not.toBeInTheDocument();
  const saved = readState();
  expect(updateState(saved, { ...attempt, stars: 5 })).toBe(saved);
  expect(saved.credits).toHaveLength(2);
  click('学生端');
  expect(screen.getByText('+50 分')).toBeVisible();
  expect(screen.getByText('第 1 组 · 60 分钟 · 30 人 · 核销评分 4 星')).toBeVisible();
  expect(screen.getByText('已核销 · 60 分钟')).toBeVisible();
  fireEvent.change(screen.getByLabelText('当前学生'), { target: { value: '学生 B' } });
  const points = within(screen.getByRole('region', { name: '积分流水' }));
  expect(points.getByText('+45 分')).toBeVisible();
  const lateRating = updateState(saved, { type: 'rate', taskId: saved.tasks[1].id, stars: 5, comment: '' });
  expect(lateRating.ratings).toHaveLength(2);
  expect(lateRating.credits[1]).toMatchObject({ points: 45, starsAtSettlement: 3 });
}, 10000);

it('shows ended visits awaiting settlement first and orders completed ones by visit date', () => {
  const state: VisitState = {
    ...readState(),
    visits: [
      { id: 'new', name: '较新的已核销场次', count: 30, date: '2026-12-03', status: 'ended' },
      { id: 'old', name: '较早的已核销场次', count: 30, date: '2026-12-02', status: 'ended' },
      { id: 'unsettled', name: '待核销场次', count: 30, date: '2026-12-01', status: 'ended' },
    ],
    tasks: [{
      id: 'unsettled-1', visitId: 'unsettled', number: 1, count: 30, place: '校门', meet: '11:45', arrive: '12:00', student: '学生 A',
    }],
  };
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  render(<VisitApp />);
  click('管理端');
  const ended = within(screen.getByRole('region', { name: '已结束场次' }));
  expect(ended.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent))
    .toEqual(['待核销场次', '较新的已核销场次', '较早的已核销场次']);
});

it('redeems badminton from two settled visits, records the debit and retains the voucher after reload', () => {
  const at = '2026-11-30T05:00:00Z';
  const base = readState();
  const state: VisitState = {
    ...base,
    visits: ['visit-1', 'visit-2'].map((id) => ({ id, name: id, count: 30, date: '2026-11-30', status: 'ended' })),
    tasks: ['visit-1', 'visit-2'].map((visitId) => ({
      id: `${visitId}-1`, visitId, number: 1, count: 30, place: '校门', meet: '11:45', arrive: '12:00', student: '学生 A',
    })),
    ratings: ['visit-1', 'visit-2'].map((visitId) => ({ taskId: `${visitId}-1`, stars: 5, comment: '' })),
  };
  const settle = (current: VisitState, taskId: string) => updateState(current, { type: 'settle', taskId, minutes: 60, stars: 5, at });
  const afterFirst = settle(state, state.tasks[0].id);
  const action = { type: 'redeem', id: 'badminton-voucher', student: '学生 A', rewardId: 'badminton', at } as const;
  expect(updateState(afterFirst, action)).toBe(afterFirst);
  const afterSecond = settle(afterFirst, state.tasks[1].id);
  expect(studentBalance(afterSecond, '学生 A')).toBe(108);
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(afterSecond));

  const app = render(<VisitApp />);
  click('学生端');
  const service = () => screen.getByRole('group', { name: '累计服务时长' });
  expect(service()).toHaveTextContent('2 小时');
  const headings = ['可认领任务', '我的任务', '积分兑换', '我的兑换', '积分流水'];
  expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent).slice(-5)).toEqual(headings);
  fireEvent.change(screen.getByLabelText('当前学生'), { target: { value: '学生 B' } });
  expect(service()).toHaveTextContent('0 分钟');
  fireEvent.change(screen.getByLabelText('当前学生'), { target: { value: '学生 A' } });
  click('兑换羽毛球场 1 小时');
  expect(screen.getByText(/兑换后剩余 8 分/)).toBeVisible();
  click('确认兑换');
  const ledger = within(screen.getByRole('region', { name: '积分流水' }));
  expect(ledger.getByText('−100 分')).toBeVisible();
  expect(ledger.getByText('兑换 · 羽毛球场 1 小时')).toBeVisible();
  expect(ledger.getAllByRole('heading', { level: 3 })).toHaveLength(2);
  expect(screen.getByText('羽毛球场 1 小时 · 已扣 100 分')).toBeVisible();
  expect(screen.getByRole('button', { name: '兑换羽毛球场 1 小时' })).toBeDisabled();
  const redeemed = readState();
  expect(studentBalance(redeemed, '学生 A')).toBe(8);
  expect(studentBalance(redeemed, '学生 B')).toBe(0);
  expect(rewardStock(redeemed, REWARDS[1])).toBe(9);
  const voucher = redeemed.redemptions[0].id;
  app.unmount();
  render(<VisitApp />);
  click('学生端');
  expect(screen.getByText(voucher)).toBeVisible();
});

it('loads existing credits and enforces a shared stock limit and a single charge per voucher', () => {
  const at = '2026-11-30T05:00:00Z';
  const credits = [{ taskId: 'old-a', student: '学生 A', points: 1800, at }, { taskId: 'old-b', student: '学生 B', points: 150, at }];
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ visits: [], tasks: [], ratings: [], credits }));
  let state = readState();
  expect(studentBalance(state, '学生 A')).toBe(1800);
  expect(state.redemptions).toEqual([]);
  const action: Action = { type: 'redeem', id: 'voucher-0', student: '学生 A', rewardId: 'table-tennis', at };
  state = updateState(state, action);
  expect(updateState(state, action)).toBe(state);
  for (let index = 1; index < 10; index++) {
    state = updateState(state, { ...action, id: `voucher-${index}` });
  }
  expect(rewardStock(state, REWARDS[0])).toBe(0);
  expect(studentBalance(state, '学生 A')).toBe(900);
  expect(updateState(state, { ...action, id: 'other-student', student: '学生 B' })).toBe(state);
});
