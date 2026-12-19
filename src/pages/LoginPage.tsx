import { useState, type FormEvent } from 'react'
import {
  Bell,
  Check,
  CheckCheck,
  Cpu,
  Eye,
  EyeOff,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Mic,
  Send,
  ShoppingBag,
  Sparkles,
  Store,
  Wifi,
} from 'lucide-react'
import LanguageToggle from '../components/LanguageToggle'
import { useI18n } from '../i18n/I18nProvider'
import type { Translations } from '../i18n/translations'
import { supabase } from '../lib/supabase'

type Mode = 'login' | 'register'

function authError(message: string, t: Translations): string {
  if (/invalid login credentials/i.test(message)) return t.login.errInvalidCreds
  if (/email not confirmed/i.test(message)) return t.login.errNotConfirmed
  if (/already registered/i.test(message)) return t.login.errAlreadyRegistered
  if (/password should be at least/i.test(message)) return t.login.errShortPassword
  if (/rate limit/i.test(message)) return t.login.errRateLimit
  return message
}

export default function LoginPage() {
  const { t } = useI18n()
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  async function forgot() {
    setError(null)
    setInfo(null)
    if (!email.trim()) return setError(t.login.enterEmailFirst)
    setBusy(true)
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/reset-password`,
      })
      if (error) throw error
      setInfo(t.login.resetEmailSent)
    } catch (err) {
      setError(authError((err as Error).message, t))
    } finally {
      setBusy(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setInfo(null)
    try {
      if (mode === 'login') {
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
      } else {
        const { data, error } = await supabase.auth.signUp({ email, password })
        if (error) throw error
        if (!data.session) setInfo(t.login.confirmEmailSent)
      }
    } catch (err) {
      setError(authError((err as Error).message, t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="of-auth-page">
      <div className="of-auth-bg" aria-hidden="true" />

      <div className="of-auth-container">
        <section className="of-auth-form-col">
          <form className="of-auth-card" onSubmit={submit}>
            <LanguageToggle variant="auth" />
            <div className="of-brand-lockup" dir="ltr">
              <span className="of-brand-icon" aria-hidden="true">
                <MessageCircle size={19} strokeWidth={2.2} />
              </span>
              <span className="of-brand-name">OrderFlow AI</span>
            </div>

            <div className="of-auth-heading">
              <h1>{mode === 'login' ? t.login.welcomeBack : t.login.createAccountHeading}</h1>
              <p>{mode === 'login' ? t.login.loginSubtitle : t.login.registerSubtitle}</p>
            </div>

            <div className="of-field">
              <label htmlFor="of-email">{t.login.emailLabel}</label>
              <div className="of-input-wrap">
                <Mail className="of-input-icon" size={17} aria-hidden="true" />
                <input
                  id="of-email"
                  type="email"
                  dir="ltr"
                  required
                  autoComplete="email"
                  placeholder="name@store.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>

            <div className="of-field">
              <div className="of-field-head">
                <label htmlFor="of-password">{t.login.passwordLabel}</label>
                {mode === 'login' && (
                  <button type="button" className="of-inline-link" disabled={busy} onClick={forgot}>
                    {t.login.forgotPassword}
                  </button>
                )}
              </div>
              <div className="of-input-wrap">
                <Lock className="of-input-icon" size={17} aria-hidden="true" />
                <input
                  id="of-password"
                  type={showPassword ? 'text' : 'password'}
                  dir="ltr"
                  required
                  minLength={6}
                  placeholder="••••••••"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="of-eye-btn"
                  aria-label={showPassword ? t.login.hidePassword : t.login.showPassword}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {error && (
              <p className="msg error" role="alert">
                {error}
              </p>
            )}
            {info && <p className="msg info">{info}</p>}

            <button type="submit" className="of-submit-btn" disabled={busy}>
              {busy ? t.common.loading : mode === 'login' ? t.login.signIn : t.login.signUp}
            </button>

            <div className="of-auth-footer">
              <span>{mode === 'login' ? t.login.noAccount : t.login.haveAccount}</span>
              <button
                type="button"
                className="of-switch-link"
                onClick={() => {
                  setMode(mode === 'login' ? 'register' : 'login')
                  setError(null)
                  setInfo(null)
                }}
              >
                {mode === 'login' ? t.login.switchToRegister : t.login.switchToLogin}
              </button>
            </div>
          </form>
        </section>

        <section className="of-showcase-col" aria-hidden="true">
          <div className="of-showcase-header">
            <span className="of-kicker">{t.login.kicker}</span>
            <h2>
              {t.login.heroTitle1}
              <br />
              {t.login.heroTitle2}
            </h2>
          </div>

          <div className="of-stage">
            <div className="of-float-card of-float-stock">
              <div className="of-float-top">
                <span className="of-float-badge-icon green">
                  <Check size={14} strokeWidth={2.5} />
                </span>
                <span className="of-float-title">{t.login.stockTitle}</span>
                <span className="of-float-meta green">{t.login.stockMeta}</span>
              </div>
              <div className="of-float-bottom">
                <span>{t.login.stockItem}</span>
                <strong dir="ltr">{t.login.stockPrice}</strong>
              </div>
            </div>

            <div className="of-float-card of-float-ai">
              <span className="of-float-square-icon">
                <Cpu size={16} />
              </span>
              <div className="of-float-text-col">
                <span className="of-float-title">{t.login.aiTitle}</span>
                <span className="of-float-sub">{t.login.aiSub}</span>
              </div>
            </div>

            <div className="of-phone-frame">
              <div className="of-phone-screen">
                <div className="of-phone-statusbar" dir="ltr">
                  <span>9:41</span>
                  <span className="of-phone-island" />
                  <span className="of-phone-icons">
                    <Wifi size={12} />
                    <span className="of-battery" />
                  </span>
                </div>

                <div className="of-wa-header">
                  <div className="of-wa-store">
                    <span className="of-wa-avatar">
                      <Store size={15} />
                    </span>
                    <div className="of-wa-title">
                      <strong>
                        {t.login.storeName}
                        <span className="of-verified-dot">
                          <Check size={9} strokeWidth={3} />
                        </span>
                      </strong>
                      <small>{t.login.storeBotSubtitle}</small>
                    </div>
                  </div>
                </div>

                <div className="of-wa-body">
                  <div className="of-wa-day">{t.login.today}</div>

                  <div className="of-wa-msg customer">
                    <p>{t.login.msg1}</p>
                    <span className="of-wa-time">10:41</span>
                  </div>

                  <div className="of-wa-msg bot">
                    <span className="of-wa-bot-label">
                      <Sparkles size={11} /> OrderFlow AI
                    </span>
                    <p>{t.login.msg2}</p>
                    <span className="of-wa-time">
                      <CheckCheck size={12} /> 10:41
                    </span>
                  </div>

                  <div className="of-wa-msg customer">
                    <p>{t.login.msg3}</p>
                    <span className="of-wa-time">10:42</span>
                  </div>
                </div>

                <div className="of-wa-composer">
                  <span className="of-wa-send">
                    <Send size={13} />
                  </span>
                  <span className="of-wa-placeholder">{t.login.waPlaceholder}</span>
                  <Mic size={14} className="of-wa-mic" />
                </div>
              </div>
            </div>

            <div className="of-float-card of-float-order">
              <div className="of-float-top">
                <span className="of-float-square-icon soft">
                  <ShoppingBag size={15} />
                </span>
                <span className="of-float-title">{t.login.orderTitle}</span>
                <strong className="of-float-price" dir="ltr">
                  {t.login.orderTotal}
                </strong>
              </div>
              <div className="of-order-grid">
                <div>
                  <small>{t.login.orderProductLabel}</small>
                  <span>{t.login.orderProductValue}</span>
                </div>
                <div>
                  <small>{t.login.orderQtyLabel}</small>
                  <span>{t.login.orderQtyValue}</span>
                </div>
              </div>
              <div className="of-order-addr">
                <MapPin size={13} />
                <span>{t.login.orderAddr}</span>
              </div>
            </div>

            <div className="of-float-card of-float-notify">
              <span className="of-float-square-icon soft">
                <Bell size={15} />
              </span>
              <div className="of-float-text-col">
                <span className="of-float-title">{t.login.notifyTitle}</span>
                <span className="of-float-sub">{t.login.notifySub}</span>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}
