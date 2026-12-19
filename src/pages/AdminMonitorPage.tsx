import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import {
  listAdminEscalations,
  listAdminOrders,
  listAdminStores,
  type AdminEscalation,
  type AdminOrder,
  type AdminStore,
} from '../lib/api'

/** Cross-store monitor for recent orders and customer escalations. */
export default function AdminMonitorPage() {
  const { t, fmtDate, fmtNumber } = useI18n()
  const [tab, setTab] = useState<'orders' | 'escalations'>('orders')
  const [stores, setStores] = useState<AdminStore[]>([])
  const [storeId, setStoreId] = useState('')
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [orders, setOrders] = useState<AdminOrder[] | null>(null)
  const [escalations, setEscalations] = useState<AdminEscalation[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    listAdminStores().then(setStores).catch(() => {})
  }, [])

  const load = useCallback(async () => {
    try {
      if (tab === 'orders') {
        setOrders(await listAdminOrders({ store_id: storeId, status, q }))
      } else {
        setEscalations(await listAdminEscalations({ store_id: storeId, status }))
      }
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [tab, storeId, status, q])

  useEffect(() => { load() }, [load])

  const channelLabel = (ch: string) =>
    ch === 'whatsapp' ? t.channels.whatsapp : ch === 'telegram' ? t.channels.telegram : ch === 'web' ? t.channels.webShort : ch

  const dateOpts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.adminMonitor.title}</h1>
        <span className="spacer" />
        <button type="button" className="link" onClick={load}>{t.common.refresh}</button>
      </div>
      <p className="muted small">{t.adminMonitor.subtitle}</p>

      <div className="tabs">
        <button
          type="button"
          className={tab === 'orders' ? 'active' : ''}
          onClick={() => { setTab('orders'); setStatus('') }}
        >
          {t.adminMonitor.tabOrders}
        </button>
        <button
          type="button"
          className={tab === 'escalations' ? 'active' : ''}
          onClick={() => { setTab('escalations'); setStatus('') }}
        >
          {t.adminMonitor.tabEscalations}
        </button>
      </div>

      <div className="filters">
        <select value={storeId} onChange={(e) => setStoreId(e.target.value)}>
          <option value="">{t.adminMonitor.allStores}</option>
          {stores.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>

        {tab === 'orders' ? (
          <>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{t.adminMonitor.allStatuses}</option>
              {Object.entries(t.orderStatus).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <input
              type="search"
              placeholder={t.adminMonitor.searchPlaceholder}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </>
        ) : (
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t.adminMonitor.allStatuses}</option>
            <option value="open">{t.adminMonitor.escOpen}</option>
            <option value="answered">{t.adminMonitor.escAnswered}</option>
          </select>
        )}
      </div>

      {error && <p className="msg error" role="alert">{error}</p>}

      {tab === 'orders' && (
        !orders ? <p className="muted">{t.common.loading}</p> : orders.length === 0 ? (
          <p className="muted">{t.adminMonitor.emptyOrders}</p>
        ) : (
          <div className="table-wrap">
            <table className="orders">
              <thead>
                <tr>
                  <th>{t.adminMonitor.colOrder}</th>
                  <th>{t.adminMonitor.colStore}</th>
                  <th>{t.adminMonitor.colCustomer}</th>
                  <th>{t.adminMonitor.colChannel}</th>
                  <th>{t.adminMonitor.colItems}</th>
                  <th>{t.adminMonitor.colTotal}</th>
                  <th>{t.adminMonitor.colStatus}</th>
                  <th>{t.adminMonitor.colDate}</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td dir="ltr">#{o.order_number}</td>
                    <td>{o.store_name}</td>
                    <td>
                      {o.customer_name || '—'}
                      {o.customer_phone && <div className="muted small" dir="ltr">{o.customer_phone}</div>}
                    </td>
                    <td>{channelLabel(o.channel)}</td>
                    <td>{fmtNumber(o.items_count)}</td>
                    <td>{fmtNumber(o.total)} {o.currency}</td>
                    <td><span className={`badge status-${o.status}`}>{t.orderStatus[o.status] ?? o.status}</span></td>
                    <td className="small">{fmtDate(o.created_at, dateOpts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {tab === 'escalations' && (
        !escalations ? <p className="muted">{t.common.loading}</p> : escalations.length === 0 ? (
          <p className="muted">{t.adminMonitor.emptyEsc}</p>
        ) : (
          <div className="table-wrap">
            <table className="orders">
              <thead>
                <tr>
                  <th>{t.adminMonitor.colStore}</th>
                  <th>{t.adminMonitor.colCustomer}</th>
                  <th>{t.adminMonitor.colChannel}</th>
                  <th>{t.adminMonitor.colQuestion}</th>
                  <th>{t.adminMonitor.colAnswer}</th>
                  <th>{t.adminMonitor.colStatus}</th>
                  <th>{t.adminMonitor.colDate}</th>
                </tr>
              </thead>
              <tbody>
                {escalations.map((e) => (
                  <tr key={e.id}>
                    <td>{e.store_name}</td>
                    <td>
                      {e.customer_name || '—'}
                      {e.customer_phone && <div className="muted small" dir="ltr">{e.customer_phone}</div>}
                    </td>
                    <td>{channelLabel(e.channel)}</td>
                    <td className="wrap">
                      <div>{e.question}</div>
                      {e.rule && <div className="muted small">{e.rule}</div>}
                    </td>
                    <td className="wrap">{e.owner_answer || <span className="muted">—</span>}</td>
                    <td>
                      <span className={`badge ${e.status === 'open' ? 'warn' : ''}`}>
                        {e.status === 'open' ? t.adminMonitor.escOpen : t.adminMonitor.escAnswered}
                      </span>
                    </td>
                    <td className="small">{fmtDate(e.created_at, dateOpts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </section>
  )
}
