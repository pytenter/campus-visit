import { comparePlans } from './plans';
import type { Plan } from './plans';
import type { PlanComparisonResponse } from './plans.worker';

export function comparePlansInBackground(count: number, onProgress: (completed: number) => void, signal: AbortSignal) {
  if (typeof Worker === 'undefined') return comparePlans(count, onProgress, signal);

  return new Promise<Plan[]>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./plans.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => {
      signal.removeEventListener('abort', abort);
      worker.terminate();
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const fail = () => {
      cleanup();
      reject(new Error('仿真运行失败，请重试。'));
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<PlanComparisonResponse>) => {
      if (data.type === 'progress') onProgress(data.completed);
      else if (data.type === 'done') {
        cleanup();
        resolve(data.plans);
      } else fail();
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage(count);
  });
}
