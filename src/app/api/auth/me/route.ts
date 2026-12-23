import { NextResponse } from 'next/server'
import { getSession, renewSessionIfNeeded } from '@/lib/auth'
import { db } from '@/lib/db'
import { getEntitlement } from '@/lib/entitlements'

// Profile without the avatar image itself: that can weigh over a megabyte and
// would delay every launch. The client gets a versioned, cacheable URL instead.
async function loadProfile(userId: string) {
  const [user, withAvatar] = await Promise.all([
    db.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, emailVerified: true, sex: true, units: true, updatedAt: true },
    }),
    db.user.count({ where: { id: userId, avatarUrl: { not: null } } }),
  ])
  if (!user) return null
  const { updatedAt, ...profile } = user
  return {
    ...profile,
    avatarUrl: withAvatar ? `/api/auth/avatar?u=${user.id}&v=${updatedAt.getTime()}` : null,
  }
}

export async function GET() {
  const session = await getSession()
  if (!session) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  }

  const [user, ent] = await Promise.all([loadProfile(session.sub), getEntitlement(session.sub)])

  if (!user) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  }

  await renewSessionIfNeeded(session)

  return NextResponse.json(
    { ...user, isPro: ent.isPro },
    { headers: { 'Cache-Control': 'private, no-store' } }
  )
}

export async function PATCH(req: Request) {
  const session = await getSession()
  if (!session) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  }

  const body = await req.json()
  const { sex, units, avatarUrl } = body

  if (sex !== undefined && sex !== 'male' && sex !== 'female') {
    return NextResponse.json({ error: 'INVALID_SEX' }, { status: 400 })
  }

  if (units !== undefined && units !== 'metric' && units !== 'imperial') {
    return NextResponse.json({ error: 'INVALID_UNITS' }, { status: 400 })
  }

  // Avatar is a self-contained data URL produced (and downscaled) on the client.
  // Reject anything that isn't a reasonably small image data URL, or `null` to clear.
  if (avatarUrl !== undefined && avatarUrl !== null) {
    if (
      typeof avatarUrl !== 'string' ||
      !avatarUrl.startsWith('data:image/') ||
      avatarUrl.length > 1_500_000
    ) {
      return NextResponse.json({ error: 'INVALID_AVATAR' }, { status: 400 })
    }
  }

  await db.user.update({
    where: { id: session.sub },
    data: {
      ...(sex !== undefined && { sex }),
      ...(units !== undefined && { units }),
      ...(avatarUrl !== undefined && { avatarUrl }),
    },
    select: { id: true },
  })

  return NextResponse.json(await loadProfile(session.sub))
}
