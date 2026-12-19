import type { EscalationRule } from './types.ts'

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩'
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹'

export function toLatinDigits(input: string): string {
  let out = ''
  for (const ch of input) {
    const ai = ARABIC_DIGITS.indexOf(ch)
    if (ai !== -1) {
      out += String(ai)
      continue
    }
    const pi = PERSIAN_DIGITS.indexOf(ch)
    if (pi !== -1) {
      out += String(pi)
      continue
    }
    out += ch
  }
  return out
}

export function normalizeArabic(input: string): string {
  return toLatinDigits(input)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // tashkeel + tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
}

function prepareForRules(input: string): string {
  return normalizeArabic(input)
    .replace(/(.)\1{2,}/g, '$1')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const RULE_PATTERNS: [EscalationRule, RegExp[]][] = [
  [
    'human_requested',
    [
      /(احكي|احاكي|اتكلم|اتواصل|احچي) مع (ال)?(حدا|حد|شخص|موظف|انسان|صاحب|مسؤول|مدير|اداره|ادمن)/,
      /(حول|وصل)(ني|يني|وني|ونا) ?(ل|لل|علي|ع)? ?(ال)?(موظف|حدا|شخص|صاحب|مسؤول|مدير|اداره|انسان)/,
      /\bموظف\b/,
      /(انسان|شخص|حدا) حقيقي/,
      /بني ادم/,
      /خدمه (ال)?عملاء/,
      /(اتصلو|اتصلوا|اتصل|رنو|رنوا) (فيي|فيني|علي|عليي)/,
      /(رنولي|رنلي|اتصلولي)/,
    ],
  ],
  [
    'complaint',
    [
      /شكو(ي|ه|ا)|اشتكي|بشتكي|اشتكيت/,
      /مكسور|مخزوق|مشقوق|مقطوع|خربان|معطل|تالف|مضروب|ممزع/,
      /زعلان|متضايق|مستاء|مش راضي|مو راضي|مش مبسوط|مقهور/,
      /(^| )(ال)?سي[يء]/,
      /(وصل|وصلني|وصلتني|اجاني|اجتني|جاني)\S* (\S+ ){0,3}(ناقص|غلط|غير|مختلف)/,
      /(مش|مو|ما) (مثل|متل|زي) (ال)?صور/,
      /غشاش|نصب|نصابين|حراميه|احتيال/,
      /تاخر|متاخر|تاخير/,
      /(رجع|رجعو|ارجع|استرجع)\S* ?(لي|ولي)? ?(ال)?(مصاري|فلوس|مبلغ|حقي)/,
    ],
  ],
  [
    'allergy_ingredients',
    [/حساسي|تحسس|يحسس|بحسس/, /مكونات/, /كحول/, /للحامل|للحوامل|للرضع|للرضيع/],
  ],
  [
    'discount',
    [
      /خصم|تخفيض|حسم|ديسكاونت|discount|كوبون/,
      /سعر (خاص|احسن|افضل|مميز)|اخر سعر/,
      /(نزل|قلل|خفف|وطي)\S*( \S+)? (ال)?سعر/,
      /ارخص شوي|بتعطيني ارخص/,
    ],
  ],
  [
    'large_order',
    [/جمله/, /(كميه|كميات|طلبيه|طلبيات) كبير/, /عدد كبير/],
  ],
  [
    'return_request',
    [/(بدي|بدنا|ابغي|عايز) (ا|ن)?رجع (ال)?\S/, /ارجاع|استرجاع|استبدال/],
  ],
  [
    'order_status',
    [
      /وين (ال)?(طلب|اوردر|شحن|غرض|اغراض)/,
      /(طلب|اوردر|غرض)\S* (لسا|لسه|لهلا|لحد هلا|لحتي هلا)? ?(ما|مش) ?(وصل|اجا|اجت)/,
      /(متي|امتي|ايمتي|اديش|قديش)\S* (بيوصل|رح يوصل|بتوصل|بيصل) (ال)?(طلب|اوردر|غرض)/,
      /(تتبع|حاله|وضع) (ال)?(طلب|شحن|اوردر)/,
    ],
  ],
]

export function keywordRule(text: string): EscalationRule | null {
  const prepared = prepareForRules(text)
  for (const [rule, patterns] of RULE_PATTERNS) {
    if (patterns.some((p) => p.test(prepared))) return rule
  }
  return null
}

const CATALOG_WORDS = new Set(['قديش', 'بقديش', 'بكم', 'بكام', 'كم', 'باقي', 'بتبيعوا', 'بتبيعو', 'بتبيع'])
const CATALOG_STEMS = ['سعر', 'اسعار', 'عند', 'متوفر', 'متاح', 'موجود', 'لون', 'الوان', 'مقاس', 'حجم']

export function isCatalogQuestion(text: string): boolean {
  for (const word of prepareForRules(text).split(' ')) {
    if (!word) continue
    const bare = word.startsWith('ال') && word.length > 4 ? word.slice(2) : word
    if (CATALOG_WORDS.has(word)) return true
    if (CATALOG_STEMS.some((s) => word.startsWith(s) || bare.startsWith(s))) return true
  }
  return false
}

export function scoreTextMatch(query: string, target: string): number {
  const qNorm = normalizeArabic(query)
  const tNorm = normalizeArabic(target)
  if (!qNorm || !tNorm) return 0
  if (qNorm === tNorm) return 1
  if (tNorm.includes(qNorm) || qNorm.includes(tNorm)) return 0.85

  const qTokens = new Set(qNorm.split(' ').filter((t) => t.length > 1))
  const tTokens = new Set(tNorm.split(' ').filter((t) => t.length > 1))
  if (qTokens.size === 0 || tTokens.size === 0) return 0

  let overlap = 0
  for (const qt of qTokens) {
    for (const tt of tTokens) {
      if (tt === qt || (qt.length > 2 && tt.includes(qt)) || (tt.length > 2 && qt.includes(tt))) {
        overlap += 1
        break
      }
    }
  }
  return overlap / Math.max(qTokens.size, tTokens.size)
}
