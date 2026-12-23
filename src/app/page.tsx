'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { format, parseISO, subDays } from 'date-fns';
import { ru } from 'date-fns/locale';
import { Plus, X } from 'lucide-react';
import { Calendar } from '@/components/Calendar';
import { WorkoutCard } from '@/components/WorkoutCard';
import { BottomNav } from '@/components/BottomNav';
import { LoadError, WorkoutListSkeleton } from '@/components/LoadState';
import { RECENT_DAYS, useApp } from '@/store/app';
import { useAuth } from '@/store/auth';
import { AuthSheet } from '@/components/auth/AuthSheet';
import { useToday } from '@/hooks/useToday';
import { useMounted } from '@/hooks/useMounted';

// Groups shown when everything planned is already in the past, and how many
// more each tap on "earlier" reveals.
const HISTORY_STEP = 10;

// The page is prerendered at build time, but its content depends on today's date
// and on data stored on the phone. Until it is mounted, show a neutral shell:
// it is identical on server and client, so React does not have to discard it.
export default function HomePage() {
  const mounted = useMounted();
  if (mounted) return <Agenda />;
  return (
    <>
      <header className="shrink-0 bg-white" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="h-[139px]" />
      </header>
      <main className="flex-1 overflow-hidden border-t border-ink-100 bg-white">
        <WorkoutListSkeleton />
      </main>
      <BottomNav />
    </>
  );
}

