import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { BotSwitch } from '../components/BotSwitch'
import StoreForm from '../components/StoreForm'
import TelegramChannel from '../components/TelegramChannel'
import TelegramLink from '../components/TelegramLink'
import WhatsAppChannel from '../components/WhatsAppChannel'
import ZonesEditor from '../components/ZonesEditor'
import { useI18n } from '../i18n/I18nProvider'
import { updateStore } from '../lib/api'
import { useStore } from '../store/StoreProvider'

export default function SettingsPage() {
  const { store, setStore } = useStore()
  const { t } = useI18n()
  const { hash } = useLocation()

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [hash, store])

  if (!store) return null

  return (
    <section className="stack wide">
      <h1>{t.settings.title}</h1>

      <h2 id="bot">{t.settings.botTitle}</h2>
      <div className="narrow-block">
        <p className="muted">{t.settings.botDesc}</p>
        <BotSwitch />
      </div>

      <h2>{t.settings.storeInfoTitle}</h2>
      <div className="narrow-block">
        <StoreForm
          key={store.id}
          initial={{ name: store.name, phone: store.phone, currency: store.currency, phone_country_code: store.phone_country_code }}
          submitLabel={t.common.save}
          onSubmit={async (input) => setStore(await updateStore(input))}
        />
      </div>

      <h2 id="zones">{t.settings.zonesTitle}</h2>
      <p className="muted small">{t.settings.zonesDesc}</p>
      <div className="card wide">
        <ZonesEditor currency={store.currency} />
      </div>

      <h2 id="channel-whatsapp">{t.settings.waTitle}</h2>
      <p className="muted small">{t.settings.waDesc}</p>
      <div className="card wide narrow-block">
        <WhatsAppChannel />
      </div>

      <h2 id="channel-telegram">{t.settings.tgTitle}</h2>
      <p className="muted small">{t.settings.tgDesc}</p>
      <div className="card wide narrow-block">
        <TelegramChannel />
      </div>

      <h2 id="telegram">{t.settings.tgNotifyTitle}</h2>
      <p className="muted small">{t.settings.tgNotifyDesc}</p>
      <div className="card wide narrow-block">
        <TelegramLink />
      </div>
    </section>
  )
}
