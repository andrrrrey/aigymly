'use client'
import { create } from 'zustand'
import { apiFetch } from '@/lib/apiFetch'
import { localCache } from '@/lib/localCache'
import { outbox } from '@/lib/outbox'

export type Units = 'metric' | 'imperial'

export interface AuthUser {
  id: string
  email: string
  emailVerified: boolean
  sex?: 'male' | 'female' | null
  avatarUrl?: string | null
  units?: Units | null
  isPro?: boolean
}

// 'unknown' = we have no answer from the server yet. Only a 401 or an explicit
// sign-out makes someone a 'guest'; a network error never does.
export type AuthStatus = 'unknown' | 'authed' | 'guest'

interface AuthState {
  user: AuthUser | null
  status: AuthStatus
  /** True until we know whether there is a signed-in user. */
  loading: boolean
  /** When the server last confirmed the session (0 = not in this launch). */
  checkedAt: number
  restore: () => Promise<AuthUser | null>
  hydrate: () => Promise<void>
  /** Resolves to false when the server could not be reached. */
  logout: () => Promise<boolean>
  markEmailVerified: () => void
  updateSex: (sex: 'male' | 'female') => Promise<void>
  updateUnits: (units: Units) => Promise<void>
  updateAvatar: (avatarUrl: string | null) => Promise<void>
}

const USER_KEY = 'user'
// Only the newest hydrate()/logout() may change the state.
let latest = 0

const patchMe = (body: Record<string, unknown>) =>
  apiFetch('/api/auth/me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    timeoutMs: 20000,
  }).catch(() => null)

export const useAuth = create<AuthState>((set, get) => {
  const becomeGuest = () => {
    set({ user: null, status: 'guest', loading: false, checkedAt: Date.now() })
    void localCache.del(USER_KEY)
  }

  return {
    user: null,
    status: 'unknown',
    loading: true,
    checkedAt: 0,

    restore: async () => {
      const cached = await localCache.get<AuthUser>(USER_KEY)
      if (cached?.id && get().status === 'unknown') {
        set({ user: cached, status: 'authed', loading: false })
      }
      return get().user
    },

    hydrate: async () => {
      const call = ++latest
      try {
        const res = await apiFetch('/api/auth/me')
        if (call !== latest) return
        if (res.ok) {
          const user: AuthUser = await res.json()
          if (call !== latest) return
          set({ user, status: 'authed', loading: false, checkedAt: Date.now() })
          void localCache.set(USER_KEY, user)
        } else if (res.status === 401) {
          becomeGuest()
        }
        // Anything else is a temporary failure: keep what we know.
      } catch {
        /* offline: keep what we know, AuthProvider will try again */
      }
    },

    logout: async () => {
      await outbox.flush()
      try {
        const res = await apiFetch('/api/auth/logout', { method: 'POST' })
        if (!res.ok) return false
      } catch {
        return false
      }
      latest++
      becomeGuest()
      return true
    },

    markEmailVerified: () =>
      set((s) => s.user ? { user: { ...s.user, emailVerified: true } } : {}),

    updateSex: async (sex) => {
      // Optimistic update
      set((s) => (s.user ? { user: { ...s.user, sex } } : {}))
      await patchMe({ sex })
    },

    updateUnits: async (units) => {
      set((s) => (s.user ? { user: { ...s.user, units } } : {}))
      await patchMe({ units })
    },

    updateAvatar: async (avatarUrl) => {
      set((s) => (s.user ? { user: { ...s.user, avatarUrl } } : {}))
      await patchMe({ avatarUrl })
    },
  }
})
