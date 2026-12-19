import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import LanguageToggle from '../components/LanguageToggle'
import { getT, useI18n } from '../i18n/I18nProvider'

const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? ''
const REFRESH_MS = 60_000

type Tracked = {
  store_name: string
  currency: string
  order_number: number
  status: 'new' | 'in_progress' | 'shipped' | 'delivered' | 'cancelled' | 'returned'
  steps: string[]
  zone_name: string | null
  delivery_fee: string
  total: string
  items: { product_name: string; variant_name: string | null; quantity: number }[]
  created_at: string
  updated_at: string
}

/** Public order tracking (task 3.6): no login, the random token in the link is the only key. */
export default function TrackPage() {
  const { token = '' } = useParams()
  const { t, fmtNumber, fmtDate, fmtVariant } = useI18n()
  const [order, setOrder] = useState<Tracked | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    document.title = t.pageTitleTrack
  }, [t.pageTitleTrack])

  useEffect(() => {
    let alive = true
    const load = async () => {
      const curT = getT()
      try {
        const res = await fetch(`${BASE_URL}/api/track/${encodeURIComponent(token)}`)
        if (!res.ok) throw new Error(res.status === 404 || res.status === 422 ? curT.track.notFound : curT.track.serverError)
        const data = (await res.json()) as Tracked
        if (alive) { setOrder(data); setError(null) }
      } catch (e) {
        if (alive) setError(e instanceof TypeError ? curT.track.networkError : (e as Error).message)
      }
    }
    load()
    const timer = window.setInterval(load, REFRESH_MS)
    return () => { alive = false; window.clearInterval(timer) }
  }, [token])

  if (error) {
    return (
      <main className="track-page">
        <LanguageToggle variant="floating" />
        <p className="msg error" role="alert">{error}</p>
      </main>
    )
  }
  if (!order) {
    return (
      <main className="track-page">
        <LanguageToggle variant="floating" />
        <p className="muted">{t.common.loading}</p>
      </main>
    )
  }

  const current = order.steps.indexOf(order.status)
  const finished = order.status === 'delivered'
  const money = (v: string) => `${fmtNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${order.currency}`
  const dateOpts: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }

  return (
    <main className="track-page">
      <LanguageToggle variant="floating" />
      <div className="card track-card">
        <p className="muted small">{order.store_name}</p>
        <h1>{t.track.orderTitle(order.order_number)}</h1>

        {order.status === 'cancelled' ? (
          <p className="msg error">{t.track.cancelledMsg}</p>
        ) : order.status === 'returned' ? (
          <p className="msg info">{t.track.returnedMsg}</p>
        ) : (
          <ol className="track-steps" aria-label={t.track.statusAria}>
            {order.steps.map((s, i) => (
              <li key={s} className={i < current || finished ? 'done' : i === current ? 'current' : ''} aria-current={i === current ? 'step' : undefined}>
                {t.track.steps[s] ?? s}
              </li>
            ))}
          </ol>
        )}
        <p className="muted small">{t.track.lastUpdate(fmtDate(order.updated_at, dateOpts))}</p>

        <h2>{t.track.itemsTitle}</h2>
        <ul className="track-items">
          {order.items.map((i, n) => {
            const vName = fmtVariant(i.variant_name)
            return <li key={n}>{i.product_name}{vName ? ` (${vName})` : ''} × {i.quantity}</li>
          })}
        </ul>
        <dl className="track-totals">
          <dt>{t.track.delivery}{order.zone_name ? ` (${order.zone_name})` : ''}</dt><dd>{money(order.delivery_fee)}</dd>
          <dt>{t.track.total}</dt><dd><strong>{money(order.total)}</strong></dd>
        </dl>
        <p className="muted small">{t.track.orderDate(fmtDate(order.created_at, dateOpts))}</p>
      </div>
    </main>
  )
}
