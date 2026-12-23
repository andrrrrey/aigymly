'use client';

import { useEffect } from 'react';

// Emergency switch: build with NEXT_PUBLIC_DISABLE_SW=1 to remove the worker
// and its caches from every phone on its next launch.
const DISABLED = process.env.NEXT_PUBLIC_DISABLE_SW === '1';

async function removeWorker() {
  const regs = await navigator.serviceWorker.getRegistrations();
  await Promise.all(regs.map((r) => r.unregister()));
  const keys = await caches.keys();
  await Promise.all(keys.map((k) => caches.delete(k)));
}

async function startWorker() {
  await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  const reg = await navigator.serviceWorker.ready;
  // Refresh the offline copy of the main screens after each launch.
  reg.active?.postMessage({ type: 'WARM' });
}

export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    const run = () => (DISABLED ? removeWorker() : startWorker()).catch(() => {});
    // Don't compete with the first data requests.
    const timer = setTimeout(run, 2000);
    return () => clearTimeout(timer);
  }, []);

  return null;
}
