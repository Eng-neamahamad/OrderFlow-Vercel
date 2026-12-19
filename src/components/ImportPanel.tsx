import { useRef, useState, type FormEvent } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { confirmImport, previewImport, type ImportPreview, type ImportResult } from '../lib/api'
import { useStore } from '../store/StoreProvider'

const MAX_BYTES = 2 * 1024 * 1024

/** Upload an Excel/CSV file, review what will change, then confirm. Lives on the products page. */
export default function ImportPanel({ onImported, onClose }: { onImported: () => void; onClose: () => void }) {
  const { store } = useStore()
  const { t, lang, fmtVariant } = useI18n()
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function choose(f: File | null) {
    setFile(f)
    setPreview(null)
    setResult(null)
    setError(f && f.size > MAX_BYTES ? t.importPanel.fileTooBig : null)
  }

  async function runPreview(e: FormEvent) {
    e.preventDefault()
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      setPreview(await previewImport(file))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function runConfirm() {
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      setResult(await confirmImport(file))
      onImported()
      setPreview(null)
      setFile(null)
      if (inputRef.current) inputRef.current.value = ''
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function fetchSampleFile(): Promise<File> {
    const res = await fetch('/sample-store-products.xlsx')
    if (!res.ok) throw new Error('تعذر تحميل ملف الإكسل الجاهز')
    const blob = await res.blob()
    return new File([blob], 'store-products-sample.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
  }

  async function loadSampleHere() {
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const sampleFile = await fetchSampleFile()
      setFile(sampleFile)
      setPreview(await previewImport(sampleFile))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function downloadSampleFile() {
    setError(null)
    try {
      const sampleFile = await fetchSampleFile()
      const url = URL.createObjectURL(sampleFile)
      const a = document.createElement('a')
      a.href = url
      a.download = 'store-products-sample.xlsx'
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const arrow = lang === 'ar' ? ' ← ' : ' → '

  return (
    <section className="card wide import-panel" aria-label={t.importPanel.aria}>
      <div className="row">
        <h2 className="no-margin">{t.importPanel.title}</h2>
        <span className="spacer" />
        <button type="button" className="link" onClick={onClose}>{t.common.close}</button>
      </div>

      <form className="stack wide" onSubmit={runPreview}>
        <p className="muted small">
          {t.importPanel.instructionsPrefix} <code>product_name</code>, <code>price</code>,{' '}
          <code>quantity</code>. {t.importPanel.instructionsOptional} <code>color</code>, <code>size</code>, <code>variant_price</code>,{' '}
          <code>sku</code>, <code>category</code>, <code>description</code>, <code>aliases</code> {t.importPanel.aliasesNote}
        </p>
        <div className="row">
          <input ref={inputRef} type="file" accept=".xlsx,.csv"
            onChange={(e) => choose(e.target.files?.[0] ?? null)} />
          <button type="submit" disabled={!file || busy || (file?.size ?? 0) > MAX_BYTES}>
            {busy && !preview ? t.common.saving : t.importPanel.previewBtn}
          </button>
          <button type="button" className="link" disabled={busy} onClick={loadSampleHere}>
            {t.importPanel.loadSampleBtn}
          </button>
          <button type="button" className="link" disabled={busy} onClick={downloadSampleFile}>
            {t.importPanel.downloadSample}
          </button>
        </div>
      </form>

      {error && <p className="msg error" role="alert">{error}</p>}

      {result && (
        <div className="msg info">
          {t.importPanel.resultSummary(
            result.products_created,
            result.products_updated,
            result.variants_created,
            result.variants_updated,
            result.skipped_rows.length,
          )}
        </div>
      )}

      {preview && (
        <>
          <p>
            <strong>{t.importPanel.rowsSummary(preview.total_rows, preview.valid_rows)}</strong>
            {preview.errors.length > 0 && <>{lang === 'ar' ? '، ' : ', '}<strong className="error-text">{t.importPanel.rowsErrorCount(preview.errors.length)}</strong></>}
          </p>

          {preview.errors.length > 0 && (
            <div className="msg error">
              <strong>{t.importPanel.skippedWarning}</strong>
              <ul>
                {preview.errors.map((e) => (
                  <li key={e.row}>{t.importPanel.rowLabel(e.row, e.message)}</li>
                ))}
              </ul>
            </div>
          )}

          {preview.products.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t.importPanel.colProduct}</th>
                    <th>{t.importPanel.colVariant}</th>
                    <th>{t.importPanel.colQty}</th>
                    <th>{t.importPanel.colPrice}</th>
                    <th>{t.importPanel.colRow}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.products.flatMap((p) =>
                    p.variants.map((v, i) => (
                      <tr key={v.row}>
                        <td>{i === 0 && <>{p.name} {p.is_new && <span className="badge">{t.importPanel.badgeNew}</span>}</>}</td>
                        <td>{fmtVariant(v.name)}</td>
                        <td>
                          {v.current_quantity === null || v.current_quantity === v.quantity
                            ? v.quantity
                            : <>{v.current_quantity}{arrow}<strong>{v.quantity}</strong></>}
                          {v.current_quantity === null && !p.is_new && <span className="badge">{t.importPanel.badgeNewVariant}</span>}
                        </td>
                        <td>{v.price_override ?? p.price} {store?.currency}</td>
                        <td className="muted">{v.row}</td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
          )}

          <button type="button" onClick={runConfirm} disabled={busy || preview.valid_rows === 0}>
            {busy ? t.common.saving : t.importPanel.confirmImport(preview.valid_rows)}
          </button>
        </>
      )}
    </section>
  )
}
