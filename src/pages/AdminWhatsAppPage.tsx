import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import {
  connectWhatsAppRequest,
  getAdminWhatsAppConfig,
  listAdminWhatsAppRequests,
  rejectWhatsAppRequest,
  type AdminWhatsAppConfig,
  type AdminWhatsAppRequest,
} from '../lib/api'

/** One open request: add the number in Meta, then paste its Phone Number ID here. */
function RequestCard({ req, onDone }: { req: AdminWhatsAppRequest; onDone: () => void }) {
  const { t, fmtDate } = useI18n()
  const [phoneNumberId, setPhoneNumberId] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await action()
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const createdStr = fmtDate(req.created_at, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

  return (
    <div className="card wide stack">
      <div>
        <h2>{req.store_name}</h2>
        <p className="muted small">
          {t.adminWhatsapp.metaLine(req.phone, req.display_name, createdStr)}
        </p>
      </div>
      <ol className="small steps">
        <li>{t.adminWhatsapp.step1}</li>
        <li>{t.adminWhatsapp.step2}</li>
        <li>{t.adminWhatsapp.step3}</li>
      </ol>
      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); run(() => connectWhatsAppRequest(req.id, phoneNumberId.trim())) }}>
        <label>
          Phone Number ID
          <input dir="ltr" inputMode="numeric" required pattern="\d{6,25}" value={phoneNumberId}
            onChange={(e) => setPhoneNumberId(e.target.value)} />
        </label>
        <button type="submit" disabled={busy}>{t.adminWhatsapp.connectBtn}</button>
      </form>
      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); run(() => rejectWhatsAppRequest(req.id, reason.trim())) }}>
        <label>
          {t.adminWhatsapp.rejectReasonLabel}
          <input required minLength={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <button type="submit" className="secondary" disabled={busy}>{t.adminWhatsapp.rejectBtn}</button>
      </form>
      {error && <p className="msg error" role="alert">{error}</p>}
    </div>
  )
}

/** WhatsApp connection requests from stores + Meta webhook callback config. */
export default function AdminWhatsAppPage() {
  const { t, fmtDate } = useI18n()
  const [items, setItems] = useState<AdminWhatsAppRequest[] | null>(null)
  const [config, setConfig] = useState<AdminWhatsAppConfig | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [reqs, cfg] = await Promise.all([listAdminWhatsAppRequests(''), getAdminWhatsAppConfig()])
      setItems(reqs)
      setConfig(cfg)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const open = (items ?? []).filter((r) => r.status === 'pending')
  const done = (items ?? []).filter((r) => r.status !== 'pending')
  const dateOpts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.adminWhatsapp.title}</h1>
        <span className="spacer" />
        <button type="button" className="link" onClick={load}>{t.common.refresh}</button>
      </div>
      <p className="muted small">{t.adminWhatsapp.subtitle}</p>

      {config && (
        <div className="card wide">
          <h2 className="no-margin">{t.adminWhatsapp.webhookTitle}</h2>
          <p className="small muted">
            {t.adminWhatsapp.webhookUrlLabel} <code dir="ltr">{config.webhook_url}</code> · {t.adminWhatsapp.graphVersionLabel}{' '}
            <code dir="ltr">{config.graph_version}</code>
          </p>
        </div>
      )}

      {error && <p className="msg error" role="alert">{error}</p>}
      {!items && !error && <p className="muted">{t.common.loading}</p>}
      {items && open.length === 0 && <p className="msg info">{t.adminWhatsapp.empty}</p>}
      {open.map((r) => <RequestCard key={r.id} req={r} onDone={load} />)}

      {done.length > 0 && (
        <>
          <h2>{t.adminWhatsapp.pastTitle}</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t.adminWhatsapp.colStore}</th>
                  <th>{t.adminWhatsapp.colPhone}</th>
                  <th>{t.adminWhatsapp.colStatus}</th>
                  <th>{t.adminWhatsapp.colDate}</th>
                  <th>{t.adminWhatsapp.colNote}</th>
                </tr>
              </thead>
              <tbody>
                {done.map((r) => (
                  <tr key={r.id}>
                    <td>{r.store_name}</td>
                    <td dir="ltr">{r.phone}</td>
                    <td>{t.adminWhatsapp.statuses[r.status] ?? r.status}</td>
                    <td>{r.handled_at ? fmtDate(r.handled_at, dateOpts) : '—'}</td>
                    <td>{r.status === 'connected' ? <span dir="ltr">{r.phone_number_id}</span> : r.reject_reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
