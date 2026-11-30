import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import VisitApp from '../../src/visit/VisitApp';
import { readState, updateState } from '../../src/visit/state';

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('uses real 60-person results to publish, confirm, rate and settle a visit across reloads', async () => {
  const app = render(<VisitApp />);
  fireEvent.change(screen.getByLabelText('团名'), { target: { value: '60 人验收团' } });
  expect(screen.getByLabelText('人数')).toHaveValue(60);
  click('提交预约');
  expect(screen.getByText('待安排')).toBeVisible();
  click('管理端');
  click('比较接待方案');
  const table = await screen.findByRole('table', { name: '明湖餐厅接待方案比较' }, { timeout: 6000 });
  const rows = within(table).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(within(row).getByText('实际注入 60 人')).toBeVisible();
    expect(within(row).getByText(/\d\.\d 秒/)).toBeVisible();
    expect(within(row).getAllByText(/\d\.\d{2}%/)).toHaveLength(2);
  }
  fireEvent.click(screen.getByRole('radio', { name: '两批错峰' }));
  fireEvent.change(screen.getAllByLabelText('集合地点')[0], { target: { value: '东门' } });
  click('发布讲解任务');
  expect(readState().tasks.map(({ count, arrive }) => [count, arrive])).toEqual([[30, '12:00'], [30, '12:15']]);

  click('访客端');
  expect(screen.getByText('讲解员招募中')).toBeVisible();
  expect(screen.queryByText('参观行程')).not.toBeInTheDocument();
  click('学生端');
  click('认领第 1 组');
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
  expect(screen.getByText('12:15 · 到达明湖餐厅')).toBeVisible();
  expect(screen.queryByRole('button', { name: '提交评分' })).not.toBeInTheDocument();

  click('管理端');
  click('结束场次');
  click('访客端');
  const rating = within(screen.getByRole('form', { name: '第 1 组评分' }));
  fireEvent.change(rating.getByLabelText('星级'), { target: { value: '5' } });
  fireEvent.change(rating.getByLabelText('短评（选填）'), { target: { value: '时间安排合适' } });
  fireEvent.click(rating.getByRole('button', { name: '提交评分' }));
  expect(screen.queryByRole('form', { name: '第 1 组评分' })).not.toBeInTheDocument();
  click('管理端');
  expect(screen.getByText('访客评分 · 5 星 · 时间安排合适')).toBeVisible();
  expect(screen.getByText('访客尚未评分')).toBeVisible();
  for (const number of [1, 2]) {
    const settlement = within(screen.getByRole('form', { name: `第 ${number} 组核销` }));
    fireEvent.change(settlement.getByLabelText('服务时长（分钟）'), { target: { value: '60' } });
    fireEvent.click(settlement.getByRole('button', { name: '确认核销' }));
  }

  app.unmount();
  render(<VisitApp />);
  click('管理端');
  expect(screen.queryByRole('button', { name: '确认核销' })).not.toBeInTheDocument();
  const saved = readState();
  expect(updateState(saved, { type: 'settle', taskId: saved.tasks[0].id, minutes: 60, at: '2026-11-30T05:00:00Z' })).toBe(saved);
  expect(saved.credits).toHaveLength(2);
  click('学生端');
  expect(screen.getByText('+2 分')).toBeVisible();
  expect(screen.getByText('已核销 · 60 分钟')).toBeVisible();
  fireEvent.change(screen.getByLabelText('当前学生'), { target: { value: '学生 B' } });
  expect(screen.getByText('+2 分')).toBeVisible();
}, 10000);
