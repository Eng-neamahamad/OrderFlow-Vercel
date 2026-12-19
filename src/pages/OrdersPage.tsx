import { useCallback, useEffect, useState } from 'react'
import IncompleteOrders from '../components/IncompleteOrders'
import { useI18n } from '../i18n/I18nProvider'
import { listOrders, updateOrderStatus, type Order, type OrderFilters, type OrderStatus } from '../lib/api'
import { isClosedWithoutSale, ORDER_STATUS_CLS } from '../lib/orderStatus'
import { useStore } from '../store/StoreProvider'

const REFRESH_MS = 10_000
const STATUS_KEYS: OrderStatus[] = ['new', 'in_progress', 'shipped', 'delivered', 'cancelled', 'returned']

export default function OrdersPage() {
  const { store } = useStore()
  const { t, fmtDate, fmtVariant } = useI18n()
  const [orders, setOrders] = useState<Order[] | null>(null)
  const [filters, setFilters] = useState<OrderFilters>({ status: '', from: '', to: '', q: '' })
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setOrders(await listOrders(filters))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [filters])

  useEffect(() => {
    load()
    const timer = window.setInterval(() => { if (!document.hidden) load() }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load])

  useEffect(() => {
    const tmr = window.setTimeout(() => setFilters((f) => ({ ...f, q: query.trim() })), 300)
    return () => window.clearTimeout(tmr)
  }, [query])

  async function move(o: Order, next: OrderStatus) {
    if (next === 'cancelled' && !window.confirm(t.orders.confirmCancel(o.order_number))) return
    if (next === 'returned' && !window.confirm(t.orders.confirmReturn(o.order_number))) return
    setActionError(null)
    setBusyId(o.id)
    try {
      const updated = await updateOrderStatus(o.id, next)
      setOrders((list) => list?.map((x) => (x.id === updated.id ? updated : x)) ?? null)
    } catch (e) {
      setActionError((e as Error).message)
    } finally {
      setBusyId(null)
    }
  }

  function itemLabel(i: Order['items'][number]) {
    const v = fmtVariant(i.variant_name)
    return v && i.variant_name !== 'الافتراضي' ? `${i.product_name} (${v})` : i.product_name
  }

  const set = (patch: Partial<OrderFilters>) => setFilters((f) => ({ ...f, ...patch }))
  const currency = store?.currency ?? ''
  const filtered = Boolean(filters.status || filters.from || filters.to || filters.q)

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.orders.title}</h1>
        <span className="spacer" />
        <button type="button" className="link" onClick={load}>{t.common.refresh}</button>
      </div>

      <div className="filters">
        <input type="search" placeholder={t.orders.searchPlaceholder} aria-label={t.orders.searchAria}
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label={t.orders.statusAria} value={filters.status} onChange={(e) => set({ status: e.target.value as OrderStatus | '' })}>
          <option value="">{t.orders.allStatuses}</option>
          {STATUS_KEYS.map((k) => <option key={k} value={k}>{t.orderStatus[k]}</option>)}
        </select>
        <label className="inline-label">{t.orders.from} <input type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} /></label>
        <label className="inline-label">{t.orders.to} <input type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} /></label>
        {filtered && (
          <button type="button" className="link" onClick={() => { setQuery(''); setFilters({ status: '', from: '', to: '', q: '' }) }}>
            {t.orders.clearFilters}
          </button>
        )}
      </div>

      <IncompleteOrders />

      {error && <p className="msg error" role="alert">{error}</p>}
      {actionError && <p className="msg error" role="alert">{actionError}</p>}

      {!orders ? (
        <p className="muted">{t.common.loading}</p>
      ) : orders.length === 0 ? (
        <p className="muted">{filtered ? t.orders.emptyFiltered : t.orders.emptyAll}</p>
      ) : (
        <div className="table-wrap">
          <table className="orders">
            <thead>
              <tr>
                <th>#</th>
                <th>{t.orders.colCustomer}</th>
                <th>{t.orders.colItems}</th>
                <th>{t.orders.colTotal(currency)}</th>
                <th>{t.orders.colAddress}</th>
                <th>{t.orders.colStatus}</th>
                <th>{t.orders.colDate}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className={isClosedWithoutSale(o.status) ? 'inactive' : undefined}>
                  <td>
                    <strong>#{o.order_number}</strong>
                    {o.duplicate_of_number && (
                      <div>
                        <span className="badge warn" title={t.orders.duplicateTitle(o.duplicate_of_number)}>
                          {t.orders.duplicateBadge(o.duplicate_of_number)}
                        </span>
                      </div>
                    )}
                  </td>
                  <td>
                    {o.customer_name ?? <span className="muted">{t.common.noName}</span>}
                    {o.customer_phone && <div className="muted small" dir="ltr">{o.customer_phone}</div>}
                  </td>
                  <td>
                    <ul className="items">
                      {o.items.map((i, n) => (
                        <li key={n}>{itemLabel(i)} × {i.quantity}{i.notes && <span className="muted small"> ({i.notes})</span>}</li>
                      ))}
                    </ul>
                  </td>
                  <td>
                    <strong>{o.total}</strong>
                    <div className="muted small">{Number(o.delivery_fee) === 0 ? t.orders.deliveryFree : t.orders.deliveryFee(o.delivery_fee)}</div>
                  </td>
                  <td className="wrap">
                    {o.zone_name && <strong>{o.zone_name}</strong>}
                    {o.delivery_address && <div className="small">{o.delivery_address}</div>}
                  </td>
                  <td><span className={`badge ${ORDER_STATUS_CLS[o.status]}`}>{t.orderStatus[o.status]}</span></td>
                  <td className="small">{fmtDate(o.created_at, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td>
                    <div className="row-actions">
                      {o.allowed_next.map((next) => (
                        <button key={next} type="button" disabled={busyId === o.id}
                          className={`link small${isClosedWithoutSale(next) ? ' danger' : ''}`}
                          onClick={() => move(o, next)}>
                          {t.orderAction[next]}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