function Agenda() {
  const router = useRouter();
  const workouts = useApp((s) => s.workouts);
  const workoutsStatus = useApp((s) => s.workoutsStatus);
  const historyReady = useApp((s) => s.historyReady);
  const loadWorkouts = useApp((s) => s.loadWorkouts);
  const setSelectedDate = useApp((s) => s.setSelectedDate);
  const isGuest = useAuth((s) => s.status === 'guest');
  const [authOpen, setAuthOpen] = useState(false);
  // When set, the list is filtered to a single tapped date; otherwise it shows
  // the upcoming agenda (today and future).
  const [filterDate, setFilterDate] = useState<string | null>(null);
  const sectionRefs = useRef<Map<string, HTMLElement>>(new Map());
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollingToDate = useRef(false);
  const didInitialScroll = useRef(false);
  const [extraPast, setExtraPast] = useState(0);

  const today = useToday();
  const todayStr = format(today, 'yyyy-MM-dd');

  // All workouts grouped by date, sorted chronologically (past + future)
  const groupedWorkouts = useMemo(() => {
    const groups = new Map<string, typeof workouts>();
    [...workouts]
      .sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return a.startTime.localeCompare(b.startTime);
      })
      .forEach((w) => {
        const arr = groups.get(w.date) ?? [];
        arr.push(w);
        groups.set(w.date, arr);
      });
    return Array.from(groups.entries());
  }, [workouts]);

  // The agenda starts a month back; older days are revealed on request, so a
  // long history doesn't have to be rendered on every launch.
  const firstShown = useMemo(() => {
    const from = format(subDays(parseISO(todayStr), RECENT_DAYS), 'yyyy-MM-dd');
    const recent = groupedWorkouts.findIndex(([d]) => d >= from);
    const start = recent >= 0 ? recent : groupedWorkouts.length - HISTORY_STEP;
    return Math.max(0, start - extraPast);
  }, [groupedWorkouts, todayStr, extraPast]);

  // What the list renders: a single tapped date, or the agenda (past + future).
  const displayedGroups = useMemo(() => {
    if (filterDate) return groupedWorkouts.filter(([d]) => d === filterDate);
    return groupedWorkouts.slice(firstShown);
  }, [groupedWorkouts, filterDate, firstShown]);

  // Keep the content under the finger in place when older days appear above it.
  const heightBefore = useRef<number | null>(null);
  const showEarlier = () => {
    heightBefore.current = scrollRef.current?.scrollHeight ?? null;
    setExtraPast((n) => n + HISTORY_STEP);
  };
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || heightBefore.current === null) return;
    el.scrollTop += el.scrollHeight - heightBefore.current;
    heightBefore.current = null;
  }, [extraPast]);

  // IntersectionObserver: when a date section enters the viewport, update
  // selectedDate so the calendar week strip follows the scroll position
  // (agenda mode only — filtered mode shows a single section).
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || filterDate) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (scrollingToDate.current) return;
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0) {
          const date = (visible[0].target as HTMLElement).dataset.date;
          if (date) setSelectedDate(date);
        }
      },
      { root: container, threshold: 0.3 }
    );

    sectionRefs.current.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayedGroups, filterDate, setSelectedDate]);

  // Initial anchor: once the list first loads, position the full agenda at
  // today or the nearest future date (past stays reachable by scrolling up) and
  // sync the week strip to that first visible date.
  useEffect(() => {
    if (didInitialScroll.current || filterDate || groupedWorkouts.length === 0) return;
    didInitialScroll.current = true;
    const dates = groupedWorkouts.map(([d]) => d).sort();
    const target = dates.find((d) => d >= todayStr) ?? dates[dates.length - 1];
    setSelectedDate(target);
    const el = sectionRefs.current.get(target);
    if (el) {
      scrollingToDate.current = true;
      el.scrollIntoView({ behavior: 'instant', block: 'start' });
      setTimeout(() => { scrollingToDate.current = false; }, 350);
    }
  }, [groupedWorkouts, filterDate, todayStr, setSelectedDate]);

  // When the single-date filter is cleared, scroll the full agenda back to
  // today or the nearest future date with a workout.
  const prevFilter = useRef<string | null>(null);
  useEffect(() => {
    const wasFiltered = prevFilter.current !== null;
    prevFilter.current = filterDate;
    if (!wasFiltered || filterDate !== null || groupedWorkouts.length === 0) return;
    const dates = groupedWorkouts.map(([d]) => d).sort();
    const target = dates.find((d) => d >= todayStr) ?? dates[dates.length - 1];
    setSelectedDate(target);
    const el = sectionRefs.current.get(target);
    if (el) {
      scrollingToDate.current = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setTimeout(() => { scrollingToDate.current = false; }, 500);
    }
  }, [filterDate, groupedWorkouts, todayStr, setSelectedDate]);

  // Tapping a calendar day toggles the single-date filter for the list.
  const handleDayTap = (date: string) => {
    setFilterDate((cur) => (cur === date ? null : date));
  };

  const handleCreate = () => {
    if (isGuest) {
      setAuthOpen(true);
      return;
    }
    router.push(`/workout/new?date=${useApp.getState().selectedDate}`);
  };

  return (
    <>
      <header
        className="shrink-0 bg-white"
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
        <Calendar onDayTap={handleDayTap} highlightDate={filterDate} />
      </header>

      <main
        ref={scrollRef}
        className="no-scrollbar scroll-smooth-momentum relative flex-1 overflow-y-auto bg-white [overflow-anchor:none]"
      >
        <div className="border-t border-ink-100" />
        {filterDate && (
          <div className="flex items-center justify-between gap-3 px-5 pt-4">
            <span className="text-[13px] font-medium text-ink-500">
              {format(parseISO(filterDate), 'd MMMM, EEEE', { locale: ru }).replace(
                /^./,
                (c) => c.toUpperCase()
              )}
            </span>
            <button
              onClick={() => setFilterDate(null)}
              className="tappable flex items-center gap-1 rounded-full bg-ink-100 py-1.5 pl-3 pr-2.5 text-[13px] font-semibold text-ink-700"
            >
              Показать все дни
              <X size={14} />
            </button>
          </div>
        )}
        <div className="space-y-5 px-5 pb-28 pt-5">
          {!filterDate && firstShown > 0 && (
            <button
              onClick={showEarlier}
              className="tappable w-full rounded-full bg-ink-100 py-2.5 text-[13px] font-semibold text-ink-700"
            >
              Показать более ранние
            </button>
          )}
          {displayedGroups.length === 0 && workoutsStatus === 'error' && !historyReady ? (
            <LoadError onRetry={() => void loadWorkouts()} />
          ) : displayedGroups.length === 0 && !historyReady ? (
            <WorkoutListSkeleton inset={false} />
          ) : displayedGroups.length === 0 ? (
            <EmptyState
              onCreate={handleCreate}
              title={filterDate ? 'На этот день пусто' : 'Тренировок пока нет'}
            />
          ) : (
            displayedGroups.map(([date, list]) => (
              <section
                key={date}
                data-date={date}
                ref={(el) => {
                  if (el) sectionRefs.current.set(date, el);
                  else sectionRefs.current.delete(date);
                }}
                className="space-y-2"
              >
                <h3 className="text-[15px] font-semibold tracking-tight text-ink-900">
                  {format(parseISO(date), 'd MMMM, EEEE', { locale: ru }).replace(
                    /^./,
                    (c) => c.toUpperCase()
                  )}
                </h3>
                <div className="space-y-2">
                  {list.map((w) => (
                    <WorkoutCard key={w.id} workout={w} />
                  ))}
                </div>
              </section>
            ))
          )}
        </div>

        {/* Floating action button */}
        <button
          onClick={handleCreate}
          className="tappable fixed bottom-[80px] right-5 grid h-14 w-14 place-items-center rounded-full bg-brand text-white shadow-fab"
          style={{ bottom: `calc(80px + env(safe-area-inset-bottom))` }}
          aria-label="Создать тренировку"
        >
          <Plus size={26} strokeWidth={2.4} />
        </button>
      </main>

      <BottomNav />
      <AuthSheet open={authOpen} onClose={() => setAuthOpen(false)} />
    </>
  );
}

function EmptyState({ onCreate, title }: { onCreate: () => void; title: string }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 pt-16 text-center">
      <div className="grid h-20 w-20 place-items-center rounded-3xl bg-ink-100">
        <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
          <path
            d="M9 9h18v18H9zM9 15h18M14 6v6M22 6v6"
            stroke="#9099A8"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      </div>
      <h3 className="mt-5 text-[17px] font-semibold text-ink-900">
        {title}
      </h3>
      <p className="mt-1 max-w-[260px] text-[14px] leading-snug text-ink-400">
        Создай тренировку или попроси AI собрать программу под твою цель
      </p>
      <button
        onClick={onCreate}
        className="tappable mt-5 rounded-full bg-brand px-5 py-2.5 text-[14px] font-semibold text-white shadow-fab"
      >
        Создать тренировку
      </button>
    </div>
  );
}
