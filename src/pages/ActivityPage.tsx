import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { listAudit, type AuditEntry } from '../lib/api'

function Details({ e }: { e: AuditEntry }) {
  const { t, lang } = useI18n()
  const arrow = lang === 'ar' ? ' ← ' : ' → '
  const show = (k: string, v: unknown) =>
    v === null || v === undefined ? '—' : k === 'status' ? (t.orderStatus[String(v) as keyof typeof t.orderStatus] ?? String(v)) : String(v)
  const keys = Object.keys({ ...(e.before ?? {}), ...(e.after ?? {}) }).filter((k) => t.activity.fields[k])
  if (keys.length === 0) return null
  return (
    <span className="small">
      {keys.map((k) => (
        <span key={k} className="audit-change">
          {t.activity.fields[k]}: {e.before && k in e.before ? <>{show(k, e.before[k])}{arrow}</> : null}<strong>{show(k, e.after?.[k])}</strong>
        </span>
      ))}
    </span>
  )
}

/** Audit log (task 3.14): who changed what and when, newest first. Read only. */
export default function ActivityPage() {
  const { t, fmtDate } = useI18n()
  const [entries, setEntries] = useState<AuditEntry[] | null>(null)
  const [actor, setActor] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setEntries(await listAudit(actor))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [actor])

  useEffect(() => { load() }, [load])

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.activity.title}</h1>
        <span className="spacer" />
        <button type="button" className="link" onClick={load}>{t.common.refresh}</button>
      </div>
      <p className="muted small">{t.activity.subtitle}</p>
      <div className="filters">
        <select aria-label={t.activity.actorAria} value={actor} onChange={(e) => setActor(e.target.value)}>
          <option value="">{t.common.all}</option>
          <option value="owner">{t.activity.actors.owner}</option>
          <option value="bot">{t.activity.actors.bot}</option>
        </select>
      </div>
      {error && <p className="msg error" role="alert">{error}</p>}
      {!entries ? <p className="muted">{t.common.loading}</p> : entries.length === 0 ? (
        <p className="muted">{t.activity.empty}</p>
      ) : (
        <div className="table-wrap">
          <table className="orders">
            <thead>
              <tr>
                <th>{t.activity.colTime}</th>
                <th>{t.activity.colWho}</th>
                <th>{t.activity.colAction}</th>
                <th>{t.activity.colDetails}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="small">{fmtDate(e.created_at, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td><span className={`badge ${e.actor === 'bot' ? 'muted-badge' : ''}`}>{t.activity.actors[e.actor]}</span></td>
                  <td>{t.activity.actions[e.action] ?? e.action}</td>
                  <td><Details e={e} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
