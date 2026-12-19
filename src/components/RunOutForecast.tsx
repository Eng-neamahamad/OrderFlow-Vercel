import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useI18n } from '../i18n/I18nProvider'
import { getForecast, type ForecastReport } from '../lib/api'

const WITHIN = [7, 14, 30]
const REFRESH_MS = 60_000

/** Products expected to run out soon (task 3.4): stock ÷ average daily sales, computed by the backend. */
export default function RunOutForecast() {
  const { t, fmtNumber, fmtDate } = useI18n()
  const [within, setWithin] = useState(14)
  const [report, setReport] = useState<ForecastReport | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setReport(await getForecast(within))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [within])

  useEffect(() => {
    load()
    const timer = window.setInterval(load, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const label = (product: string, variant: string) => (variant === 'الافتراضي' ? product : `${product} (${variant})`)
  const when = (days: number) => (days === 0 ? t.forecast.today : days === 1 ? t.forecast.tomorrow : t.forecast.inDays(days))

  return (
    <div className="card wide">
      <div className="row">
        <h2>{t.forecast.title}</h2>
        <span className="spacer" />
        <div className="tabs" role="tablist" aria-label={t.forecast.withinAria}>
          {WITHIN.map((d) => (
            <button key={d} type="button" role="tab" aria-selected={within === d} className={within === d ? 'active' : ''}
              onClick={() => setWithin(d)}>{t.forecast.daysTab(d)}</button>
          ))}
        </div>
      </div>
      <p className="muted small">
        {t.forecast.explanationPrefix(report?.window_days ?? 28)}
        <Link to="/stock">{t.forecast.stockLink}</Link>.
      </p>
      {error && <p className="msg error">{error}</p>}
      {!report ? <p className="muted">{t.common.loading}</p> : report.items.length === 0 ? (
        <p className="msg info">{t.forecast.empty(within)}</p>
      ) : (
        <div className="table-wrap">
          <table className="stock-table">
            <thead>
              <tr>
                <th>{t.forecast.colProduct}</th>
                <th>{t.forecast.colQty}</th>
                <th>{t.forecast.colDailyRate}</th>
                <th>{t.forecast.colRunsOut}</th>
              </tr>
            </thead>
            <tbody>
              {report.items.map((i) => (
                <tr key={i.variant_id}>
                  <td>{label(i.product_name, i.variant_name)}</td>
                  <td>{i.stock_quantity}</td>
                  <td title={t.forecast.soldTitle(i.sold, report.window_days)}>{fmtNumber(i.daily_rate, { maximumFractionDigits: 1 })}</td>
                  <td title={fmtDate(`${i.run_out_date}T00:00:00`, { weekday: 'long', day: 'numeric', month: 'numeric' })}>
                    <strong>{when(i.days_left)}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
