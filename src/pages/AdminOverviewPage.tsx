import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import BarList from '../components/BarList'
import { useI18n } from '../i18n/I18nProvider'
import { getAdminOverview, type AdminOverview } from '../lib/api'

function useChartColor() {
  const read = () => getComputedStyle(document.documentElement).getPropertyValue('--chart').trim() || '#0ea765'
  const [color, setColor] = useState(read)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setColor(read())
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  return color
}

/** Platform numbers & management shortcuts for the Super Admin. */
export default function AdminOverviewPage() {
  const { t, lang, isRtl, fmtNumber, fmtDate } = useI18n()
  const [includeDemo, setIncludeDemo] = useState(false)
  const [period, setPeriod] = useState<'week' | 'month'>('week')
  const [data, setData] = useState<AdminOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const color = useChartColor()

  const load = useCallback(async () => {
    try {
      setData(await getAdminOverview(includeDemo, period))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [includeDemo, period])

  useEffect(() => { load() }, [load])

  const num = (v: number | string) => fmtNumber(v, { maximumFractionDigits: 2 })
  const pct = (v: number) => fmtNumber(v, { style: 'percent', maximumFractionDigits: 0 })
  const money = (amount: string | number, currency: string) => `${num(amount)} ${currency}`
  const sep = lang === 'ar' ? '، ' : ', '

  const channelName = (ch: string) =>
    ch === 'whatsapp' ? t.channels.whatsapp : ch === 'telegram' ? t.channels.telegram : ch === 'web' ? t.channels.web : ch

  const mainCurrency = data?.sales[0]?.currency ?? null
  const points = (data?.growth ?? []).map((g) => ({
    ...g,
    label: fmtDate(g.start, period === 'week' ? { day: 'numeric', month: 'numeric' } : { month: 'short', year: '2-digit' }),
    revenueMain: mainCurrency ? Number(g.revenue[mainCurrency] ?? 0) : 0,
  }))

  return (
    <section className="stack wide">
      <div className="page-head">
        <h1>{t.adminOverview.title}</h1>
        <label className="inline-check">
          <input type="checkbox" checked={includeDemo} onChange={(e) => setIncludeDemo(e.target.checked)} />
          {t.adminOverview.includeDemo}
        </label>
      </div>
      <p className="muted small">
        {includeDemo ? t.adminOverview.demoOnNote : t.adminOverview.demoOffNote}
      </p>

      {error && <p className="msg error" role="alert">{error}</p>}
      {!data && !error && <p className="muted">{t.common.loading}</p>}

      {data && (
        <>
          {data.pending_whatsapp_requests > 0 && (
            <div className="msg warn-msg row">
              <span>{t.adminOverview.pendingWhatsappAlert(data.pending_whatsapp_requests)}</span>
              <span className="spacer" />
              <Link to="/admin/whatsapp">{t.adminOverview.reviewWhatsappBtn}</Link>
            </div>
          )}

          <div className="stats">
            <div className="stat"><span className="value">{num(data.stores_total)}</span><span className="label">{t.adminOverview.storesCount}</span></div>
            <div className="stat"><span className="value">{num(data.stores_active_30d)}</span><span className="label">{t.adminOverview.storesActive30d}</span></div>
            <div className="stat"><span className="value">{num(data.stores_new_this_month)}</span><span className="label">{t.adminOverview.storesNewMonth}</span></div>
            <div className="stat"><span className="value">{num(data.users_total)}</span><span className="label">{t.adminOverview.usersTotal}</span></div>
            <div className="stat"><span className="value">{num(data.open_escalations)}</span><span className="label">{t.adminOverview.openEscalations}</span></div>
            <div className="stat"><span className="value">{num(data.stores_suspended)}</span><span className="label">{t.adminOverview.storesSuspended}</span></div>
            <div className="stat"><span className="value">{num(data.orders_total)}</span><span className="label">{t.adminOverview.ordersTotal}</span></div>
            <div className="stat"><span className="value">{num(data.orders_by_bot)}</span><span className="label">{t.adminOverview.ordersByBot}</span></div>
            <div className="stat">
              <span className="value">{data.bot_share === null ? '—' : pct(data.bot_share)}</span>
              <span className="label">{t.adminOverview.botShare}</span>
            </div>
          </div>

          <div className="card wide">
            <div className="row">
              <h2 className="no-margin">{t.adminOverview.quickLinksTitle}</h2>
              <span className="spacer" />
              <div className="row-actions">
                <Link to="/admin/stores" className="link-button">{t.adminLayout.navStores}</Link>
                <Link to="/admin/users" className="link-button">{t.adminLayout.navUsers}</Link>
                <Link to="/admin/monitor" className="link-button">{t.adminLayout.navMonitor}</Link>
                <Link to="/admin/whatsapp" className="link-button">{t.adminLayout.navWhatsapp}</Link>
                <Link to="/admin/audit" className="link-button">{t.adminLayout.navAudit}</Link>
              </div>
            </div>
          </div>

          <div className="card wide">
            <h2>{t.adminOverview.salesTitle}</h2>
            {data.sales.length === 0 ? (
              <p className="muted small">{t.adminOverview.noSales}</p>
            ) : (
              <div className="stats">
                {data.sales.map((s) => (
                  <div className="stat" key={s.currency}>
                    <span className="value">{money(s.revenue, s.currency)}</span>
                    <span className="label">{t.adminOverview.ordersInCurrency(num(s.orders), s.currency)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card wide chart-panel">
            <div className="page-head">
              <h2>{t.adminOverview.growthTitle(mainCurrency)}</h2>
              <div className="tabs" role="group" aria-label={t.adminOverview.periodAria}>
                <button type="button" className={period === 'week' ? 'active' : ''} onClick={() => setPeriod('week')}>{t.adminOverview.weekly}</button>
                <button type="button" className={period === 'month' ? 'active' : ''} onClick={() => setPeriod('month')}>{t.adminOverview.monthly}</button>
              </div>
            </div>
            <div className="chart-box" role="img" aria-label={t.adminOverview.growthAria(period)}>
              <ResponsiveContainer>
                <LineChart data={points} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--rule)" />
                  <XAxis dataKey="label" reversed={isRtl} tickLine={false} axisLine={{ stroke: 'var(--rule)' }}
                    tick={{ fill: 'var(--muted)', fontSize: 11 }} minTickGap={12} />
                  <YAxis orientation={isRtl ? 'right' : 'left'} allowDecimals={false} tickLine={false} axisLine={false} width={40}
                    tick={{ fill: 'var(--muted)', fontSize: 11 }} />
                  <Tooltip content={({ active, payload }) => {
                    if (!active || !payload?.length) return null
                    const p = payload[0].payload as (typeof points)[number]
                    return (
                      <div className="chart-tip">
                        <strong>{period === 'week' ? t.adminOverview.weekPrefix(p.label) : p.label}</strong>
                        {t.adminOverview.tooltipLine(num(p.orders), num(p.new_stores))}
                        {mainCurrency && <>{sep}{money(p.revenueMain, mainCurrency)}</>}
                      </div>
                    )
                  }} />
                  <Line type="monotone" dataKey="orders" stroke={color} strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <details className="table-view">
              <summary>{t.adminOverview.viewAsTable}</summary>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t.adminOverview.colPeriod}</th>
                      <th>{t.adminOverview.colOrders}</th>
                      <th>{t.adminOverview.colSales}</th>
                      <th>{t.adminOverview.colNewStores}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...points].reverse().map((p) => (
                      <tr key={p.start}>
                        <td>{p.label}</td>
                        <td>{num(p.orders)}</td>
                        <td>{Object.entries(p.revenue).map(([cur, v]) => money(v, cur)).join(sep) || '0'}</td>
                        <td>{num(p.new_stores)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>

          <div className="charts-row">
            <div className="card wide">
              <h2>{t.adminOverview.topStores}</h2>
              {data.top_stores.length === 0
                ? <p className="muted small">{t.adminOverview.noOrders}</p>
                : <BarList ariaLabel={t.adminOverview.topStoresAria}
                    items={data.top_stores.map((s) => ({ key: s.id, label: s.name, value: s.orders, valueLabel: t.adminOverview.ordersLabel(num(s.orders)) }))} />}
            </div>
            <div className="card wide">
              <h2>{t.adminOverview.byChannel}</h2>
              {data.channels.length === 0 ? <p className="muted small">{t.adminOverview.noConvs}</p> : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>{t.adminOverview.colChannel}</th>
                        <th>{t.adminOverview.colConvs}</th>
                        <th>{t.adminOverview.colOrders}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.channels.map((c) => (
                        <tr key={c.channel}>
                          <td>{channelName(c.channel)}</td>
                          <td>{num(c.conversations)}</td>
                          <td>{num(c.orders)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
