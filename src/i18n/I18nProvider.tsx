import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { TRANSLATIONS, type Lang, type Translations } from './translations'

const STORAGE_KEY = 'orderflow_lang'

function readStoredLang(): Lang {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    return v === 'en' ? 'en' : 'ar'
  } catch {
    return 'ar'
  }
}

function applyDocumentLang(lang: Lang) {
  if (typeof document === 'undefined') return
  document.documentElement.lang = lang
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
  document.title = TRANSLATIONS[lang].pageTitle
}

let activeLang: Lang = readStoredLang()
applyDocumentLang(activeLang)

export function getLang(): Lang {
  return activeLang
}

export function getT(): Translations {
  return TRANSLATIONS[activeLang]
}

export function getLocale(lang: Lang = activeLang): string {
  return lang === 'ar' ? 'ar-u-nu-latn' : 'en-US'
}

type I18nValue = {
  lang: Lang
  dir: 'rtl' | 'ltr'
  isRtl: boolean
  locale: string
  t: Translations
  setLang: (lang: Lang) => void
  toggleLang: () => void
  fmtNumber: (value: number | string, opts?: Intl.NumberFormatOptions) => string
  fmtDate: (iso: string | Date, opts?: Intl.DateTimeFormatOptions) => string
  fmtVariant: (name: string | null | undefined) => string
}

const I18nContext = createContext<I18nValue | null>(null)

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(activeLang)

  const setLang = useCallback((next: Lang) => {
    activeLang = next
    setLangState(next)
    applyDocumentLang(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      /* ignore blocked storage */
    }
  }, [])

  const toggleLang = useCallback(() => {
    setLang(activeLang === 'ar' ? 'en' : 'ar')
  }, [setLang])

  useEffect(() => {
    activeLang = lang
    applyDocumentLang(lang)
  }, [lang])

  const value = useMemo<I18nValue>(() => {
    const locale = getLocale(lang)
    const t = TRANSLATIONS[lang]
    return {
      lang,
      dir: lang === 'ar' ? 'rtl' : 'ltr',
      isRtl: lang === 'ar',
      locale,
      t,
      setLang,
      toggleLang,
      fmtNumber: (val, opts) => new Intl.NumberFormat(locale, opts).format(Number(val)),
      fmtDate: (iso, opts) => new Intl.DateTimeFormat(locale, opts).format(iso instanceof Date ? iso : new Date(iso)),
      fmtVariant: (name) => (!name ? '' : name === 'الافتراضي' ? t.common.defaultVariant : name),
    }
  }, [lang, setLang, toggleLang])

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext)
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider')
  return ctx
}
