import { isSupportedPlan, isValidVisitCount, visitGroups } from './plans';
import type { PlanChoice, SavedVisitPlan, VisitGroup } from './plans';

export const STUDENTS = ['学生 A', '学生 B'] as const;
export const REWARDS = [
  { id: 'table-tennis', name: '乒乓球台 1 小时', cost: 90, stock: 10 },
  { id: 'badminton', name: '羽毛球场 1 小时', cost: 100, stock: 10 },
  { id: 'museum', name: '博物馆单人票', cost: 120, stock: 10 },
  { id: 'park', name: '公园单人票', cost: 135, stock: 10 },
] as const;
export type Student = typeof STUDENTS[number];
type Reward = typeof REWARDS[number];
export type VisitStatus = 'pending' | 'recruiting' | 'confirmed' | 'ended';

export interface Visit {
  id: string;
  name: string;
  count: number;
  date: string;
  status: VisitStatus;
  plan?: SavedVisitPlan;
}

export interface Task extends VisitGroup {
  id: string;
  visitId: string;
  student?: Student;
  minutes?: number;
}

interface Rating {
  taskId: string;
  stars: number;
  comment: string;
}

interface Credit {
  taskId: string;
  student: Student;
  points: number;
  at: string;
  starsAtSettlement?: number | null;
}

interface Redemption {
  id: string;
  student: Student;
  rewardId: Reward['id'];
  rewardName: string;
  cost: number;
  at: string;
}

export interface VisitState {
  visits: Visit[];
  tasks: Task[];
  ratings: Rating[];
  credits: Credit[];
  redemptions: Redemption[];
}

export const STORAGE_KEY = 'campus-visit:v1';

export function readState(): VisitState {
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (!saved) return { visits: [], tasks: [], ratings: [], credits: [], redemptions: [] };
  const state = JSON.parse(saved) as Omit<VisitState, 'redemptions'> & Partial<Pick<VisitState, 'redemptions'>>;
  return { ...state, redemptions: state.redemptions ?? [] };
}

export type Action =
  | { type: 'book'; id: string; name: string; count: number; date: string }
  | { type: 'publish'; visitId: string; plan: PlanChoice; groups: VisitGroup[] }
  | { type: 'claim'; taskId: string; student: Student }
  | { type: 'confirm' | 'end'; visitId: string }
  | { type: 'rate'; taskId: string; stars: number; comment: string }
  | { type: 'settle'; taskId: string; minutes: number; at: string }
  | { type: 'redeem'; id: string; student: Student; rewardId: Reward['id']; at: string };

export function studentBalance(state: VisitState, student: Student) {
  const earned = state.credits.reduce((total, credit) => credit.student === student ? total + credit.points : total, 0);
  const spent = state.redemptions.reduce((total, item) => item.student === student ? total + item.cost : total, 0);
  return earned - spent;
}

export function rewardStock(state: VisitState, reward: Reward) {
  return Math.max(0, reward.stock - state.redemptions.filter((item) => item.rewardId === reward.id).length);
}

export function canClaim(state: VisitState, task: Task, student: Student) {
  return !task.student
    && state.visits.some((visit) => visit.id === task.visitId && visit.status === 'recruiting')
    && !state.tasks.some((other) => other.visitId === task.visitId && other.student === student);
}

export function updateState(state: VisitState, action: Action): VisitState {
  if (action.type === 'redeem') {
    const reward = REWARDS.find((item) => item.id === action.rewardId);
    if (!reward || !STUDENTS.includes(action.student) || !action.id
      || state.redemptions.some((item) => item.id === action.id)
      || rewardStock(state, reward) === 0 || studentBalance(state, action.student) < reward.cost) return state;
    return { ...state, redemptions: [...state.redemptions, {
      id: action.id, student: action.student, rewardId: reward.id, rewardName: reward.name, cost: reward.cost, at: action.at,
    }] };
  }

  if (action.type === 'book') {
    const { id, name, count, date } = action;
    if (!name.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || !isValidVisitCount(count)
      || state.visits.some((visit) => visit.id === id)) return state;
    return { ...state, visits: [...state.visits, { id, name: name.trim(), count, date, status: 'pending' }] };
  }

  if ('visitId' in action) {
    const visit = state.visits.find((item) => item.id === action.visitId);
    if (!visit) return state;
    const tasks = state.tasks.filter((task) => task.visitId === visit.id);
    const setVisit = (changes: Partial<Visit>) => state.visits.map((item) => (
      item.id === visit.id ? { ...item, ...changes } : item
    ));
    switch (action.type) {
      case 'publish': {
        if (visit.status !== 'pending' || tasks.length || !isSupportedPlan(action.plan)) return state;
        const groups = visitGroups(visit.count, action.plan.gapMinutes);
        const settings = action.groups;
        if (groups.length !== settings.length || groups.some((group, index) => {
          const draft = settings[index];
          return draft.number !== group.number || draft.count !== group.count || draft.arrive !== group.arrive
            || !draft.place.trim() || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft.meet) || draft.meet >= group.arrive;
        })) return state;
        return {
          ...state,
          visits: setVisit({ status: 'recruiting', plan: action.plan }),
          tasks: [...state.tasks, ...groups.map((group, index): Task => ({
            ...group, place: settings[index].place.trim(), meet: settings[index].meet,
            id: `${visit.id}-${group.number}`, visitId: visit.id,
          }))],
        };
      }
      case 'confirm':
        if (visit.status !== 'recruiting' || !tasks.length || !tasks.every((task) => task.student)) return state;
        return { ...state, visits: setVisit({ status: 'confirmed' }) };
      case 'end':
        if (visit.status !== 'confirmed') return state;
        return { ...state, visits: setVisit({ status: 'ended' }) };
    }
  }

  const task = state.tasks.find((item) => item.id === action.taskId);
  if (!task) return state;
  const setTask = (changes: Partial<Task>) => state.tasks.map((item) => (
    item.id === task.id ? { ...item, ...changes } : item
  ));
  if (action.type === 'claim') {
    if (!STUDENTS.includes(action.student) || !canClaim(state, task, action.student)) return state;
    return { ...state, tasks: setTask({ student: action.student }) };
  }
  if (state.visits.find((visit) => visit.id === task.visitId)?.status !== 'ended' || !task.student) return state;
  if (action.type === 'rate') {
    if (!Number.isInteger(action.stars) || action.stars < 1 || action.stars > 5
      || state.ratings.some((rating) => rating.taskId === task.id)) return state;
    return { ...state, ratings: [...state.ratings, {
      taskId: task.id, stars: action.stars, comment: action.comment.trim().slice(0, 140),
    }] };
  }
  if (!Number.isSafeInteger(action.minutes) || action.minutes < 1 || task.minutes !== undefined
    || state.credits.some((credit) => credit.taskId === task.id)) return state;
  const starsAtSettlement = state.ratings.find((rating) => rating.taskId === task.id)?.stars ?? null;
  // The coefficient is expressed in tenths to keep rounding at half points consistent.
  const coefficientTenths = starsAtSettlement === null ? 10 : starsAtSettlement + 7;
  const points = Math.round((action.minutes + task.count) * coefficientTenths / 20);
  return {
    ...state,
    tasks: setTask({ minutes: action.minutes }),
    credits: [...state.credits, {
      taskId: task.id, student: task.student, points, at: action.at, starsAtSettlement,
    }],
  };
}
