'use client';

import { cn } from '@/lib/utils';
import { useApp } from '@/store/app';

export function WorkoutListSkeleton({ inset = true }: { inset?: boolean }) {
  return (
    <div className={cn('space-y-2', inset && 'px-5 pt-5')} role="status" aria-label="Загрузка">
      <div className="h-5 w-40 animate-pulse rounded-full bg-ink-100" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3 rounded-2xl bg-white p-2 shadow-card">
          <div className="h-14 w-14 shrink-0 animate-pulse rounded-xl bg-ink-100" />
          <div className="flex-1 space-y-2">
            <div className="h-4 w-2/3 animate-pulse rounded-full bg-ink-100" />
            <div className="h-3 w-1/3 animate-pulse rounded-full bg-ink-100" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center px-6 pt-16 text-center" role="alert">
      <h3 className="text-[17px] font-semibold text-ink-900">Не удалось загрузить данные</h3>
      <p className="mt-1 max-w-[260px] text-[14px] leading-snug text-ink-400">
        Проверьте соединение. Мы продолжим попытки автоматически.
      </p>
      <button
        onClick={onRetry}
        className="tappable mt-5 rounded-full bg-brand px-5 py-2.5 text-[14px] font-semibold text-white shadow-fab"
      >
        Повторить
      </button>
    </div>
  );
}

/** For screens that need the full workout history: loading, or failed to load. */
export function WorkoutsLoading({ inset = true }: { inset?: boolean }) {
  const failed = useApp((s) => s.workoutsStatus === 'error');
  const loadWorkouts = useApp((s) => s.loadWorkouts);
  return failed ? (
    <LoadError onRetry={() => void loadWorkouts()} />
  ) : (
    <WorkoutListSkeleton inset={inset} />
  );
}
