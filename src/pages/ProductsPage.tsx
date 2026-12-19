import { Fragment, useEffect, useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import EditableCell, { validatePrice, validateQuantity } from '../components/EditableCell'
import ImportPanel from '../components/ImportPanel'
import OffersSection from '../components/OffersSection'
import { AddVariantForm, NewProductForm } from '../components/ProductForms'
import { useI18n } from '../i18n/I18nProvider'
import {
  deleteProduct, deleteVariant, listProducts, updateProductPrice, updateVariant, type Product, type Variant,
} from '../lib/api'
import { useStore } from '../store/StoreProvider'

function norm(text: string): string {
  return text.replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[ً-ٰٟـ]/g, '').toLowerCase().trim()
}

export default function ProductsPage() {
  const { store } = useStore()
  const { t, lang, fmtVariant } = useI18n()
  const [products, setProducts] = useState<Product[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [showNew, setShowNew] = useState(false)
  const [addingTo, setAddingTo] = useState<string | null>(null)
  const [showImport, setShowImport] = useState(false)

  const byName = (a: Product, b: Product) => a.name.localeCompare(b.name, lang)

  const reload = () => listProducts().then(setProducts).catch((e) => setError((e as Error).message))
  useEffect(() => {
    reload()
  }, [])

  const location = useLocation()
  useEffect(() => {
    if (products && location.hash === '#offers') document.getElementById('offers')?.scrollIntoView()
  }, [products, location.hash])

  const visible = useMemo(() => {
    if (!products) return []
    const q = norm(query)
    if (!q) return products
    return products.filter((p) =>
      norm(p.name).includes(q) || p.variants.some((v) => norm(v.name).includes(q)) || norm(p.category ?? '').includes(q),
    )
  }, [products, query])

  function stockBadge(v: Variant) {
    if (v.stock_quantity === 0) return <span className="badge danger">{t.products.badgeOut}</span>
    if (v.stock_quantity <= v.low_stock_threshold) return <span className="badge warn">{t.products.badgeLow}</span>
    return null
  }

  function replaceProduct(updated: Product) {
    setProducts((list) => {
      const rest = (list ?? []).filter((p) => p.id !== updated.id)
      return [...rest, updated].sort(byName)
    })
  }

  function replaceVariant(productId: string, updated: Variant) {
    setProducts((list) => list?.map((p) => p.id !== productId ? p : {
      ...p, variants: p.variants.map((v) => (v.id === updated.id ? updated : v)),
    }) ?? null)
  }

  async function removeProduct(p: Product) {
    if (!window.confirm(t.products.confirmDeleteProduct(p.name, p.variants.length))) return
    setActionError(null)
    try {
      await deleteProduct(p.id)
      setProducts((list) => list?.filter((x) => x.id !== p.id) ?? null)
    } catch (e) {
      setActionError((e as Error).message)
    }
  }

  async function removeVariant(p: Product, v: Variant) {
    if (!window.confirm(t.products.confirmDeleteVariant(fmtVariant(v.name), p.name))) return
    setActionError(null)
    try {
      await deleteVariant(v.id)
      setProducts((list) => list?.map((x) => x.id !== p.id ? x : {
        ...x, variants: x.variants.filter((y) => y.id !== v.id),
      }) ?? null)
    } catch (e) {
      setActionError((e as Error).message)
    }
  }

  if (error) return <p className="msg error" role="alert">{error}</p>
  if (!products) return <p className="muted">{t.common.loading}</p>

  const currency = store?.currency ?? ''
  const totalVariants = products.reduce((n, p) => n + p.variants.length, 0)
  const newForm = showNew && (
    <NewProductForm
      onCancel={() => setShowNew(false)}
      onCreated={(p) => { replaceProduct(p); setShowNew(false) }}
    />
  )

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.products.title}</h1>
        {products.length > 0 && <span className="muted">{t.products.summary(products.length, totalVariants)}</span>}
        <span className="spacer" />
        {products.length > 0 && (
          <input type="search" placeholder={t.common.searchPlaceholder} aria-label={t.products.searchAria}
            value={query} onChange={(e) => setQuery(e.target.value)} />
        )}
        {!showImport && <button type="button" className="link" onClick={() => setShowImport(true)}>{t.products.importBtn}</button>}
        {!showNew && <button type="button" onClick={() => setShowNew(true)}>{t.products.newBtn}</button>}
      </div>

      {showImport && <ImportPanel onImported={reload} onClose={() => setShowImport(false)} />}
      {newForm}
      {actionError && <p className="msg error" role="alert">{actionError}</p>}

      {products.length === 0 ? (
        !showNew && (
          <p className="muted">
            {t.products.emptyPrefix}
            <button type="button" className="link" onClick={() => setShowImport(true)}>{t.products.emptyImportLink}</button>.
          </p>
        )
      ) : (
        <>
          <p className="muted small">{t.products.hint}</p>
          <div className="table-wrap">
            <table className="products">
              <thead>
                <tr>
                  <th>{t.products.colProduct}</th>
                  <th>{t.products.colBasePrice(currency)}</th>
                  <th>{t.products.colVariant}</th>
                  <th>{t.products.colQty}</th>
                  <th>{t.products.colSpecialPrice(currency)}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((p) => (
                  <Fragment key={p.id}>
                    {p.variants.map((v, i) => (
                      <tr key={v.id} className={i === 0 ? 'group-start' : undefined}>
                        {i === 0 && (
                          <>
                            <td rowSpan={p.variants.length}>
                              <strong>{p.name}</strong>
                              {p.category && <div className="muted small">{p.category}</div>}
                              <div className="row-actions">
                                <button type="button" className="link small" onClick={() => setAddingTo(p.id)}>{t.products.addVariantBtn}</button>
                                <button type="button" className="link small danger" onClick={() => removeProduct(p)}>{t.common.delete}</button>
                              </div>
                            </td>
                            <td rowSpan={p.variants.length}>
                              <EditableCell
                                label={t.products.ariaBasePrice(p.name)}
                                value={p.price}
                                validate={(txt) => validatePrice(txt)}
                                onSave={async (txt) => replaceProduct(await updateProductPrice(p.id, txt))}
                              />
                            </td>
                          </>
                        )}
                        <td>
                          {fmtVariant(v.name)} {stockBadge(v)}
                          {p.variants.length > 1 && (
                            <button type="button" className="link small danger" aria-label={t.products.ariaDeleteVariant(fmtVariant(v.name))}
                              onClick={() => removeVariant(p, v)}>✕</button>
                          )}
                        </td>
                        <td>
                          <EditableCell
                            label={t.products.ariaQty(p.name, fmtVariant(v.name))}
                            value={String(v.stock_quantity)}
                            width="5rem"
                            validate={validateQuantity}
                            onSave={async (txt) => replaceVariant(p.id, await updateVariant(v.id, { stock_quantity: Number(txt) }))}
                          />
                        </td>
                        <td>
                          <EditableCell
                            label={t.products.ariaSpecialPrice(p.name, fmtVariant(v.name))}
                            value={v.price_override ?? ''}
                            placeholder={p.price}
                            validate={(txt) => validatePrice(txt, true)}
                            onSave={async (txt) => replaceVariant(p.id, await updateVariant(v.id, { price_override: txt === '' ? null : txt }))}
                          />
                          {v.offer_price && (
                            <div className="offer-price small" title={v.offer_name ?? undefined}>
                              {t.products.offerLabel} <strong>{v.offer_price}</strong> <s className="muted">{v.effective_price}</s> · {v.offer_name}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                    {addingTo === p.id && (
                      <tr>
                        <td colSpan={5}>
                          <AddVariantForm
                            product={p}
                            onCancel={() => setAddingTo(null)}
                            onAdded={(updated) => { replaceProduct(updated); setAddingTo(null) }}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {visible.length === 0 && <p className="muted">{t.products.noResults(query)}</p>}
        </>
      )}

      <OffersSection products={products} onChanged={reload} />
    </section>
  )
}
