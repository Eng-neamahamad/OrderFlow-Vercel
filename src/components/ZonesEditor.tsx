import { useEffect, useState, type FormEvent } from 'react'
import EditableCell, { validatePrice } from './EditableCell'
import { getT, useI18n } from '../i18n/I18nProvider'
import { createZone, deleteZone, listZones, updateZone, type Zone } from '../lib/api'

const validateName = (tStr: string) => (tStr.trim() ? null : getT().zones.nameRequired)

/**
 * Delivery zones and fees, used in the sign-up step and in Settings.
 * The bot only quotes fees from this list; unknown or paused areas go to the owner.
 */
export default function ZonesEditor({ currency, onChange }: { currency: string; onChange?: (zones: Zone[]) => void }) {
  const { t, lang } = useI18n()
  const [zones, setZonesState] = useState<Zone[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [fee, setFee] = useState('')
  const [busy, setBusy] = useState(false)

  function setZones(update: (list: Zone[]) => Zone[]) {
    setZonesState((list) => {
      const next = update(list ?? []).sort((a, b) => a.name.localeCompare(b.name, lang))
      onChange?.(next)
      return next
    })
  }

  useEffect(() => {
    listZones().then((z) => setZones(() => z)).catch((e) => setError((e as Error).message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const replace = (z: Zone) => setZones((list) => list.map((x) => (x.id === z.id ? z : x)))

  async function add(e: FormEvent) {
    e.preventDefault()
    setActionError(null)
    const problem = validateName(name) ?? validatePrice(fee.trim())
    if (problem) return setActionError(problem)
    setBusy(true)
    try {
      const zone = await createZone({ name: name.trim(), fee: fee.trim() })
      setZones((list) => [...list, zone])
      setName('')
      setFee('')
    } catch (err) {
      setActionError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function addPickup() {
    setActionError(null)
    setBusy(true)
    try {
      const zone = await createZone({ name: t.zones.pickupName, fee: '0', is_pickup: true })
      setZones((list) => [...list, zone])
    } catch (err) {
      setActionError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function toggle(z: Zone) {
    setActionError(null)
    try {
      replace(await updateZone(z.id, { is_active: !z.is_active }))
    } catch (err) {
      setActionError((err as Error).message)
    }
  }

  async function remove(z: Zone) {
    if (!window.confirm(t.zones.confirmDelete(z.name))) return
    setActionError(null)
    try {
      await deleteZone(z.id)
      setZones((list) => list.filter((x) => x.id !== z.id))
    } catch (err) {
      setActionError((err as Error).message)
    }
  }

  if (error) return <p className="msg error" role="alert">{error}</p>
  if (!zones) return <p className="muted">{t.common.loading}</p>

  return (
    <div className="stack wide">
      <form className="variant-row" onSubmit={add}>
        <input aria-label={t.zones.nameAria} placeholder={t.zones.namePlaceholder} maxLength={100}
          value={name} onChange={(e) => setName(e.target.value)} />
        <input aria-label={t.zones.feeAria} placeholder={t.zones.feePlaceholder(currency)} dir="ltr" inputMode="decimal"
          className="narrow" value={fee} onChange={(e) => setFee(e.target.value)} />
        <button type="submit" disabled={busy}>{busy ? t.common.saving : t.zones.addBtn}</button>
      </form>
      {!zones.some((z) => z.is_pickup) && (
        <p className="small">
          <button type="button" className="link small" disabled={busy} onClick={addPickup}>{t.zones.addPickupBtn}</button>
        </p>
      )}

      {actionError && <p className="msg error" role="alert">{actionError}</p>}

      {zones.length === 0 ? (
        <p className="muted small">{t.zones.empty}</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.zones.colZone}</th>
                <th>{t.zones.colFee(currency)}</th>
                <th>{t.zones.colStatus}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {zones.map((z) => (
                <tr key={z.id} className={z.is_active ? undefined : 'inactive'}>
                  <td>
                    <EditableCell label={t.zones.ariaZoneName(z.name)} value={z.name} width="11rem" dir="auto" inputMode="text"
                      validate={validateName} onSave={async (txt) => replace(await updateZone(z.id, { name: txt }))} />
                  </td>
                  <td>
                    {z.is_pickup ? <span className="muted small">{t.zones.pickupFree}</span> : (
                      <EditableCell label={t.zones.ariaZoneFee(z.name)} value={z.fee} width="5rem" validate={(txt) => validatePrice(txt)}
                        onSave={async (txt) => replace(await updateZone(z.id, { fee: txt }))} />
                    )}
                  </td>
                  <td>
                    {z.is_active ? <span className="badge">{t.zones.active}</span> : <span className="badge muted-badge">{t.zones.paused}</span>}
                  </td>
                  <td>
                    <div className="row-actions">
                      <button type="button" className="link small" onClick={() => toggle(z)}>{z.is_active ? t.common.pause : t.common.resume}</button>
                      <button type="button" className="link small danger" onClick={() => remove(z)}>{t.common.delete}</button>
                    </div>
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
