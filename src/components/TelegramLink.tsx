import { useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import {
  ApiError,
  createTelegramLink,
  getTelegramStatus,
  sendTelegramTest,
  unlinkTelegram,
  verifyTelegramLink,
  type TelegramStatus,
} from '../lib/api'

/** Link the owner's Telegram so escalated conversations reach them (task 1.11). */
export default function TelegramLink() {
  const { t } = useI18n()
  const [status, setStatus] = useState<TelegramStatus | null>(null)
  const [linkUrl, setLinkUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  useEffect(() => {
    getTelegramStatus().then(setStatus).catch((e) => setError(e instanceof ApiError ? e.message : t.common.shortError))
  }, [t.common.shortError])

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    setInfo(null)
    try {
      await action()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.common.genericError)
    } finally {
      setBusy(false)
    }
  }

  const start = () =>
    run(async () => {
      const { url } = await createTelegramLink()
      setLinkUrl(url)
      window.open(url, '_blank', 'noopener')
    })

  const verify = () =>
    run(async () => {
      setStatus(await verifyTelegramLink())
      setLinkUrl(null)
      setInfo(t.telegramLink.linkedInfo)
    })

  const test = () =>
    run(async () => {
      await sendTelegramTest()
      setInfo(t.telegramLink.testInfo)
    })

  const unlink = () =>
    run(async () => {
      if (!window.confirm(t.telegramLink.confirmUnlink)) return
      setStatus(await unlinkTelegram())
    })

  if (!status) return error ? <p className="msg error">{error}</p> : <p className="muted">{t.common.loading}</p>

  return (
    <div className="stack">
      {!status.available ? (
        <p className="msg warn-msg">{t.telegramLink.notAvailable}</p>
      ) : status.linked ? (
        <>
          <p className="row">
            <span className="badge">{t.telegramLink.connected}</span>
            <span className="muted small">{t.telegramLink.connectedHint}</span>
          </p>
          <div className="row-actions">
            <button type="button" onClick={test} disabled={busy}>{t.telegramLink.sendTest}</button>
            <button type="button" className="link small danger" onClick={unlink} disabled={busy}>{t.telegramLink.unlink}</button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">{t.telegramLink.instructions}</p>
          <div className="row-actions">
            <button type="button" onClick={start} disabled={busy}>{t.telegramLink.linkBtn}</button>
            {linkUrl && (
              <button type="button" onClick={verify} disabled={busy}>{t.telegramLink.verifyBtn}</button>
            )}
          </div>
          {linkUrl && (
            <p className="muted small">
              {t.telegramLink.fallbackPrefix}<a href={linkUrl} target="_blank" rel="noopener noreferrer">{t.telegramLink.openLink}</a>{t.telegramLink.fallbackSuffix}
            </p>
          )}
        </>
      )}
      {error && <p className="msg error">{error}</p>}
      {info && <p className="msg info">{info}</p>}
    </div>
  )
}
