import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import {
  ApiError,
  connectWhatsAppChannel,
  disconnectWhatsAppChannel,
  getWhatsAppChannel,
  type WhatsAppChannelStatus,
} from '../lib/api'
import WhatsAppRequest from './WhatsAppRequest'

/** The store's WhatsApp number over the official Cloud API.
 * Owners ask the platform admin to connect it (5.4); the manual form (5.1) stays for developers. */
export default function WhatsAppChannel() {
  const { t } = useI18n()
  const [status, setStatus] = useState<WhatsAppChannelStatus | null>(null)
  const [phoneNumberId, setPhoneNumberId] = useState('')
  const [token, setToken] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadStatus = useCallback(() => {
    getWhatsAppChannel().then(setStatus).catch((e) => setError(e instanceof ApiError ? e.message : t.common.shortError))
  }, [t.common.shortError])

  useEffect(loadStatus, [loadStatus])

  async function connect(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setStatus(await connectWhatsAppChannel(phoneNumberId.trim(), token.trim()))
      setToken('')
      setEditing(false)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.common.genericError)
    } finally {
      setBusy(false)
    }
  }

  async function disconnect() {
    if (!window.confirm(t.whatsapp.confirmDisconnect)) return
    setBusy(true)
    setError(null)
    try {
      setStatus(await disconnectWhatsAppChannel())
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.common.genericError)
    } finally {
      setBusy(false)
    }
  }

  if (!status) return error ? <p className="msg error">{error}</p> : <p className="muted">{t.common.loading}</p>

  const showForm = !status.connected || editing

  return (
    <div className="stack">
      {status.connected && (
        <>
          <p className="row">
            <span className="badge">{t.whatsapp.connected}</span>
            <span dir="ltr">{status.display_phone_number}</span>
            {status.verified_name && <span className="muted small">({status.verified_name})</span>}
          </p>
          {!editing && (
            <div className="row-actions">
              <button type="button" onClick={() => setEditing(true)} disabled={busy}>{t.whatsapp.reconnect}</button>
              <button type="button" className="link small danger" onClick={disconnect} disabled={busy}>{t.whatsapp.disconnect}</button>
            </div>
          )}
        </>
      )}

      {!status.connected && <WhatsAppRequest onConnected={loadStatus} />}

      <details className="guide">
        <summary>{t.whatsapp.devSummary}</summary>
        <div className="stack">
          {!status.webhook_ready && (
            <p className="msg warn-msg">{t.whatsapp.webhookNotReady}</p>
          )}
          <p className="muted small">
            {t.whatsapp.webhookUrlLabel}{' '}
            <code dir="ltr">{status.webhook_url}</code>
          </p>

          {showForm && (
            <form className="stack" onSubmit={connect}>
              <p className="muted small">{t.whatsapp.devInstructions}</p>
              <label>
                Phone Number ID
                <input dir="ltr" required inputMode="numeric" pattern="\d{6,25}" value={phoneNumberId}
                  onChange={(e) => setPhoneNumberId(e.target.value)} />
              </label>
              <label>
                Access Token
                <input type="password" dir="ltr" required minLength={20} autoComplete="off" value={token}
                  onChange={(e) => setToken(e.target.value)} />
              </label>
              {error && <p className="msg error" role="alert">{error}</p>}
              <div className="row-actions">
                <button type="submit" disabled={busy}>{busy ? t.common.saving : t.whatsapp.connectBtn}</button>
                {editing && <button type="button" className="link small" onClick={() => setEditing(false)}>{t.common.cancel}</button>}
              </div>
            </form>
          )}
        </div>
      </details>
      {!showForm && error && <p className="msg error" role="alert">{error}</p>}
    </div>
  )
}
