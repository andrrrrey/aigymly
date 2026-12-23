'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { localCache, userCachePrefix } from '@/lib/localCache';
import { useAuth } from '@/store/auth';

/**
 * Loads the signed-in user's data from `url`: shows the copy stored on the phone
 * at once, then refreshes it. A failed refresh keeps the copy on screen.
 */
export function useCachedQuery<T>(url: string) {
  const userId = useAuth((s) => s.user?.id);
  const [data, setDataState] = useState<T | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'missing'>('loading');
  const [attempt, setAttempt] = useState(0);
  const failed = useRef(false);

  const setData = useCallback(
    (value: T) => {
      setDataState(value);
      if (userId) void localCache.set(userCachePrefix(userId) + url, value);
    },
    [userId, url]
  );

  useEffect(() => {
    setDataState(null);
    setStatus('loading');
  }, [userId, url]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    let fresh = false;
    const key = userCachePrefix(userId) + url;
    failed.current = false;
    setStatus('loading');

    void localCache.get<T>(key).then((cached) => {
      if (active && !fresh && cached !== undefined) setDataState(cached);
    });

    (async () => {
      try {
        const res = await apiFetch(url);
        if (!active) return;
        if (res.status === 404) {
          fresh = true;
          setDataState(null);
          setStatus('missing');
          void localCache.del(key);
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const value = (await res.json()) as T;
        if (!active) return;
        fresh = true;
        setData(value);
        setStatus('ready');
      } catch {
        if (!active) return;
        failed.current = true;
        setStatus('error');
      }
    })();
    return () => { active = false; };
  }, [userId, url, attempt, setData]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  // After a failure, try again as soon as the app or the connection is back.
  useEffect(() => {
    const retry = () => {
      if (failed.current && document.visibilityState === 'visible') reload();
    };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [reload]);

  return { data, status, setData, reload };
}
