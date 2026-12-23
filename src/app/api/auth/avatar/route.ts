import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { db } from '@/lib/db'

// The signed-in user's own avatar. The URL from /api/auth/me changes with every
// profile update, so the browser may keep the image indefinitely.
export async function GET(req: Request) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  if (new URL(req.url).searchParams.get('u') !== session.sub) {
    return NextResponse.json({ error: 'NOT_FOUND' }, { status: 404 })
  }

  const user = await db.user.findUnique({ where: { id: session.sub }, select: { avatarUrl: true } })
  const match = user?.avatarUrl?.match(/^data:(image\/[a-z0-9.+-]+);base64,/i)
  if (!user?.avatarUrl || !match) return NextResponse.json({ error: 'NOT_FOUND' }, { status: 404 })

  return new NextResponse(Buffer.from(user.avatarUrl.slice(match[0].length), 'base64'), {
    headers: {
      'Content-Type': match[1],
      'Cache-Control': 'private, max-age=31536000, immutable',
      // The image is user-supplied (possibly SVG): never let it run as a page.
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  })
}
