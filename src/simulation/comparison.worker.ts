import type { SimulationConfig } from './config';
import { runComparison } from './experiment';
import type { ComparisonResult } from './experiment';

export type ComparisonResponse =
  | { type: 'progress'; progress: number }
  | { type: 'done'; result: ComparisonResult }
  | { type: 'error'; message: string };

self.onmessage = (event: MessageEvent<SimulationConfig>) => {
  const reply = (response: ComparisonResponse) => self.postMessage(response);
  try {
    const result = runComparison(event.data, (progress) => reply({ type: 'progress', progress }));
    reply({ type: 'done', result });
  } catch (error) {
    reply({ type: 'error', message: error instanceof Error ? error.message : '对照运行失败。' });
  }
};
