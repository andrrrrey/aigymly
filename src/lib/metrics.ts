'use client';

// Technical loading metrics, sent to the Yandex Metrika counter already used by
// the site. Only numbers and fixed labels: never put user data here.
import { YM_COUNTER_ID } from '@/lib/metrikaId';

type MetricValue = number | boolean | 'cache' | 'network' | 'auth' | 'workouts';

export function trackMetric(name: string, params: Record<string, MetricValue>) {
  try {
    const ym = (window as unknown as { ym?: (...args: unknown[]) => void }).ym;
    ym?.(YM_COUNTER_ID, 'params', { pwa: { [name]: params } });
  } catch {
    /* metrics must never affect the app */
  }
}
