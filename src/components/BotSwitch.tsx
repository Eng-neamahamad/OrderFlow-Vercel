import { useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { updateStore } from '../lib/api'
import { useStore } from '../store/StoreProvider'

/** Turn the store-wide auto-reply on or off (task 5.5). Shared by the sidebar, the banner and Settings. */
function useBotSwitch() {
  const { store, setStore } = useStore()
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function setEnabled(enabled: boolean) {
    if (!enabled && !window.confirm(t.botSwitch.confirmStop)) return
    setBusy(true)
    setError(null)
    try {
      setStore(await updateStore({ bot_enabled: enabled }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const suspended = Boolean(store?.suspended_at)
  return { enabled: (store?.bot_enabled ?? true) && !suspended, suspended, busy, error, setEnabled }
}

/** On/off switch with its state in words, so it reads without colour. */
export function BotSwitch({ className = '' }: { className?: string }) {
  const { t } = useI18n()
  const { enabled, suspended, busy, error, setEnabled } = useBotSwitch()
  return (
    <div className={`bot-switch ${enabled ? 'on' : 'off'} ${className}`}>
      <label>
        <input type="checkbox" role="switch" checked={enabled} disabled={busy || suspended}
          onChange={(e) => setEnabled(e.target.checked)} />
        <span>{t.botSwitch.label} <strong>{enabled ? t.botSwitch.on : t.botSwitch.off}</strong></span>
      </label>
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  )
}

/** Shown above every page while the auto-reply is off, so the owner doesn't forget. */
export function BotOffBanner() {
  const { t } = useI18n()
  const { enabled, suspended, busy, error, setEnabled } = useBotSwitch()
  if (enabled) return null
  if (suspended) {
    return (
      <div className="bot-off-banner suspended" role="status">
        <span>
          <strong>{t.botSwitch.suspendedTitle}</strong> {t.botSwitch.suspendedBody}
        </span>
      </div>
    )
  }
  return (
    <div className="bot-off-banner" role="status">
      <span>
        <strong>{t.botSwitch.offTitle}</strong> {t.botSwitch.offBody}
      </span>
      <button type="button" onClick={() => setEnabled(true)} disabled={busy}>{t.botSwitch.turnOn}</button>
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  )
}
