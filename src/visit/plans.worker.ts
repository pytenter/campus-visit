import { comparePlans } from './plans';
import type { Plan } from './plans';

export type PlanComparisonResponse =
  | { type: 'progress'; completed: number }
  | { type: 'done'; plans: Plan[] }
  | { type: 'error' };

self.onmessage = async ({ data: count }: MessageEvent<number>) => {
  const reply = (response: PlanComparisonResponse) => self.postMessage(response);
  try {
    const plans = await comparePlans(count, (completed) => reply({ type: 'progress', completed }));
    reply({ type: 'done', plans });
  } catch {
    reply({ type: 'error' });
  }
};
