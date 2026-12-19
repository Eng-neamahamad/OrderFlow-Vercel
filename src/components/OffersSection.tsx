import { useEffect, useState, type FormEvent } from 'react'
import EditableCell, { validatePrice } from './EditableCell'
import { getT, useI18n } from '../i18n/I18nProvider'
import {
  createOffer, deleteOffer, listOffers, updateOffer,
  type Offer, type OfferKind, type OfferStatus, type Product,
} from '../lib/api'
import { useStore } from '../store/StoreProvider'

const STATUS_CLS: Record<OfferStatus, string> = {
  live: '',
  scheduled: 'warn',
  ended: 'muted-badge',
  paused: 'muted-badge',
}

/** <input type="datetime-local"> value (browser local time) -> ISO with timezone, or null. */
const toIso = (local: string) => (local ? new Date(local).toISOString() : null)

function validatePercent(text: string): string | null {
  const n = Number(text)
  return /^\d{1,2}(\.\d{1,2})?$/.test(text) && n > 0 && n < 100 ? null : getT().offers.percentInvalid
}

function NewOfferForm({ products, onCreated, onCancel }: {
  products: Product[]; onCreated: (o: Offer) => void; onCancel: () => void
}) {
  const { store } = useStore()
  const { t } = useI18n()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<OfferKind>('percent_off')
  const [productId, setProductId] = useState('')
  const [variantId, setVariantId] = useState('')
  const [value, setValue] = useState('')
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const product = products.find((p) => p.id === productId)
  const needsTarget = kind !== 'free_delivery'

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const v = value.trim()
    const problem =
      !name.trim() ? t.offers.nameRequired
        : needsTarget && !productId ? t.offers.chooseProduct
          : kind === 'percent_off' ? validatePercent(v)
            : validatePrice(v)
    if (problem) return setError(problem)
    if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) return setError(t.offers.endBeforeStart)

    setBusy(true)
    try {
      onCreated(await createOffer({
        name: name.trim(),
        kind,
        product_id: needsTarget && !variantId ? productId : null,
        variant_id: needsTarget && variantId ? variantId : null,
        percent: kind === 'percent_off' ? v : null,
        fixed_price: kind === 'fixed_price' ? v : null,
        min_order_total: kind === 'free_delivery' ? v : null,
        starts_at: toIso(startsAt),
        ends_at: toIso(endsAt),
      }))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const currency = store?.currency ?? ''
  const valueLabel =
    kind === 'percent_off' ? t.offers.percentLabel : kind === 'fixed_price' ? t.offers.fixedPriceLabel(currency) : t.offers.minOrderLabel(currency)

  return (
    <form className="card wide" onSubmit={submit}>
      <h2>{t.offers.newTitle}</h2>
      <div className="form-grid">
        <label>{t.offers.nameLabel}<input required maxLength={100} placeholder={t.offers.namePlaceholder} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>
          {t.offers.kindLabel}
          <select value={kind} onChange={(e) => { setKind(e.target.value as OfferKind); setValue('') }}>
            {(Object.keys(t.offers.kinds) as OfferKind[]).map((k) => <option key={k} value={k}>{t.offers.kinds[k]}</option>)}
          </select>
        </label>
        {needsTarget && (
          <>
            <label>
              {t.offers.productLabel}
              <select value={productId} onChange={(e) => { setProductId(e.target.value); setVariantId('') }}>
                <option value="">{t.offers.chooseOption}</option>
                {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {product && product.variants.length > 1 && (
              <label>
                {t.offers.variantLabel}
                <select value={variantId} onChange={(e) => setVariantId(e.target.value)}>
                  <option value="">{t.offers.allVariants}</option>
                  {product.variants.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
              </label>
            )}
          </>
        )}
        <label>{valueLabel}<input required dir="ltr" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></label>
        <label>{t.offers.startsAtLabel} <span className="hint">{t.common.optional}</span><input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} /></label>
        <label>{t.offers.endsAtLabel} <span className="hint">{t.common.optional}</span><input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} /></label>
      </div>
      {kind === 'fixed_price' && product && (
        <p className="muted small">{t.offers.basePriceHint(product.name, product.price, currency)}</p>
      )}
      <p className="muted small">{t.offers.cheapestHint}</p>
      {error && <p className="msg error" role="alert">{error}</p>}
      <div className="row">
        <button type="submit" disabled={busy}>{busy ? t.common.saving : t.offers.saveOffer}</button>
        <button type="button" className="link" onClick={onCancel}>{t.common.cancel}</button>
      </div>
    </form>
  )
}

/**
 * Offers, as a section of the "products and prices" page. `onChanged` refreshes the product
 * table above, which shows each variant's offer price.
 */
