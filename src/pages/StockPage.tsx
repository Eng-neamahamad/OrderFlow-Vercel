import { useCallback, useEffect, useState } from 'react'
import BarList from '../components/BarList'
import EditableCell, { validateQuantity } from '../components/EditableCell'
import StockChat from '../components/StockChat'
import WaitingCustomers from '../components/WaitingCustomers'
import { useI18n } from '../i18n/I18nProvider'
import { getLowStock, getStockByProduct, updateVariant, type LowStockItem, type ProductStock } from '../lib/api'

const REFRESH_MS = 60_000

/** Stock at a glance (task 3.2): what's sold out or running low first, then stock per product. */
export default function StockPage() {
  const { t, fmtVariant } = useI18n()
  const [low, setLow] = useState<LowStockItem[] | null>(null)
  const [stock, setStock] = useState<ProductStock[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const label = (i: LowStockItem) =>
    i.variant_name === 'الافتراضي' ? i.product_name : `${i.product_name} (${fmtVariant(i.variant_name)})`

  const load = useCallback(async () => {
    try {
      const [l, s] = await Promise.all([getLowStock(), getStockByProduct()])
      setLow(l)
      setStock(s)
      setReloadKey((k) => k + 1)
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

  const soldOut = low?.filter((i) => i.stock_quantity === 0) ?? []
  const runningLow = low?.filter((i) => i.stock_quantity > 0) ?? []

  const save = async (id: string, changes: { stock_quantity?: number; low_stock_threshold?: number }) => {
    await updateVariant(id, changes)
    await load()
  }

  const rows = (items: LowStockItem[]) => items.map((i) => (
    <tr key={i.variant_id}>
      <td>{label(i)}</td>
      <td>
        <EditableCell label={t.stock.ariaQty(label(i))} value={String(i.stock_quantity)} width="5rem"
          validate={validateQuantity} onSave={(txt) => save(i.variant_id, { stock_quantity: Number(txt) })} />
      </td>
      <td>
        <EditableCell label={t.stock.ariaThreshold(label(i))} value={String(i.low_stock_threshold)} width="4.5rem"
          validate={validateQuantity} onSave={(txt) => save(i.variant_id, { low_stock_threshold: Number(txt) })} />
      </td>
    </tr>
  ))

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.stock.title}</h1>
        <span className="spacer" />
        <button type="button" className="link" onClick={load}>{t.common.refresh}</button>
      </div>
      <p className="muted small">{t.stock.subtitle}</p>
      {error && <p className="msg error">{error}</p>}

      {!low ? <p className="muted">{t.common.loading}</p> : low.length === 0 ? (
        <p className="msg info">{t.stock.allGood}</p>
      ) : (
        <div className="stock-alerts">
          {soldOut.length > 0 && (
            <div className="card wide alert-panel sold-out">
              <h2>{t.stock.soldOutTitle(soldOut.length)}</h2>
              <p className="muted small">{t.stock.soldOutHint}</p>
              <div className="table-wrap">
                <table className="stock-table">
                  <thead><tr><th>{t.stock.colProduct}</th><th>{t.stock.colQty}</th><th>{t.stock.colThreshold}</th></tr></thead>
                  <tbody>{rows(soldOut)}</tbody>
                </table>
              </div>
            </div>
          )}
          {runningLow.length > 0 && (
            <div className="card wide alert-panel">
              <h2>{t.stock.runningLowTitle(runningLow.length)}</h2>
              <div className="table-wrap">
                <table className="stock-table">
                  <thead><tr><th>{t.stock.colProduct}</th><th>{t.stock.colQty}</th><th>{t.stock.colThreshold}</th></tr></thead>
                  <tbody>{rows(runningLow)}</tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <WaitingCustomers reloadKey={reloadKey} />

      <StockChat onChanged={load} />

      <div className="card wide chart-panel">
        <h2>{t.stock.byProductTitle}</h2>
        {!stock ? null : stock.length === 0 ? <p className="muted small">{t.stock.noProducts}</p> : (
          <BarList ariaLabel={t.stock.byProductAria} items={stock.map((p) => ({
            key: p.product_id, label: p.name, value: p.total_stock,
            valueLabel: t.dashboard.pieceCount(p.total_stock), title: t.stock.variantsTitle(p.variants_count),
          }))} />
        )}
      </div>
    </section>
  )
}
