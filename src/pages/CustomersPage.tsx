import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useI18n } from '../i18n/I18nProvider'
import { getCustomer, listCustomers, type CustomerDetail, type CustomerSummary } from '../lib/api'
import { isClosedWithoutSale, ORDER_STATUS_CLS } from '../lib/orderStatus'
import { useStore } from '../store/StoreProvider'

function lastActive(c: CustomerSummary): string | null {
  const times = [c.last_order_at, c.last_message_at].filter(Boolean) as string[]
  return times.length ? times.sort().at(-1)! : null
}

function Channels({ list }: { list: string[] }) {
  const { t } = useI18n()
  const label = (ch: string) =>
    ch === 'telegram' ? t.channels.telegram : ch === 'whatsapp' ? t.channels.whatsapp : ch === 'web' ? t.channels.simulator : ch
  return <>{list.map((ch) => <span key={ch} className="badge muted-badge">{label(ch)}</span>)}</>
}

/** Customers (task 3.9): one row per person; the same phone on two channels is one customer. */
export default function CustomersPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { store } = useStore()
  const { t, fmtDate } = useI18n()
  const currency = store?.currency ?? ''
  const [customers, setCustomers] = useState<CustomerSummary[] | null>(null)
  const [query, setQuery] = useState('')
  const [q, setQ] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setCustomers(await listCustomers(q))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [q])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    const tmr = window.setTimeout(() => setQ(query.trim()), 300)
    return () => window.clearTimeout(tmr)
  }, [query])

  const formatShortDate = (iso: string | null) => (iso ? fmtDate(iso, { dateStyle: 'medium' }) : '—')

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.customers.title}</h1>
        <span className="spacer" />
        <button type="button" className="link" onClick={load}>{t.common.refresh}</button>
      </div>
      <p className="muted small">{t.customers.subtitle}</p>

      {id && <CustomerCard id={id} currency={currency} onClose={() => navigate('/customers')} />}

      <div className="filters">
        <input type="search" placeholder={t.customers.searchPlaceholder} aria-label={t.customers.searchAria}
          value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>

      {error && <p className="msg error" role="alert">{error}</p>}

      {!customers ? (
        <p className="muted">{t.common.loading}</p>
      ) : customers.length === 0 ? (
        <p className="muted">{q ? t.customers.emptySearch : t.customers.emptyAll}</p>
      ) : (
        <div className="table-wrap">
          <table className="orders">
            <thead>
              <tr>
                <th>{t.customers.colCustomer}</th>
                <th>{t.customers.colChannels}</th>
                <th>{t.customers.colOrders}</th>
                <th>{t.customers.colTotal(currency)}</th>
                <th>{t.customers.colLastOrder}</th>
                <th>{t.customers.colLastActive}</th>
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => (
                <tr key={c.id} className={`clickable${c.id === id ? ' selected' : ''}`}
                  onClick={() => navigate(`/customers/${c.id}`)}>
                  <td>
                    <Link to={`/customers/${c.id}`} onClick={(e) => e.stopPropagation()}>
                      {c.name ?? <span className="muted">{t.common.noName}</span>}
                    </Link>
                    {c.phone && <div className="muted small" dir="ltr">{c.phone}</div>}
                  </td>
                  <td><Channels list={c.channels} /></td>
                  <td>{c.orders_count}</td>
                  <td><strong>{c.total_spent}</strong></td>
                  <td className="small">{formatShortDate(c.last_order_at)}</td>
                  <td className="small">{formatShortDate(lastActive(c))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function CustomerCard({ id, currency, onClose }: { id: string; currency: string; onClose: () => void }) {
  const { t, fmtDate } = useI18n()
  const [c, setC] = useState<CustomerDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const top = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setC(null)
    setError(null)
    getCustomer(id).then((d) => live && setC(d)).catch((e) => live && setError((e as Error).message))
    return () => { live = false }
  }, [id])

  if (error) return <p ref={top} className="msg error" role="alert">{error}</p>
  if (!c) return <div ref={top} className="card customer-card"><p className="muted">{t.common.loading}</p></div>

  const channelLabel = (ch: string) =>
    ch === 'telegram' ? t.channels.telegram : ch === 'whatsapp' ? t.channels.whatsapp : ch === 'web' ? t.channels.simulator : ch

  return (
    <div ref={top} className="card customer-card">
      <div className="row">
        <h2>{c.name ?? t.common.noName}</h2>
        <Channels list={c.channels} />
        <span className="spacer" />
        <button type="button" className="link" onClick={onClose}>{t.common.close}</button>
      </div>

      <div className="stats">
        <div className="stat"><span className="value">{c.orders_count}</span><span className="label">{t.common.ordersUnit}</span></div>
        <div className="stat"><span className="value">{c.total_spent}</span><span className="label">{t.customers.totalLabel(currency)}</span></div>
        <div className="stat"><span className="value small-value">{fmtDate(c.first_seen_at, { dateStyle: 'medium' })}</span><span className="label">{t.customers.firstSeen}</span></div>
      </div>

      <dl className="facts">
        <dt>{t.customers.phone}</dt><dd dir="ltr">{c.phone ?? '—'}</dd>
        <dt>{t.customers.address}</dt><dd>{c.address ?? '—'}</dd>
      </dl>

      <h3>{t.customers.ordersHeading}</h3>
      {c.orders.length === 0 ? <p className="muted small">{t.customers.noOrders}</p> : (
        <ul className="plain-list">
          {c.orders.map((o) => (
            <li key={o.id} className={isClosedWithoutSale(o.status) ? 'inactive' : undefined}>
              <strong>#{o.order_number}</strong>
              <span className={`badge ${ORDER_STATUS_CLS[o.status]}`}>{t.orderStatus[o.status]}</span>
              <span>{o.total} {currency}</span>
              <span className="muted small">{t.customers.itemCount(o.items_count)} · {fmtDate(o.created_at, { dateStyle: 'medium', timeStyle: 'short' })}</span>
            </li>
          ))}
        </ul>
      )}

      <h3>{t.customers.conversationsHeading}</h3>
      {c.conversations.length === 0 ? <p className="muted small">{t.customers.noConversations}</p> : (
        <ul className="plain-list">
          {c.conversations.map((v) => (
            <li key={v.id}>
              <Link to={`/conversations/${v.id}`}>{channelLabel(v.channel)}</Link>
              <span className="badge muted-badge">{t.customers.convStatus[v.status] ?? v.status}</span>
              <span className="muted small">{t.customers.lastMessageAt(fmtDate(v.last_message_at, { dateStyle: 'medium', timeStyle: 'short' }))}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
