import { createClient, type AuthChangeEvent, type Session, type SupabaseClient } from '@supabase/supabase-js'
import { getT } from '../i18n/I18nProvider'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? ''

const STORAGE_KEY = 'orderflow_local_session'

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void

const externalClient: SupabaseClient | null =
  url && anonKey && !url.includes('YOUR_') ? createClient(url, anonKey) : null

function createHybridAuthClient() {
  const listeners = new Set<AuthListener>()

  const readSession = (): Session | null => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      return raw ? (JSON.parse(raw) as Session) : null
    } catch {
      return null
    }
  }

  const writeSession = (event: AuthChangeEvent, session: Session | null) => {
    try {
      if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session))
      else localStorage.removeItem(STORAGE_KEY)
    } catch {
      // ignore storage errors
    }
    for (const cb of listeners) cb(event, session)
  }

  async function postAuth(path: string, body: Record<string, unknown>, token?: string) {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      const msg = (data as { detail?: string; error?: string } | null)?.detail
        || (data as { error?: string } | null)?.error
        || getT().common.genericError
      const instant = Boolean((data as { instant?: boolean } | null)?.instant)
      return { data: null, error: new Error(msg), instant }
    }
    return { data, error: null, instant: Boolean((data as { instant?: boolean } | null)?.instant) }
  }

  return {
    auth: {
      async getSession(): Promise<{ data: { session: Session | null }; error: null }> {
        const local = readSession()
        if (local) {
          try {
            const res = await fetch(`${BASE_URL}/api/auth/session`, {
              headers: { Authorization: `Bearer ${local.access_token}` },
            })
            if (res.ok) return { data: { session: local }, error: null }
            writeSession('SIGNED_OUT', null)
          } catch {
            return { data: { session: local }, error: null }
          }
        }
        if (externalClient) {
          const { data } = await externalClient.auth.getSession()
          return { data: { session: data.session }, error: null }
        }
        return { data: { session: null }, error: null }
      },

      onAuthStateChange(callback: AuthListener) {
        listeners.add(callback)
        const extSub = externalClient?.auth.onAuthStateChange((event, session) => {
          if (!readSession()) callback(event, session)
        })
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                listeners.delete(callback)
                extSub?.data.subscription.unsubscribe()
              },
            },
          },
        }
      },

      async signInWithPassword({ email, password }: { email: string; password: string }) {
        const cleanEmail = email.trim().toLowerCase()

        // 1. Check built-in server auth first (no email confirmation required)
        const localRes = await postAuth('/api/auth/login', { email: cleanEmail, password })
        if (!localRes.error && localRes.data) {
          const session = (localRes.data as { session: Session }).session
          writeSession('SIGNED_IN', session)
          return { data: { user: session.user, session }, error: null }
        }

        // Never fall back to Supabase email-confirmation flow for server-managed instant accounts
        if (localRes.instant) {
          return { data: { user: null, session: null }, error: localRes.error }
        }

        // 2. Fallback to external Supabase auth if configured
        if (externalClient) {
          const extRes = await externalClient.auth.signInWithPassword({ email: cleanEmail, password })
          if (!extRes.error && extRes.data.session) {
            return extRes
          }
          return extRes
        }

        return { data: { user: null, session: null }, error: localRes.error }
      },

      async signUp({ email, password }: { email: string; password: string }) {
        const cleanEmail = email.trim().toLowerCase()

        // Check if this is a server-managed instant account first
        const loginRes = await postAuth('/api/auth/login', { email: cleanEmail, password })
        if (!loginRes.error && loginRes.data) {
          const session = (loginRes.data as { session: Session }).session
          writeSession('SIGNED_IN', session)
          return { data: { user: session.user, session }, error: null }
        }
        if (loginRes.instant) {
          return { data: { user: null, session: null }, error: new Error('User already registered') }
        }

        // For all other accounts, use Supabase if configured (standard email confirmation) else local signup
        if (externalClient) {
          return externalClient.auth.signUp({ email: cleanEmail, password })
        }

        const { data, error } = await postAuth('/api/auth/signup', { email: cleanEmail, password })
        if (error) return { data: { user: null, session: null }, error }
        const session = (data as { session: Session | null }).session
        if (session) writeSession('SIGNED_IN', session)
        return { data: { user: session?.user ?? null, session }, error: null }
      },

      async signOut() {
        writeSession('SIGNED_OUT', null)
        if (externalClient) await externalClient.auth.signOut().catch(() => undefined)
        return { error: null }
      },

      async resetPasswordForEmail(email: string, opts?: { redirectTo?: string }) {
        const cleanEmail = email.trim().toLowerCase()
        const localRes = await postAuth('/api/auth/reset-password', { email: cleanEmail })
        if (localRes.instant) {
          return { data: {}, error: localRes.error }
        }
        if (externalClient) return externalClient.auth.resetPasswordForEmail(cleanEmail, opts)
        return { data: {}, error: localRes.error }
      },

      async updateUser({ password }: { password: string }) {
        const session = readSession()
        if (session) {
          const { data, error } = await postAuth(
            '/api/auth/update-user',
            { password },
            session.access_token,
          )
          if (error) return { data: { user: null }, error }
          return { data: { user: (data as { user: Session['user'] }).user }, error: null }
        }
        if (externalClient) return externalClient.auth.updateUser({ password })
        return { data: { user: null }, error: new Error(getT().common.genericError) }
      },
    },
  } as unknown as SupabaseClient
}

export const supabase: SupabaseClient = createHybridAuthClient()
