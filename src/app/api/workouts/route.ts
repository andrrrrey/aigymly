import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getSession, isExpectedUser } from '@/lib/auth'

// One damaged row must not take the whole list down.
function parseExercises(id: string, raw: string): unknown[] {
  try {
    const value = JSON.parse(raw)
    if (Array.isArray(value)) return value
  } catch {
    /* handled below */
  }
  console.error('[workouts] invalid exercises JSON in workout', id)
  return []
}

export async function GET(req: Request) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  if (!isExpectedUser(req, session)) return NextResponse.json({ error: 'ACCOUNT_MISMATCH' }, { status: 409 })

  // ?from=yyyy-MM-dd limits the list to recent and future workouts.
  const from = new URL(req.url).searchParams.get('from')
  const since = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null

  const rows = await db.workout.findMany({
    where: { userId: session.sub, ...(since && { date: { gte: since } }) },
    orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
  })

  const workouts = rows.map((r) => ({
    id: r.id,
    title: r.title,
    date: r.date,
    startTime: r.startTime,
    endTime: r.endTime,
    emoji: r.emoji,
    emojiBg: r.emojiBg,
    marker: r.marker,
    icon: r.icon ?? undefined,
    exercises: parseExercises(r.id, r.exercises),
    notes: r.notes ?? undefined,
    notifyMinutesBefore: r.notifyMinutesBefore ?? undefined,
    completed: r.completed,
  }))

  return NextResponse.json(workouts, {
    headers: { 'Cache-Control': 'private, no-store', 'X-User-Id': session.sub },
  })
}

export async function POST(req: Request) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  if (!isExpectedUser(req, session)) return NextResponse.json({ error: 'ACCOUNT_MISMATCH' }, { status: 409 })

  const body = await req.json()
  const { id, title, date, startTime, endTime, emoji, emojiBg, marker, icon, exercises, notes, notifyMinutesBefore, completed } = body

  if (id !== undefined && (typeof id !== 'string' || !id || id.length > 64)) {
    return NextResponse.json({ error: 'INVALID_ID' }, { status: 400 })
  }

  const data = {
    title,
    date,
    startTime,
    endTime,
    emoji: emoji ?? 'happy',
    emojiBg: emojiBg ?? 'yellow',
    marker: marker ?? 'blue',
    icon: icon || null,
    exercises: JSON.stringify(exercises ?? []),
    notes: notes ?? null,
    notifyMinutesBefore: notifyMinutesBefore ?? null,
    completed: completed ?? false,
  }

  // The client may repeat a create it got no answer to, so an existing id is
  // updated, but only when the workout belongs to the caller.
  const updateOwned = async () =>
    !!id && (await db.workout.updateMany({ where: { id, userId: session.sub }, data })).count > 0

  if (await updateOwned()) return NextResponse.json({ id })
  try {
    const workout = await db.workout.create({ data: { ...data, id, userId: session.sub } })
    return NextResponse.json({ id: workout.id })
  } catch (err) {
    if ((err as { code?: string })?.code !== 'P2002') throw err
    // The id is taken: by a parallel retry of this request, or by someone else.
    if (await updateOwned()) return NextResponse.json({ id })
    return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 })
  }
}
