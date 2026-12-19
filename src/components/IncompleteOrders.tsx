import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useI18n } from '../i18n/I18nProvider'
import { listIncompleteOrders, type StalledDraft } from '../lib/api'

const REFRESH_MS = 60_000

/**
 * Orders a customer started and left (task 3.5): the draft has items but was never confirmed,
 * and the customer has been quiet for over 2 hours. Hidden when there are none.
 */
export default function IncompleteOrders() {
  const { t, fmtDate } = useI18n()
  const [drafts, setDrafts] = useState<StalledDraft[]>([])
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setDrafts(await listIncompleteOrders())
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    load()
    const timer = window.setInterval(load, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load])

  if (error) return <p className="msg error">{error}</p>
  if (drafts.length === 0) return null

  return (
    <details className="card wide incomplete-orders">
      <summary>
        <strong>{t.incomplete.heading(drafts.length)}</strong>
        <span className="muted small">{t.incomplete.sub}</span>
      </summary>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t.incomplete.colCustomer}</th>
              <th>{t.incomplete.colProducts}</th>
              <th>{t.incomplete.colMissing}</th>
              <th>{t.incomplete.colLastMsg}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {drafts.map((d) => (
              <tr key={d.conversation_id}>
                <td>
                  {d.customer_name ?? <span className="muted">{t.common.noName}</span>}
                  {d.customer_phone && <div className="muted small" dir="ltr">{d.customer_phone}</div>}
                </td>
                <td>{d.items.map((i) => <div key={i}>{i}</div>)}</td>
                <td>{d.missing.join(t.incomplete.listSep)}</td>
                <td className="small">{fmtDate(d.last_message_at, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</td>
                <td><Link to={`/conversations/${d.conversation_id}`}>{t.incomplete.openChat}</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
