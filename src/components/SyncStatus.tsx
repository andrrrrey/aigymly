'use client';

import { useEffect, useState } from 'react';
import { useSync } from '@/lib/outbox';

/** Small notice shown only while changes are waiting to reach the server. */
export function SyncStatus() {
  const { state, error } = useSync();
  const [slow, setSlow] = useState(false);

  // Normal saves finish quickly; mention only the ones that take a while.
  useEffect(() => {
    setSlow(false);
    if (state !== 'saving') return;
    const timer = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(timer);
  }, [state]);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => useSync.setState({ error: null }), 5000);
    return () => clearTimeout(timer);
  }, [error]);

  const text =
    error ??
    (state === 'offline'
      ? 'Нет связи — изменения сохранены на телефоне'
      : state === 'saving' && slow
        ? 'Сохраняется…'
        : null);
  if (!text) return null;

  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 z-50 flex justify-center px-5"
      style={{ top: 'calc(env(safe-area-inset-top) + 6px)' }}
    >
      <span className="rounded-full bg-ink-900/85 px-3.5 py-1.5 text-[12px] font-medium text-white">
        {text}
      </span>
    </div>
  );
}
