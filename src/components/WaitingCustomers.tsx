import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { listWaiting, notifyWaiting, type WaitingVariant } from '../lib/api'

/** Customers who asked the bot to tell them when a sold-out item is back (task 3.12). */
export default function WaitingCustomers({ reloadKey }: { reloadKey: number }) {
  const { t, lang } = useI18n()
  const [items, setItems] = useState<WaitingVariant[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)

  const label = (w: WaitingVariant) =>
    !w.variant_name || w.variant_name === 'الافتراضي' ? w.product_name : `${w.product_name} (${w.variant_name})`

  const load = useCallback(async () => {
    try {
      setItems(await listWaiting())
    } catch (e) {
      setMessage({ kind: 'error', text: (e as Error).message })
    }
  }, [])

  useEffect(() => { load() }, [load, reloadKey])

  async function notify(w: WaitingVariant) {
    if (!window.confirm(t.waiting.confirmNotify(w.waiting, label(w)))) return
    setBusy(w.variant_id)
    setMessage(null)
    try {
      const r = await notifyWaiting(w.variant_id)
      setMessage({
        kind: r.failed ? 'error' : 'info',
        text: r.failed ? t.waiting.partialNotify(r.sent, r.failed) : t.waiting.sentAll(r.sent),
      })
      await load()
    } catch (e) {
      setMessage({ kind: 'error', text: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }

  if (!items || items.length === 0) return null
  const sep = lang === 'ar' ? '، ' : ', '

  return (
    <div className="card wide alert-panel">
      <h2>{t.waiting.title(items.reduce((n, w) => n + w.waiting, 0))}</h2>
      <p className="muted small">{t.waiting.subtitle}</p>
      {message && <p className={`msg ${message.kind}`} role={message.kind === 'error' ? 'alert' : undefined}>{message.text}</p>}
      <ul className="plain-list">
        {items.map((w) => (
          <li key={w.variant_id}>
            <strong>{label(w)}</strong>
            <span className="badge muted-badge">{t.waiting.waitingBadge(w.waiting)}</span>
            <span className="muted small">{w.customer_names.slice(0, 3).join(sep)}{w.customer_names.length > 3 ? ' ...' : ''}</span>
            <span className="spacer" />
            {w.stock_quantity > 0 ? (
              <button type="button" className="small" disabled={busy === w.variant_id} onClick={() => notify(w)}>
                {busy === w.variant_id ? t.common.saving : t.waiting.notifyBtn(w.stock_quantity)}
              </button>
            ) : (
              <span className="muted small">{t.waiting.stillOut}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
