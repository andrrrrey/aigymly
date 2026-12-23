'use client';

import { create } from 'zustand';
import { format, subDays } from 'date-fns';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { Workout, Exercise, ExerciseSet, QuestionnaireAnswers } from '@/types';
import type { ExerciseTemplate } from '@/lib/exercises';
import { uid } from '@/lib/utils';
import { getSafeStorage } from '@/lib/safeStorage';
import { apiFetch } from '@/lib/apiFetch';
import { localCache, userCachePrefix } from '@/lib/localCache';
import { outbox } from '@/lib/outbox';

// 'unauthorized' = the session must be re-checked (401, or another user's cookie).
export type LoadResult = 'ok' | 'error' | 'unauthorized';

interface AppState {
  workouts: Workout[];
  /** Whose workouts these are; null while unknown or signed out. */
  ownerId: string | null;
  /** Result of the latest load. Workouts on screen stay valid on 'error'. */
  workoutsStatus: 'loading' | 'ready' | 'error';
  /** The first list of this launch came from the phone (metrics only). */
  fromCache: boolean;
  /** False while only recent workouts are loaded: don't compute stats yet. */
  historyReady: boolean;
  selectedDate: string; // ISO yyyy-MM-dd
  questionnaire: QuestionnaireAnswers;
  customExercises: ExerciseTemplate[];

  setSelectedDate: (date: string) => void;
  addCustomExercise: (template: ExerciseTemplate) => void;
  bindUser: (userId: string) => Promise<void>;
  loadWorkouts: (options?: { force?: boolean }) => Promise<LoadResult>;
  /** Signed out: drop everything that belongs to the previous user. */
  resetWorkouts: () => void;
  addWorkout: (workout: Omit<Workout, 'id'>) => string;
  updateWorkout: (id: string, patch: Partial<Workout>) => void;
  deleteWorkout: (id: string) => void;
  getWorkout: (id: string) => Workout | undefined;
  addExercise: (workoutId: string, exercise: Exercise) => void;
  removeExercise: (workoutId: string, exerciseId: string) => void;
  reorderExercises: (workoutId: string, fromIndex: number, toIndex: number) => void;
  addSet: (workoutId: string, exerciseId: string) => void;
  updateSet: (workoutId: string, exerciseId: string, setId: string, patch: Partial<ExerciseSet>) => void;
  removeSet: (workoutId: string, exerciseId: string, setId: string) => void;

  updateQuestionnaire: (patch: Partial<QuestionnaireAnswers>) => void;
  resetQuestionnaire: () => void;
}

const syncCreate = (workout: Workout) =>
  outbox.push({ id: workout.id, op: 'upsert', data: workout });
const syncUpdate = (id: string, patch: Partial<Workout>) =>
  outbox.push({ id, op: 'patch', data: patch });
const syncDelete = (id: string) => outbox.push({ id, op: 'delete' });

const workoutsKey = (userId: string) => `${userCachePrefix(userId)}workouts`;

// How much of the past the first, cache-less start waits for.
export const RECENT_DAYS = 30;

// Keep object identity for unchanged workouts so memoised cards don't re-render
// after every background refresh.
function reuseUnchanged(prev: Workout[], next: Workout[]): Workout[] {
  const byId = new Map(prev.map((w) => [w.id, w]));
  let changed = prev.length !== next.length;
  const result = next.map((w, i) => {
    const old = byId.get(w.id);
    const kept = old && JSON.stringify(old) === JSON.stringify(w) ? old : w;
    if (kept !== prev[i]) changed = true;
    return kept;
  });
  return changed ? result : prev;
}

// persist() writes on every set(); skip the write when nothing it stores changed.
function dedupedStorage() {
  const storage = getSafeStorage();
  let last: string | null = null;
  return {
    getItem: (name: string) => storage.getItem(name),
    removeItem: (name: string) => storage.removeItem(name),
    setItem: (name: string, value: string) => {
      if (value === last) return;
      storage.setItem(name, value);
      last = value;
    },
  };
}

let inflight: Promise<LoadResult> | null = null;
let binding: Promise<void> = Promise.resolve();
// Bumped whenever the user changes, so late responses are ignored.
let epoch = 0;

