'use client'
import { useEffect } from 'react'
import { format, startOfWeek } from 'date-fns'
import { useAuth } from '@/store/auth'
import { saveWorkoutsNow, useApp } from '@/store/app'
import { outbox, useSync } from '@/lib/outbox'
import { trackMetric } from '@/lib/metrics'

const RESUME_THROTTLE_MS = 2000
const RETRY_MS = 15000
const SESSION_RECHECK_MS = 10 * 60 * 1000

let restored: Promise<unknown> | null = null
let hydrating: Promise<void> | null = null
let lastRefresh = 0

const checkSession = () =>
  (hydrating ??= useAuth.getState().hydrate().finally(() => { hydrating = null }))

// The one place that brings the app up to date: on launch, on resume, when the
// connection returns and after a failure.
async function refresh(force = false) {
  if (!force && Date.now() - lastRefresh < RESUME_THROTTLE_MS) return
  lastRefresh = Date.now()

  const { status, checkedAt } = useAuth.getState()
  if (status !== 'authed' || Date.now() - checkedAt > SESSION_RECHECK_MS) void checkSession()

  // Stored data first, so we know whether the short or the full list is needed.
  await (restored ??= useAuth.getState().restore().then((user) => {
    if (user) return useApp.getState().bindUser(user.id)
  }))

  if (useAuth.getState().status === 'guest') return
  // Not waiting for the session check: the cookie is all the server needs.
  if ((await useApp.getState().loadWorkouts()) === 'unauthorized') void checkSession()
  void outbox.flush()
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const userId = useAuth((s) => s.user?.id)
  const status = useAuth((s) => s.status)
  const failed = useAuth((s) => s.status === 'unknown')
  const workoutsFailed = useApp((s) => s.workoutsStatus === 'error')

  useEffect(() => {
    outbox.configure({
      onAuthProblem: () => void checkSession(),
      onRejected: () => void useApp.getState().loadWorkouts({ force: true }),
    })

    // Time from opening the app to the first workouts on screen.
    const stop = useApp.subscribe((s) => {
      if (s.workoutsStatus !== 'ready' || !s.ownerId) return
      stop()
      trackMetric('first_workouts', {
        ms: Math.round(performance.now()),
        source: s.fromCache ? 'cache' : 'network',
        queue: useSync.getState().pending,
      })
    })
    void refresh(true)
    return stop
  }, [])

  useEffect(() => {
    if (status === 'guest') {
      useApp.getState().resetWorkouts()
    } else if (userId && useApp.getState().ownerId !== userId) {
      const app = useApp.getState()
      void app.bindUser(userId)
      void app.loadWorkouts()
    }
  }, [userId, status])

  // Keep trying while something essential is missing.
  useEffect(() => {
    if (workoutsFailed) trackMetric('load_failed', { what: 'workouts' })
    if (!failed && !workoutsFailed) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, RETRY_MS)
    return () => clearInterval(timer)
  }, [failed, workoutsFailed])

  useEffect(() => {
    const onResume = () => {
      if (document.visibilityState !== 'visible') return
      void refresh()
      // A resident PWA never reloads: don't leave it on a past week.
      const { selectedDate, setSelectedDate } = useApp.getState()
      const thisWeekStart = format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd')
      if (selectedDate < thisWeekStart) setSelectedDate(format(new Date(), 'yyyy-MM-dd'))
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') return onResume()
      // The system may kill the app at any moment from here on.
      saveWorkoutsNow()
      void outbox.flush()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onResume)
    window.addEventListener('pageshow', onResume)
    window.addEventListener('online', onResume)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onResume)
      window.removeEventListener('pageshow', onResume)
      window.removeEventListener('online', onResume)
    }
  }, [])

  return <>{children}</>
}
