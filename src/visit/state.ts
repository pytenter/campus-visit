import type { PlanId, VisitGroup } from './plans';

export const STUDENTS = ['学生 A', '学生 B'] as const;
export type Student = typeof STUDENTS[number];
export type VisitStatus = 'pending' | 'recruiting' | 'confirmed' | 'ended';

export interface Visit {
  id: string;
  name: string;
  count: number;
  date: string;
  status: VisitStatus;
  plan?: PlanId;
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
}

export interface VisitState {
  visits: Visit[];
  tasks: Task[];
  ratings: Rating[];
  credits: Credit[];
}

export const STORAGE_KEY = 'campus-visit:v1';

export function readState(): VisitState {
  const saved = window.localStorage.getItem(STORAGE_KEY);
  return saved ? JSON.parse(saved) as VisitState : { visits: [], tasks: [], ratings: [], credits: [] };
}

export type Action =
  | { type: 'book'; id: string; name: string; count: number; date: string }
  | { type: 'publish'; visitId: string; plan: PlanId; groups: VisitGroup[] }
  | { type: 'claim'; taskId: string; student: Student }
  | { type: 'confirm' | 'end'; visitId: string }
  | { type: 'rate'; taskId: string; stars: number; comment: string }
  | { type: 'settle'; taskId: string; minutes: number; at: string };

export function canClaim(state: VisitState, task: Task, student: Student) {
  return !task.student
    && state.visits.some((visit) => visit.id === task.visitId && visit.status === 'recruiting')
    && !state.tasks.some((other) => other.visitId === task.visitId && other.student === student);
}

export function updateState(state: VisitState, action: Action): VisitState {
  if (action.type === 'book') {
    const { id, name, count, date } = action;
    if (!name.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || !Number.isInteger(count) || count < 2 || count > 60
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
        const groups = action.groups;
        if (visit.status !== 'pending' || tasks.length || groups.length !== (action.plan === 'single' ? 1 : 2)
          || groups.some((group, index) => group.number !== index + 1 || !group.place.trim()
            || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(group.meet) || group.meet >= group.arrive
            || !Number.isInteger(group.count) || group.count < 1)
          || groups.reduce((sum, group) => sum + group.count, 0) !== visit.count) return state;
        return {
          ...state,
          visits: setVisit({ status: 'recruiting', plan: action.plan }),
          tasks: [...state.tasks, ...groups.map((group): Task => ({
            ...group, place: group.place.trim(), id: `${visit.id}-${group.number}`, visitId: visit.id,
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
  return {
    ...state,
    tasks: setTask({ minutes: action.minutes }),
    credits: [...state.credits, {
      taskId: task.id, student: task.student, points: Math.floor(action.minutes / 30), at: action.at,
    }],
  };
}
