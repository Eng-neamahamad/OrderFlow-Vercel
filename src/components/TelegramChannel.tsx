import { type FormEvent, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import {
  ApiError,
  connectTelegramChannel,
  disconnectTelegramChannel,
  getTelegramChannel,
  type TelegramChannelStatus,
} from '../lib/api'

/** Connect the store's own Telegram bot so customers can order through it (task 1.13). */
export default function TelegramChannel() {
  const { t } = useI18n()
  const [status, setStatus] = useState<TelegramChannelStatus | null>(null)
  const [token, setToken] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getTelegramChannel().then(setStatus).catch((e) => setError(e instanceof ApiError ? e.message : t.common.shortError))
  }, [t.common.shortError])

  async function connect(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setStatus(await connectTelegramChannel(token.trim()))
      setToken('')
      setEditing(false)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.common.genericError)
    } finally {
      setBusy(false)
    }
  }

  async function disconnect() {
    if (!window.confirm(t.telegram.confirmDisconnect)) return
    setBusy(true)
    setError(null)
    try {
      setStatus(await disconnectTelegramChannel())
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
            <span className={`badge ${status.webhook_ok === false ? 'danger' : ''}`}>
              {status.webhook_ok === false ? t.telegram.problem : t.telegram.connected}
            </span>
            {status.bot_username && (
              <a href={`https://t.me/${status.bot_username}`} target="_blank" rel="noopener noreferrer">
                @{status.bot_username}
              </a>
            )}
          </p>
          {status.webhook_error && <p className="msg warn-msg">{status.webhook_error}</p>}
          {!editing && (
            <div className="row-actions">
              <button type="button" onClick={() => setEditing(true)} disabled={busy}>{t.telegram.reconnect}</button>
              <button type="button" className="link small danger" onClick={disconnect} disabled={busy}>{t.telegram.disconnect}</button>
            </div>
          )}
        </>
      )}

      {showForm && (
        <form className="stack" onSubmit={connect}>
          <p className="muted small">{t.telegram.instructions}</p>
          <label>
            {t.telegram.tokenLabel}
            <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)}
              placeholder="123456789:AA..." dir="ltr" />
          </label>
          <div className="row-actions">
            <button type="submit" disabled={busy || !token.trim()}>{busy ? t.common.saving : t.telegram.connectBtn}</button>
            {editing && <button type="button" className="link" onClick={() => setEditing(false)}>{t.common.cancel}</button>}
          </div>
        </form>
      )}
      {error && <p className="msg error">{error}</p>}
    </div>
  )
}
