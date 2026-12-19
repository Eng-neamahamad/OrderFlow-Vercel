import { type FormEvent, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import {
  ApiError, cancelWhatsAppRequest, createWhatsAppRequest, getWhatsAppRequest, type WhatsAppRequest as Request,
} from '../lib/api'

/** Step-by-step guide and request form: the platform admin connects the number (task 5.4). */
export default function WhatsAppRequest({ onConnected }: { onConnected: () => void }) {
  const { t, fmtDate } = useI18n()
  const [request, setRequest] = useState<Request | null | undefined>(undefined)
  const [phone, setPhone] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getWhatsAppRequest()
      .then((r) => {
        setRequest(r)
        if (r?.status === 'connected') onConnected()
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : t.common.shortError))
  }, [onConnected, t.common.shortError])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setRequest(await createWhatsAppRequest({ phone, display_name: displayName.trim(), confirm_not_on_app: confirmed }))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.common.genericError)
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (!window.confirm(t.whatsappReq.confirmCancel)) return
    setBusy(true)
    try {
      await cancelWhatsAppRequest()
      setRequest(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.common.genericError)
    } finally {
      setBusy(false)
    }
  }

  if (request === undefined) return error ? <p className="msg error">{error}</p> : <p className="muted">{t.common.loading}</p>

  if (request?.status === 'pending') {
    const formattedDate = fmtDate(request.created_at, { day: 'numeric', month: 'long' })
    return (
      <div className="stack">
        <p className="msg warn-msg">
          {t.whatsappReq.pendingMsg(request.phone, formattedDate)}
        </p>
        <ol className="small steps">
          <li className="done">{t.whatsappReq.step1Done}</li>
          <li>{t.whatsappReq.step2}</li>
          <li>{t.whatsappReq.step3}</li>
          <li>{t.whatsappReq.step4}</li>
        </ol>
        <div className="row-actions">
          <button type="button" className="link small danger" onClick={cancel} disabled={busy}>{t.whatsappReq.cancelReq}</button>
        </div>
        {error && <p className="msg error" role="alert">{error}</p>}
      </div>
    )
  }

  return (
    <div className="stack">
      {request?.status === 'rejected' && (
        <p className="msg error">{t.whatsappReq.rejectedMsg(request.reject_reason ?? '')}</p>
      )}
      <details className="guide" open={!request}>
        <summary>{t.whatsappReq.guideSummary}</summary>
        <ol className="small steps">
          <li><strong>{t.whatsappReq.guide1Title}</strong> {t.whatsappReq.guide1Body}</li>
          <li><strong>{t.whatsappReq.guide2Title}</strong> {t.whatsappReq.guide2Body}</li>
          <li><strong>{t.whatsappReq.guide3Title}</strong> {t.whatsappReq.guide3Body}</li>
          <li><strong>{t.whatsappReq.guide4Title}</strong> {t.whatsappReq.guide4Body}</li>
          <li><strong>{t.whatsappReq.guide5Title}</strong> {t.whatsappReq.guide5Body}</li>
          <li><strong>{t.whatsappReq.guide6Title}</strong> {t.whatsappReq.guide6Body}</li>
        </ol>
      </details>

      <form className="stack" onSubmit={submit}>
        <label>
          {t.whatsappReq.phoneLabel}
          <input dir="ltr" type="tel" required minLength={6} maxLength={25} placeholder="0599 123 456"
            value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label>
          {t.whatsappReq.displayNameLabel}
          <input required minLength={2} maxLength={100} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} required />
          {t.whatsappReq.confirmNotOnApp}
        </label>
        {error && <p className="msg error" role="alert">{error}</p>}
        <div className="row-actions">
          <button type="submit" disabled={busy}>{busy ? t.common.saving : t.whatsappReq.submitBtn}</button>
        </div>
      </form>
    </div>
  )
}
