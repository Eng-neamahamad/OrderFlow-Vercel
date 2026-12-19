import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import LanguageToggle from '../components/LanguageToggle'
import { useI18n } from '../i18n/I18nProvider'
import { supabase } from '../lib/supabase'

/**
 * Set a new password (task 3.15). The emailed link signs the user in for this one purpose;
 * supabase-js reads the token from the URL on load. Without that session the link is old or used.
 */
export default function ResetPasswordPage() {
  const navigate = useNavigate()
  const { t } = useI18n()
  const [ready, setReady] = useState<boolean | null>(null)
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' || session) setReady(true)
    })
    supabase.auth.getSession().then(({ data: s }) => setReady((r) => r || Boolean(s.session)))
    const tmr = window.setTimeout(() => setReady((r) => r ?? false), 4000)
    return () => { data.subscription.unsubscribe(); window.clearTimeout(tmr) }
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (password.length < 6) return setError(t.resetPassword.shortPassword)
    if (password !== again) return setError(t.resetPassword.mismatch)
    setBusy(true)
    try {
      const { error } = await supabase.auth.updateUser({ password })
      if (error) throw error
      setDone(true)
      window.setTimeout(() => navigate('/dashboard', { replace: true }), 1500)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page single">
      <LanguageToggle variant="floating" />
      <div className="stack">
        <h1>{t.resetPassword.heading}</h1>
        {ready === null && <p className="muted">{t.resetPassword.checkingLink}</p>}
        {ready === false && (
          <p className="msg error" role="alert">
            {t.resetPassword.expiredLink}
          </p>
        )}
        {ready && !done && (
          <form className="card" onSubmit={submit}>
            <label>
              {t.resetPassword.newPassword}
              <input type="password" dir="ltr" required minLength={6} autoComplete="new-password"
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <label>
              {t.resetPassword.confirmPassword}
              <input type="password" dir="ltr" required minLength={6} autoComplete="new-password"
                value={again} onChange={(e) => setAgain(e.target.value)} />
            </label>
            {error && <p className="msg error" role="alert">{error}</p>}
            <button type="submit" disabled={busy}>{busy ? t.common.saving : t.common.save}</button>
          </form>
        )}
        {done && <p className="msg info">{t.resetPassword.success}</p>}
        <a href="/" className="link small">{t.resetPassword.backToLogin}</a>
      </div>
    </main>
  )
}