export default function OffersSection({ products, onChanged }: { products: Product[]; onChanged: () => void }) {
  const { store } = useStore()
  const { t, fmtDate, fmtVariant } = useI18n()
  const [offers, setOffers] = useState<Offer[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [showNew, setShowNew] = useState(false)

  useEffect(() => {
    listOffers().then(setOffers).catch((e) => setError((e as Error).message))
  }, [])

  const replace = (updated: Offer) => {
    setOffers((list) => list?.map((o) => (o.id === updated.id ? updated : o)) ?? null)
    onChanged()
  }

  async function toggle(o: Offer) {
    setActionError(null)
    try {
      replace(await updateOffer(o.id, { is_active: !o.is_active }))
    } catch (e) {
      setActionError((e as Error).message)
    }
  }

  async function remove(o: Offer) {
    if (!window.confirm(t.offers.confirmDelete(o.name))) return
    setActionError(null)
    try {
      await deleteOffer(o.id)
      setOffers((list) => list?.filter((x) => x.id !== o.id) ?? null)
      onChanged()
    } catch (e) {
      setActionError((e as Error).message)
    }
  }

  const fmt = (iso: string | null) => (iso ? fmtDate(iso, { dateStyle: 'medium', timeStyle: 'short' }) : null)

  function target(o: Offer) {
    if (o.kind === 'free_delivery') return t.offers.allOrderTarget
    return o.variant_name ? `${o.product_name} - ${fmtVariant(o.variant_name)}` : t.offers.allVariantsTarget(o.product_name ?? '')
  }

  function period(o: Offer) {
    const from = fmt(o.starts_at)
    const to = fmt(o.ends_at)
    if (!from && !to) return <span className="muted">{t.offers.noPeriod}</span>
    return <span className="small">{from ? t.offers.periodFrom(from) : t.offers.periodFromNow}{to ? t.offers.periodTo(to) : ''}</span>
  }

  const currency = store?.currency ?? ''
  if (error || !offers) {
    return (
      <section className="stack wide offers-section" id="offers">
        <h2>{t.offers.title}</h2>
        {error ? <p className="msg error" role="alert">{error}</p> : <p className="muted">{t.common.loading}</p>}
      </section>
    )
  }

  return (
    <section className="stack wide offers-section" id="offers">
      <div className="row">
        <h2>{t.offers.title}</h2>
        <span className="spacer" />
        {!showNew && <button type="button" onClick={() => setShowNew(true)}>{t.offers.newBtn}</button>}
      </div>

      {showNew && (
        <NewOfferForm
          products={products}
          onCancel={() => setShowNew(false)}
          onCreated={(o) => { setOffers((list) => [o, ...(list ?? [])]); setShowNew(false); onChanged() }}
        />
      )}
      {actionError && <p className="msg error" role="alert">{actionError}</p>}

      {offers.length === 0 ? (
        !showNew && <p className="muted">{t.offers.empty}</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.offers.colOffer}</th>
                <th>{t.offers.colType}</th>
                <th>{t.offers.colTarget}</th>
                <th>{t.offers.colValue}</th>
                <th>{t.offers.colPeriod}</th>
                <th>{t.offers.colStatus}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {offers.map((o) => (
                <tr key={o.id}>
                  <td><strong>{o.name}</strong></td>
                  <td>{t.offers.kinds[o.kind]}</td>
                  <td>{target(o)}</td>
                  <td>
                    {o.kind === 'percent_off' && (
                      <EditableCell label={t.offers.ariaPercent(o.name)} value={o.percent ?? ''} width="4.5rem" validate={validatePercent}
                        onSave={async (txt) => replace(await updateOffer(o.id, { percent: txt }))} />
                    )}
                    {o.kind === 'fixed_price' && (
                      <EditableCell label={t.offers.ariaPrice(o.name)} value={o.fixed_price ?? ''} validate={(txt) => validatePrice(txt)}
                        onSave={async (txt) => replace(await updateOffer(o.id, { fixed_price: txt }))} />
                    )}
                    {o.kind === 'free_delivery' && (
                      <span className="editable">
                        <span className="muted small">{t.offers.above}</span>
                        <EditableCell label={t.offers.ariaMin(o.name)} value={o.min_order_total ?? ''} validate={(txt) => validatePrice(txt)}
                          onSave={async (txt) => replace(await updateOffer(o.id, { min_order_total: txt }))} />
                      </span>
                    )}
                    <span className="muted small"> {o.kind === 'percent_off' ? '%' : currency}</span>
                  </td>
                  <td>{period(o)}</td>
                  <td><span className={`badge ${STATUS_CLS[o.status]}`}>{t.offers.statuses[o.status]}</span></td>
                  <td>
                    <div className="row-actions">
                      <button type="button" className="link small" onClick={() => toggle(o)}>{o.is_active ? t.common.pause : t.common.resume}</button>
                      <button type="button" className="link small danger" onClick={() => remove(o)}>{t.common.delete}</button>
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
