'use client';

import { useEffect, useState } from 'react';

let hydrated = false;

/** False during prerendering and hydration; true from then on, also for later screens. */
export function useMounted(): boolean {
  const [mounted, setMounted] = useState(hydrated);
  useEffect(() => {
    hydrated = true;
    setMounted(true);
  }, []);
  return mounted;
}
