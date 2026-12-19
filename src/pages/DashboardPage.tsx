import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import BarList from '../components/BarList'
import RunOutForecast from '../components/RunOutForecast'
import { useI18n } from '../i18n/I18nProvider'
import { getSalesReport, type SalesReport } from '../lib/api'

const PERIODS = [7, 30, 90]
const REFRESH_MS = 10_000

const asDate = (d: string) => new Date(`${d}T00:00:00`)

function useChartColor() {
  const read = () => getComputedStyle(document.documentElement).getPropertyValue('--chart').trim() || '#257a4a'
  const [color, setColor] = useState(read)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setColor(read())
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  return color
}

export default function DashboardPage() {
  const { t, lang, isRtl, fmtNumber, fmtDate } = useI18n()
  const [days, setDays] = useState(30)
  const [report, setReport] = useState<SalesReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const color = useChartColor()

  const load = useCallback(async () => {
    try {
      setReport(await getSalesReport(days))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [days])

  useEffect(() => {
    load()
    const timer = window.setInterval(() => { if (!document.hidden) load() }, REFRESH_MS)
    window.addEventListener('focus', load)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', load)
    }
  }, [load])

  const cur = report?.currency ?? ''
  const money = (v: string | number) => `${fmtNumber(v, { maximumFractionDigits: 2 })} ${cur}`
  const chartDays = report?.days.map((d) => ({ ...d, value: Number(d.revenue) })) ?? []
  const top = report?.top_products ?? []
  const sep = lang === 'ar' ? '، ' : ', '

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.dashboard.title}</h1>
        <span className="spacer" />
        <div className="tabs" role="tablist" aria-label={t.dashboard.periodAria}>
          {PERIODS.map((p) => (
            <button key={p} type="button" role="tab" aria-selected={days === p} className={days === p ? 'active' : ''}
              onClick={() => setDays(p)}>{t.dashboard.lastDays(p)}</button>
          ))}
        </div>
      </div>

      {error && <p className="msg error">{error}</p>}
      {!report ? <p className="muted">{t.common.loading}</p> : (
        <>
          <div className="stats">
            <div className="stat">
              <span className="value">{money(report.revenue)}</span>
              <span className="label">{t.dashboard.salesInDays(days)}</span>
            </div>
            <div className="stat">
              <span className="value">{report.orders_count}</span>
              <span className="label">{t.common.ordersUnit}</span>
            </div>
            <div className="stat">
              <span className="value">{report.average_order ? money(report.average_order) : '—'}</span>
              <span className="label">{t.dashboard.avgOrder}</span>
            </div>
            <Link to="/orders" className={`stat ${report.new_orders > 0 ? 'needs-you' : ''}`}>
              <span className="value">{report.new_orders + report.in_progress_orders}</span>
              <span className="label">
                {report.new_orders + report.in_progress_orders === 0
                  ? t.dashboard.noOpenOrders
                  : t.dashboard.openOrdersSummary(report.new_orders, report.in_progress_orders)}
              </span>
            </Link>
          </div>

          <div className="charts-row">
            <div className="card wide chart-panel">
              <h2>{t.dashboard.dailySales(cur)}</h2>
              {report.orders_count === 0 ? (
                <p className="muted small">{t.dashboard.noSalesYet}</p>
              ) : (
                <div className="chart-box" role="img" aria-label={t.dashboard.chartAria(days)}>
                  <ResponsiveContainer>
                    <BarChart data={chartDays} margin={{ top: 8, right: 4, left: 4, bottom: 0 }} barCategoryGap={2}>
                      <CartesianGrid vertical={false} stroke="var(--rule)" />
                      <XAxis dataKey="day" reversed={isRtl} tickFormatter={(d) => fmtDate(asDate(d), { day: 'numeric', month: 'numeric' })} tickLine={false}
                        axisLine={{ stroke: 'var(--rule)' }} tick={{ fill: 'var(--muted)', fontSize: 11 }} minTickGap={16} />
                      <YAxis orientation={isRtl ? 'right' : 'left'} tickLine={false} axisLine={false} width={48}
                        tick={{ fill: 'var(--muted)', fontSize: 11 }} tickFormatter={(v) => fmtNumber(v, { maximumFractionDigits: 2 })} />
                      <Tooltip cursor={{ fill: 'var(--olive-tint)' }} content={({ active, payload }) => {
                        if (!active || !payload?.length) return null
                        const d = payload[0].payload as (typeof chartDays)[number]
                        return (
                          <div className="chart-tip">
                            <strong>{fmtDate(asDate(d.day), { weekday: 'long', day: 'numeric', month: 'long' })}</strong>
                            {money(d.revenue)}{sep}{t.dashboard.tooltipOrders(d.orders_count)}
                          </div>
                        )
                      }} />
                      <Bar dataKey="value" fill={color} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
              <details className="table-view">
                <summary>{t.dashboard.viewAsTable}</summary>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>{t.dashboard.dayCol}</th><th>{t.dashboard.ordersCol}</th><th>{t.dashboard.salesCol}</th></tr></thead>
                    <tbody>
                      {[...report.days].reverse().filter((d) => d.orders_count > 0).map((d) => (
                        <tr key={d.day}>
                          <td>{fmtDate(asDate(d.day), { weekday: 'long', day: 'numeric', month: 'long' })}</td>
                          <td>{d.orders_count}</td>
                          <td>{money(d.revenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </div>

            <div className="card wide chart-panel">
              <h2>{t.dashboard.topProducts}</h2>
              {top.length === 0 ? <p className="muted small">{t.dashboard.topProductsEmpty}</p> : (
                <BarList ariaLabel={t.dashboard.topProductsAria} items={top.map((p) => ({
                  key: p.product_name, label: p.product_name, value: p.quantity,
                  valueLabel: t.dashboard.pieceCount(p.quantity), title: money(p.revenue),
                }))} />
              )}
            </div>
          </div>
        </>
      )}

      <RunOutForecast />
    </section>
  )
}
