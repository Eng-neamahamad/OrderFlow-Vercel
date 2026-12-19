import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import {
  listAdminAudit,
  listAdminStores,
  type AdminAuditEntry,
  type AdminStore,
} from '../lib/api'

/** Cross-store audit log for platform administrators. */
export default function AdminAuditPage() {
  const { t, lang, fmtDate } = useI18n()
  const [stores, setStores] = useState<AdminStore[]>([])
  const [storeId, setStoreId] = useState('')
  const [actor, setActor] = useState('')
  const [entries, setEntries] = useState<AdminAuditEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    listAdminStores().then(setStores).catch(() => {})
  }, [])

  const load = useCallback(async () => {
    try {
      setEntries(await listAdminAudit({ store_id: storeId, actor }))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [storeId, actor])

  useEffect(() => { load() }, [load])

  const arrow = lang === 'ar' ? ' ← ' : ' → '
  const show = (k: string, v: unknown) =>
    v === null || v === undefined ? '—' : k === 'status' ? (t.orderStatus[String(v) as keyof typeof t.orderStatus] ?? String(v)) : String(v)

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.adminAudit.title}</h1>
        <span className="spacer" />
        <button type="button" className="link" onClick={load}>{t.common.refresh}</button>
      </div>
      <p className="muted small">{t.adminAudit.subtitle}</p>

      <div className="filters">
        <select value={storeId} onChange={(e) => setStoreId(e.target.value)}>
          <option value="">{t.adminAudit.allStores}</option>
          {stores.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <select value={actor} onChange={(e) => setActor(e.target.value)}>
          <option value="">{t.adminAudit.allActors}</option>
          <option value="admin">{t.activity.actors.admin}</option>
          <option value="owner">{t.activity.actors.owner}</option>
          <option value="bot">{t.activity.actors.bot}</option>
          <option value="system">{t.activity.actors.system}</option>
        </select>
      </div>

      {error && <p className="msg error" role="alert">{error}</p>}
      {!entries ? <p className="muted">{t.common.loading}</p> : entries.length === 0 ? (
        <p className="muted">{t.adminAudit.empty}</p>
      ) : (
        <div className="table-wrap">
          <table className="orders">
            <thead>
              <tr>
                <th>{t.activity.colTime}</th>
                <th>{t.adminAudit.colStore}</th>
                <th>{t.activity.colWho}</th>
                <th>{t.activity.colAction}</th>
                <th>{t.activity.colDetails}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                const keys = Object.keys({ ...(e.before ?? {}), ...(e.after ?? {}) }).filter((k) => t.activity.fields[k])
                return (
                  <tr key={e.id}>
                    <td className="small">{fmtDate(e.created_at, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                    <td>{e.store_name}</td>
                    <td>
                      <span className={`badge ${e.actor === 'bot' ? 'muted-badge' : e.actor === 'admin' ? 'warn' : ''}`}>
                        {t.activity.actors[e.actor] ?? e.actor}
                      </span>
                    </td>
                    <td>{t.activity.actions[e.action] ?? e.action}</td>
                    <td>
                      {keys.length > 0 && (
                        <span className="small">
                          {keys.map((k) => (
                            <span key={k} className="audit-change">
                              {t.activity.fields[k]}: {e.before && k in e.before ? <>{show(k, e.before[k])}{arrow}</> : null}<strong>{show(k, e.after?.[k])}</strong>
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
