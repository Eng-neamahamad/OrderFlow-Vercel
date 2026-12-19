import { useState } from 'react'
import LanguageToggle from '../components/LanguageToggle'
import StoreForm from '../components/StoreForm'
import ZonesEditor from '../components/ZonesEditor'
import { signOut } from '../auth/AuthProvider'
import { useI18n } from '../i18n/I18nProvider'
import { createStore, type Store } from '../lib/api'
import { useStore } from '../store/StoreProvider'

/**
 * Shown once, right after the first sign-up.
 * Step 1 creates the store. Step 2 (optional) asks where the store delivers.
 * The dashboard opens only after step 2, so the owner sees the zones question.
 */
export default function CreateStorePage() {
  const { setStore } = useStore()
  const { t } = useI18n()
  const [created, setCreated] = useState<Store | null>(null)
  const [zoneCount, setZoneCount] = useState(0)

  if (!created) {
    return (
      <main className="auth-page single">
        <LanguageToggle variant="floating" />
        <div className="stack">
          <p className="muted small">{t.createStore.step1}</p>
          <h1>{t.createStore.step1Title}</h1>
          <p className="muted">{t.createStore.step1Sub}</p>
          <StoreForm
            initial={{ name: '', phone: null, currency: 'ILS', phone_country_code: '970' }}
            submitLabel={t.createStore.next}
            onSubmit={async (input) => setCreated(await createStore(input))}
          />
          <button type="button" className="link" onClick={signOut}>{t.common.signOut}</button>
        </div>
      </main>
    )
  }

  return (
    <main className="auth-page single">
      <LanguageToggle variant="floating" />
      <div className="stack onboarding-wide">
        <p className="muted small">{t.createStore.step2}</p>
        <h1>{t.createStore.step2Title}</h1>
        <p className="muted">{t.createStore.step2Sub}</p>
        <div className="card wide">
          <ZonesEditor currency={created.currency} onChange={(z) => setZoneCount(z.length)} />
        </div>
        <button type="button" onClick={() => setStore(created)}>
          {zoneCount > 0 ? t.createStore.finish : t.createStore.skip}
        </button>
      </div>
    </main>
  )
}