export const useApp = create<AppState>()(
  persist(
    (set, get) => ({
      workouts: [],
      ownerId: null,
      workoutsStatus: 'loading',
      fromCache: false,
      historyReady: false,
      selectedDate: format(new Date(), 'yyyy-MM-dd'),
      questionnaire: {},
      customExercises: [],

      setSelectedDate: (date) => {
        if (get().selectedDate !== date) set({ selectedDate: date });
      },

      addCustomExercise: (template) =>
        set((s) => ({ customExercises: [...s.customExercises, template] })),

      bindUser: (userId) => {
        const previous = get().ownerId;
        if (previous === userId) return binding;
        epoch++;
        inflight = previous ? null : inflight;
        if (previous) void localCache.delPrefix(userCachePrefix(previous));
        set({
          ownerId: userId,
          workoutsStatus: 'loading',
          historyReady: false,
          ...(previous ? { workouts: [] } : {}),
        });
        const current = epoch;
        binding = (async () => {
          const [cached] = await Promise.all([
            localCache.get<Workout[]>(workoutsKey(userId)),
            outbox.bind(userId),
          ]);
          if (current !== epoch) return;
          set({
            workouts: outbox.apply(cached ?? [], outbox.mark()),
            ...(cached ? { workoutsStatus: 'ready' as const, historyReady: true, fromCache: true } : {}),
          });
        })();
        return binding;
      },

      loadWorkouts: async ({ force = false } = {}) => {
        if (inflight) {
          if (!force) return inflight;
          await inflight;
        }
        const run = async (): Promise<LoadResult> => {
          await binding;
          if (!get().historyReady) set({ workoutsStatus: 'loading' });
          const recent = format(subDays(new Date(), RECENT_DAYS), 'yyyy-MM-dd');
          // Nothing on the phone yet: show recent and future workouts first.
          const urls = get().historyReady
            ? ['/api/workouts']
            : [`/api/workouts?from=${recent}`, '/api/workouts'];
          try {
            for (const url of urls) {
              const mark = outbox.mark();
              const owner = get().ownerId;
              const started = epoch;
              const res = await apiFetch(url, {
                headers: owner ? { 'X-Expected-User': owner } : {},
              });
              if (res.status === 401 || res.status === 409) return 'unauthorized';
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const list: Workout[] = await res.json();
              const userId = res.headers.get('X-User-Id');
              if (!userId) throw new Error('NO_USER_ID');
              // The user signed out or switched accounts meanwhile. (Learning who
              // they are for the first time also bumps the epoch; that is fine.)
              if (started !== epoch && get().ownerId !== userId) return 'ok';
              await get().bindUser(userId);
              if (get().ownerId !== userId) return 'ok';
              set((s) => ({
                workouts: reuseUnchanged(s.workouts, outbox.apply(list, mark)),
                workoutsStatus: 'ready',
                historyReady: s.historyReady || url === '/api/workouts',
              }));
            }
            return 'ok';
          } catch (err) {
            console.error('[loadWorkouts]', err);
            set({ workoutsStatus: 'error' });
            return 'error';
          }
        };
        const promise: Promise<LoadResult> = run().finally(() => {
          if (inflight === promise) inflight = null;
        });
        inflight = promise;
        return promise;
      },

      resetWorkouts: () => {
        const previous = get().ownerId;
        epoch++;
        inflight = null;
        binding = Promise.resolve();
        outbox.unbind();
        if (previous) void localCache.delPrefix(userCachePrefix(previous));
        set({ workouts: [], ownerId: null, workoutsStatus: 'ready', historyReady: true });
      },

      addWorkout: (workout) => {
        const id = uid();
        const full: Workout = { ...workout, id };
        set((s) => ({ workouts: [...s.workouts, full] }));
        syncCreate(full);
        return id;
      },

      updateWorkout: (id, patch) => {
        set((s) => ({
          workouts: s.workouts.map((w) => (w.id === id ? { ...w, ...patch } : w)),
        }));
        syncUpdate(id, patch);
      },

      deleteWorkout: (id) => {
        set((s) => ({ workouts: s.workouts.filter((w) => w.id !== id) }));
        syncDelete(id);
      },

      getWorkout: (id) => get().workouts.find((w) => w.id === id),

      addExercise: (workoutId, exercise) => {
        set((s) => ({
          workouts: s.workouts.map((w) =>
            w.id === workoutId ? { ...w, exercises: [...w.exercises, exercise] } : w
          ),
        }));
        const updated = get().workouts.find((w) => w.id === workoutId);
        if (updated) syncUpdate(workoutId, { exercises: updated.exercises });
      },

      removeExercise: (workoutId, exerciseId) => {
        set((s) => ({
          workouts: s.workouts.map((w) =>
            w.id === workoutId
              ? { ...w, exercises: w.exercises.filter((e) => e.id !== exerciseId) }
              : w
          ),
        }));
        const updated = get().workouts.find((w) => w.id === workoutId);
        if (updated) syncUpdate(workoutId, { exercises: updated.exercises });
      },

      reorderExercises: (workoutId, fromIndex, toIndex) => {
        set((s) => ({
          workouts: s.workouts.map((w) => {
            if (w.id !== workoutId) return w;
            const exercises = [...w.exercises];
            const [moved] = exercises.splice(fromIndex, 1);
            exercises.splice(toIndex, 0, moved);
            return { ...w, exercises };
          }),
        }));
        const updated = get().workouts.find((w) => w.id === workoutId);
        if (updated) syncUpdate(workoutId, { exercises: updated.exercises });
      },

      addSet: (workoutId, exerciseId) => {
        set((s) => ({
          workouts: s.workouts.map((w) => {
            if (w.id !== workoutId) return w;
            return {
              ...w,
              exercises: w.exercises.map((e) => {
                if (e.id !== exerciseId || e.kind !== 'strength') return e;
                const last = e.sets?.[e.sets.length - 1];
                return {
                  ...e,
                  sets: [
                    ...(e.sets ?? []),
                    {
                      id: uid(),
                      reps: last?.reps ?? 10,
                      weightKg: last?.weightKg ?? 0,
                    },
                  ],
                };
              }),
            };
          }),
        }));
        const updated = get().workouts.find((w) => w.id === workoutId);
        if (updated) syncUpdate(workoutId, { exercises: updated.exercises });
      },

      updateSet: (workoutId, exerciseId, setId, patch) => {
        set((s) => ({
          workouts: s.workouts.map((w) => {
            if (w.id !== workoutId) return w;
            return {
              ...w,
              exercises: w.exercises.map((e) => {
                if (e.id !== exerciseId || e.kind !== 'strength') return e;
                return {
                  ...e,
                  sets: (e.sets ?? []).map((st) =>
                    st.id === setId ? { ...st, ...patch } : st
                  ),
                };
              }),
            };
          }),
        }));
        const updated = get().workouts.find((w) => w.id === workoutId);
        if (updated) syncUpdate(workoutId, { exercises: updated.exercises });
      },

      removeSet: (workoutId, exerciseId, setId) => {
        set((s) => ({
          workouts: s.workouts.map((w) => {
            if (w.id !== workoutId) return w;
            return {
              ...w,
              exercises: w.exercises.map((e) => {
                if (e.id !== exerciseId || e.kind !== 'strength') return e;
                return { ...e, sets: (e.sets ?? []).filter((st) => st.id !== setId) };
              }),
            };
          }),
        }));
        const updated = get().workouts.find((w) => w.id === workoutId);
        if (updated) syncUpdate(workoutId, { exercises: updated.exercises });
      },

      updateQuestionnaire: (patch) =>
        set((s) => ({ questionnaire: { ...s.questionnaire, ...patch } })),

      resetQuestionnaire: () => set({ questionnaire: {} }),
    }),
    {
      name: 'aigymly-store',
      storage: createJSONStorage(dedupedStorage),
      // Workouts are cached in IndexedDB (see localCache), not here. The selected
      // date always starts at today.
      partialize: (state) => ({
        questionnaire: state.questionnaire,
        customExercises: state.customExercises,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<AppState>;
        return {
          ...current,
          questionnaire: saved.questionnaire ?? current.questionnaire,
          customExercises: saved.customExercises ?? current.customExercises,
        };
      },
    }
  )
);

// Mirror the list to the phone, so the next launch can show it immediately.
let saveTimer: ReturnType<typeof setTimeout> | undefined;

export function saveWorkoutsNow() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const { ownerId, historyReady, workouts } = useApp.getState();
  if (ownerId && historyReady) void localCache.set(workoutsKey(ownerId), workouts);
}

useApp.subscribe((state, prev) => {
  if (!state.ownerId || !state.historyReady) return;
  if (state.workouts === prev.workouts && state.historyReady === prev.historyReady) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveWorkoutsNow, 400);
});
