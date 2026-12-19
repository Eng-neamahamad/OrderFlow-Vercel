import { Globe } from 'lucide-react'
import { useI18n } from '../i18n/I18nProvider'

type Variant = 'auth' | 'floating' | 'sidebar' | 'mobile'

export default function LanguageToggle({ variant = 'auth' }: { variant?: Variant }) {
  const { t, toggleLang } = useI18n()

  const cls =
    variant === 'sidebar'
      ? 'lang-toggle lang-toggle-sidebar'
      : variant === 'mobile'
        ? 'lang-toggle lang-toggle-mobile'
        : variant === 'floating'
          ? 'lang-toggle lang-toggle-floating'
          : 'lang-toggle lang-toggle-auth'

  return (
    <button
      type="button"
      className={cls}
      onClick={toggleLang}
      aria-label={t.switchToAria}
      title={t.switchToAria}
    >
      <Globe size={15} strokeWidth={2} aria-hidden="true" />
      <span>{t.switchToLabel}</span>
    </button>
  )
}
