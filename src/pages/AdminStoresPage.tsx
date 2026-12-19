import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import {
  deleteAdminStore,
  listAdminStores,
  setStoreBot,
  setStoreDemo,
  setStoreSuspended,
  type AdminStore,
} from '../lib/api'

type StoreFilter = 'all' | 'active' | 'suspended' | 'demo' | 'bot_off'

/** Platform store management: search, filter, inspect details, toggle bot, suspend, demo flag, or delete. */
export default function AdminStoresPage() {
  const { t, lang, fmtDate, fmtNumber } = useI18n()
  const [stores, setStores] = useState<AdminStore[] | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<StoreFilter>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setStores(await listAdminStores())
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => { load() }, [load])

  async function run(id: string, action: () => Promise<unknown>) {
    setBusy(id)
    setError(null)
    try {
      await action()
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  function toggleSuspend(s: AdminStore) {
    const suspend = !s.suspended_at
    if (suspend && !window.confirm(t.adminStores.confirmSuspend(s.name))) return
    run(s.id, () => setStoreSuspended(s.id, suspend))
  }

  function handleDelete(s: AdminStore) {
    if (!window.confirm(t.adminStores.confirmDelete(s.name))) return
    run(s.id, async () => {
      await deleteAdminStore(s.id)
      if (selectedId === s.id) setSelectedId(null)
    })
  }

  const channelLabel = (ch: string) =>
    ch === 'whatsapp' ? t.channels.whatsapp : ch === 'telegram' ? t.channels.telegram : ch === 'web' ? t.channels.webShort : ch
  const sep = lang === 'ar' ? '، ' : ', '
  const dateOpts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }

  const filtered = (stores ?? []).filter((s) => {
    const q = search.trim().toLowerCase()
    if (q) {
      const hitName = s.name.toLowerCase().includes(q)
      const hitEmail = (s.owner_email ?? '').toLowerCase().includes(q)
      if (!hitName && !hitEmail) return false
    }
    if (filter === 'active') return !s.suspended_at && s.bot_enabled
    if (filter === 'suspended') return Boolean(s.suspended_at)
    if (filter === 'demo') return s.is_demo
    if (filter === 'bot_off') return !s.bot_enabled && !s.suspended_at
    return true
  })

  const selected = filtered.find((s) => s.id === selectedId) ?? stores?.find((s) => s.id === selectedId) ?? null

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.adminStores.title}</h1>
        <span className="spacer" />
        <button type="button" className="link" onClick={load}>{t.common.refresh}</button>
      </div>
      <p className="muted small">{t.adminStores.subtitle}</p>

      <div className="filters">
        <input
          type="search"
          placeholder={t.adminStores.searchPlaceholder}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select value={filter} onChange={(e) => setFilter(e.target.value as StoreFilter)}>
          <option value="all">{t.adminStores.filterAll}</option>
          <option value="active">{t.adminStores.filterActive}</option>
          <option value="suspended">{t.adminStores.filterSuspended}</option>
          <option value="demo">{t.adminStores.filterDemo}</option>
          <option value="bot_off">{t.adminStores.filterBotOff}</option>
        </select>
      </div>

      {error && <p className="msg error" role="alert">{error}</p>}
      {!stores && !error && <p className="muted">{t.common.loading}</p>}

      {selected && (
        <div className="card wide stack">
          <div className="row">
            <div>
              <h2 className="no-margin">{t.adminStores.inspectorTitle}: {selected.name}</h2>
              {selected.owner_email && <p className="muted small" dir="ltr">{selected.owner_email}</p>}
            </div>
            <span className="spacer" />
            <button type="button" className="link" onClick={() => setSelectedId(null)}>
              {t.adminStores.closeInspect}
            </button>
          </div>

          <div className="stats">
            <div className="stat"><span className="value">{fmtNumber(selected.orders_count)}</span><span className="label">{t.adminStores.colOrders}</span></div>
            <div className="stat"><span className="value">{fmtNumber(selected.revenue)} {selected.currency}</span><span className="label">{t.adminStores.colRevenue}</span></div>
            <div className="stat"><span className="value">{fmtNumber(selected.products_count)}</span><span className="label">{t.adminStores.productsCount}</span></div>
            <div className="stat"><span className="value">{fmtNumber(selected.customers_count)}</span><span className="label">{t.adminStores.customersCount}</span></div>
            <div className="stat"><span className="value">{fmtNumber(selected.open_escalations)}</span><span className="label">{t.adminStores.openEscCount}</span></div>
          </div>

          <div className="form-grid small">
            <div>
              <strong>{t.adminStores.phoneLabel}:</strong>{' '}
              <span dir="ltr">{selected.phone || '—'}</span>
            </div>
            <div>
              <strong>{t.adminStores.currencyLabel}:</strong> {selected.currency}
            </div>
            <div>
              <strong>{t.adminStores.whatsappLabel}:</strong>{' '}
              {selected.whatsapp_display_phone
                ? <span dir="ltr">{selected.whatsapp_display_phone} ({selected.whatsapp_verified_name})</span>
                : <span className="muted">{t.adminStores.notConnected}</span>}
            </div>
            <div>
              <strong>{t.adminStores.telegramLabel}:</strong>{' '}
              {selected.telegram_bot_username
                ? <span dir="ltr">@{selected.telegram_bot_username}</span>
                : <span className="muted">{t.adminStores.notConnected}</span>}
            </div>
          </div>

          <div className="row-actions">
            <button
              type="button"
              disabled={busy === selected.id}
              onClick={() => run(selected.id, () => setStoreBot(selected.id, !selected.bot_enabled))}
            >
              {selected.bot_enabled ? t.adminStores.toggleBotOff : t.adminStores.toggleBotOn}
            </button>
            <button
              type="button"
              className={selected.suspended_at ? '' : 'secondary'}
              disabled={busy === selected.id}
              onClick={() => toggleSuspend(selected)}
            >
              {selected.suspended_at ? t.adminStores.enable : t.adminStores.suspend}
            </button>
            <button
              type="button"
              className="link danger"
              disabled={busy === selected.id}
              onClick={() => handleDelete(selected)}
            >
              {t.adminStores.deleteStore}
            </button>
          </div>
        </div>
      )}

      {stores && filtered.length === 0 && <p className="muted">{t.adminStores.empty}</p>}
      {stores && filtered.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.adminStores.colStore}</th>
                <th>{t.adminStores.colCreated}</th>
                <th>{t.adminStores.colChannels}</th>
                <th>{t.adminStores.colLastActivity}</th>
                <th>{t.adminStores.colOrders}</th>
                <th>{t.adminStores.colRevenue}</th>
                <th>{t.adminStores.colStatus}</th>
                <th>{t.adminStores.colDemo}</th>
                <th>{t.adminStores.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((s) => (
                <tr key={s.id}>
                  <td>
                    <strong>{s.name}</strong>
                    {s.owner_email && <div className="muted small" dir="ltr">{s.owner_email}</div>}
                  </td>
                  <td>{fmtDate(s.created_at, dateOpts)}</td>
                  <td>{s.channels.length ? s.channels.map(channelLabel).join(sep) : <span className="muted">—</span>}</td>
                  <td>{s.last_activity ? fmtDate(s.last_activity, dateOpts) : <span className="muted">—</span>}</td>
                  <td>{fmtNumber(s.orders_count)}</td>
                  <td>{fmtNumber(s.revenue)} {s.currency}</td>
                  <td>
                    {s.suspended_at
                      ? <span className="badge danger">{t.adminStores.statusSuspended}</span>
                      : s.bot_enabled ? <span className="badge">{t.adminStores.statusActive}</span> : <span className="badge warn">{t.adminStores.statusBotOff}</span>}
                  </td>
                  <td>
                    <input type="checkbox" checked={s.is_demo} disabled={busy === s.id}
                      aria-label={t.adminStores.demoAria(s.name)} onChange={(e) => run(s.id, () => setStoreDemo(s.id, e.target.checked))} />
                  </td>
                  <td>
                    <div className="row-actions">
                      <button type="button" className="link" onClick={() => setSelectedId(selectedId === s.id ? null : s.id)}>
                        {selectedId === s.id ? t.adminStores.closeInspect : t.adminStores.inspect}
                      </button>
                      <button type="button" className={s.suspended_at ? 'link' : 'link danger'} disabled={busy === s.id}
                        onClick={() => toggleSuspend(s)}>
                        {s.suspended_at ? t.adminStores.enable : t.adminStores.suspend}
                      </button>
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
