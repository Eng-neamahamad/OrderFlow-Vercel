import crypto from 'node:crypto'
import { isCatalogQuestion, keywordRule, normalizeArabic, scoreTextMatch, toLatinDigits } from './arabic.ts'
import { analyzeCustomerMessage, answerCustomerQuestion } from './llm.ts'
import {
  computeVariantPrice,
  DEFAULT_VARIANT,
  db,
  emptyBotState,
  formatMoney,
  newId,
  recordAudit,
  saveState,
} from './store.ts'
import type {
  BotState,
  ConversationRecord,
  CustomerRecord,
  EscalationRule,
  MessageButton,
  OrderItemRecord,
  ProductRecord,
  QueuedItem,
  StoreRecord,
  VariantRecord,
} from './types.ts'

function catalogSummary(storeId: string): string {
  const prods = db.products.filter((p) => p.store_id === storeId && p.is_active)
  if (prods.length === 0) return 'لا توجد منتجات'
  const storeOffers = db.offers.filter((o) => o.store_id === storeId)
  return prods
    .map((p) => {
      const vars = db.variants
        .filter((v) => v.store_id === storeId && v.product_id === p.id && v.is_active)
        .map((v) => {
          const eff = v.price_override ?? p.price
          const priced = computeVariantPrice(eff, p.id, v.id, storeOffers)
          const priceStr = priced.offerName ? `${formatMoney(priced.unitPrice)} (بدل ${eff} - ${priced.offerName})` : eff
          return `${v.name}: السعر ${priceStr}, المتاح ${v.stock_quantity}`
        })
        .join(' | ')
      return `- ${p.name} (السعر الأساسي ${p.price}${p.aliases.length ? `، أسماء بديلة: ${p.aliases.join('، ')}` : ''}): ${vars}`
    })
    .join('\n')
}

function zonesSummary(storeId: string): string {
  const zones = db.zones.filter((z) => z.store_id === storeId && z.is_active)
  if (zones.length === 0) return 'لا توجد مناطق توصيل مسجلة'
  return zones.map((z) => `- ${z.name}: ${z.is_pickup ? 'استلام من المحل (مجاني)' : `${z.fee}`}`).join('\n')
}

function kbSummary(storeId: string): string {
  return db.knowledge
    .filter((k) => k.store_id === storeId && k.is_active)
    .map((k) => (k.question ? `س: ${k.question}\nج: ${k.answer}` : k.answer))
    .join('\n---\n')
}

function matchProduct(storeId: string, query: string): ProductRecord[] {
  const active = db.products.filter((p) => p.store_id === storeId && p.is_active)
  const scored = active
    .map((p) => {
      const names = [p.name, ...p.aliases]
      const best = Math.max(...names.map((n) => scoreTextMatch(query, n)))
      return { p, score: best }
    })
    .filter((x) => x.score >= 0.45)
    .sort((a, b) => b.score - a.score)

  if (scored.length === 0) return []
  if (scored[0].score >= 0.85) return [scored[0].p]
  const topScore = scored[0].score
  return scored.filter((x) => x.score >= topScore - 0.15).map((x) => x.p)
}

function matchVariants(product: ProductRecord, item: QueuedItem): VariantRecord[] {
  const active = db.variants.filter(
    (v) => v.store_id === product.store_id && v.product_id === product.id && v.is_active,
  )
  if (active.length === 0) return []
  if (active.length === 1 && !item.color && !item.size) return active

  const wantedColor = item.color ? normalizeArabic(item.color) : ''
  const wantedSize = item.size ? normalizeArabic(item.size) : ''
  const textNorm = normalizeArabic(`${item.product_text} ${item.color ?? ''} ${item.size ?? ''}`)

  const matches = active.filter((v) => {
    const vColor = v.options.color ? normalizeArabic(v.options.color) : ''
    const vSize = v.options.size ? normalizeArabic(v.options.size) : ''
    const vName = normalizeArabic(v.name)

    if (wantedColor && vColor && vColor !== wantedColor && !vName.includes(wantedColor)) return false
    if (wantedSize && vSize && vSize !== wantedSize && !vName.includes(wantedSize)) return false
    if (wantedColor && !vColor && !vName.includes(wantedColor)) return false
    if (wantedSize && !vSize && !vName.includes(wantedSize)) return false

    if (!wantedColor && !wantedSize) {
      // Check if product_text explicitly named a variant option
      if (vColor && textNorm.includes(vColor)) return true
      if (vSize && textNorm.split(' ').includes(vSize)) return true
      return true
    }
    return true
  })

  if (!wantedColor && !wantedSize && matches.length > 1) {
    const narrowed = matches.filter((v) => {
      const vColor = v.options.color ? normalizeArabic(v.options.color) : ''
      const vSize = v.options.size ? normalizeArabic(v.options.size) : ''
      return (vColor && textNorm.includes(vColor)) || (vSize && textNorm.split(' ').includes(vSize))
    })
    if (narrowed.length > 0) return narrowed
  }

  return matches
}

function matchZone(storeId: string, text: string) {
  const active = db.zones.filter((z) => z.store_id === storeId && z.is_active)
  const norm = normalizeArabic(text)
  if (!norm) return null

  if (/استلام|المحل|المتجر/.test(norm)) {
    const pickup = active.find((z) => z.is_pickup)
    if (pickup) return pickup
  }

  let bestZone = null
  let bestScore = 0
  for (const z of active) {
    const zNorm = normalizeArabic(z.name)
    if (norm.includes(zNorm) || zNorm.includes(norm)) {
      return z
    }
    const s = scoreTextMatch(text, z.name)
    if (s > bestScore && s >= 0.5) {
      bestScore = s
      bestZone = z
    }
  }
  return bestZone
}

function normalizePhone(raw: string, countryCode: string): string | null {
  const digits = toLatinDigits(raw).replace(/[^\d+]/g, '')
  const clean = digits.replace(/\D/g, '')
  if (clean.length < 7 || clean.length > 15) return null
  if (digits.startsWith('+')) return `+${clean}`
  if (clean.startsWith('00')) return `+${clean.slice(2)}`
  const cc = countryCode.replace(/\D/g, '')
  if (clean.startsWith('0') && cc) return `+${cc}${clean.slice(1)}`
  if (cc && !clean.startsWith(cc)) return `+${cc}${clean}`
  return `+${clean}`
}

function escalateConversation(
  store: StoreRecord,
  conv: ConversationRecord,
  rule: EscalationRule,
  question: string,
  replyText: string,
) {
  conv.status = 'waiting_owner'
  db.escalations.push({
    id: newId(),
    store_id: store.id,
    conversation_id: conv.id,
    rule,
    question,
    status: 'open',
    owner_answer: null,
    save_to_kb: null,
    created_at: new Date().toISOString(),
  })
  recordAudit(store.id, 'bot', 'conversation.escalate', conv.id, null, { rule })
  return { text: replyText, buttons: [] as MessageButton[] }
}

function computeTotals(store: StoreRecord, state: BotState) {
  const storeOffers = db.offers.filter((o) => o.store_id === store.id)
  const itemsOut: {
    item: BotState['items'][number]
    unitPrice: number
    listPrice: number
    offerName: string | null
    lineTotal: number
  }[] = []
  let subtotal = 0

  for (const item of state.items) {
    const prod = db.products.find((p) => p.id === item.product_id)
    const variant = db.variants.find((v) => v.id === item.variant_id)
    const eff = variant?.price_override ?? prod?.price ?? '0'
    const priced = computeVariantPrice(eff, item.product_id, item.variant_id, storeOffers)
    const lineTotal = Math.round(priced.unitPrice * item.quantity * 100) / 100
    subtotal += lineTotal
    itemsOut.push({
      item,
      unitPrice: priced.unitPrice,
      listPrice: priced.listPrice,
      offerName: priced.offerName,
      lineTotal,
    })
  }
  subtotal = Math.round(subtotal * 100) / 100

  const zone = state.zone_id ? db.zones.find((z) => z.id === state.zone_id) : null
  let deliveryFee = zone ? Number(zone.fee) : 0
  let freeDeliveryApplied = false

  if (deliveryFee > 0) {
    const freeOffer = storeOffers.find(
      (o) =>
        o.is_active &&
        o.kind === 'free_delivery' &&
        (!o.min_order_total || subtotal >= Number(o.min_order_total)),
    )
    if (freeOffer) {
      deliveryFee = 0
      freeDeliveryApplied = true
    }
  }

  const total = Math.round((subtotal + deliveryFee) * 100) / 100
  return { itemsOut, subtotal, deliveryFee, freeDeliveryApplied, total }
}

function checkDuplicateOrder(storeId: string, customerId: string, state: BotState): number | null {
  const cutoff = Date.now() - 24 * 3600 * 1000
  const sig = state.items
    .map((i) => `${i.variant_id}:${i.quantity}`)
    .sort()
    .join('|')
  for (const o of db.orders) {
    if (o.store_id !== storeId || o.customer_id !== customerId) continue
    if (o.status === 'cancelled' || o.status === 'returned') continue
    if (new Date(o.created_at).getTime() < cutoff) continue
    const oSig = o.items
      .map((i) => `${i.variant_id}:${i.quantity}`)
      .sort()
      .join('|')
    if (oSig === sig) return o.order_number
  }
  return null
}

function placeOrder(store: StoreRecord, conv: ConversationRecord, customer: CustomerRecord, state: BotState) {
  const totals = computeTotals(store, state)

  // Verify stock right before committing
  for (const line of totals.itemsOut) {
    const variant = db.variants.find((v) => v.id === line.item.variant_id)
    if (!variant || variant.stock_quantity < line.item.quantity) {
      return {
        ok: false as const,
        reason: `الكمية المتبقية من ${line.item.product_name} (${line.item.variant_name}) هي ${variant?.stock_quantity ?? 0} فقط.`,
      }
    }
  }

  const nextNum = (db.orderSeqByStore[store.id] ?? 1000) + 1
  db.orderSeqByStore[store.id] = nextNum

  const orderItems: OrderItemRecord[] = []
  for (const line of totals.itemsOut) {
    const variant = db.variants.find((v) => v.id === line.item.variant_id)!
    variant.stock_quantity -= line.item.quantity
    db.movements.push({
      id: newId(),
      store_id: store.id,
      product_id: line.item.product_id,
      variant_id: variant.id,
      delta: -line.item.quantity,
      reason: 'order',
      created_at: new Date().toISOString(),
    })
    orderItems.push({
      product_id: line.item.product_id,
      variant_id: variant.id,
      product_name: line.item.product_name,
      variant_name: line.item.variant_name === DEFAULT_VARIANT ? null : line.item.variant_name,
      quantity: line.item.quantity,
      unit_price: formatMoney(line.unitPrice),
      list_price: line.offerName ? formatMoney(line.listPrice) : null,
      notes: null,
    })
  }

  const phone = state.phone || customer.phone
  if (phone && !customer.phone) customer.phone = phone
  if (state.address && !customer.address) customer.address = state.address

  const trackingToken = `trk-${crypto.randomBytes(8).toString('hex')}`
  const now = new Date().toISOString()
  const order = {
    id: newId(),
    store_id: store.id,
    customer_id: customer.id,
    conversation_id: conv.id,
    order_number: nextNum,
    tracking_token: trackingToken,
    status: 'new' as const,
    customer_name: customer.name,
    customer_phone: phone,
    channel: conv.channel,
    delivery_address: state.address,
    zone_id: state.zone_id,
    zone_name: state.zone_name,
    delivery_fee: formatMoney(totals.deliveryFee),
    subtotal: formatMoney(totals.subtotal),
    total: formatMoney(totals.total),
    notes: null,
    duplicate_of_number: state.duplicate_of_number,
    created_by_bot: true,
    is_synthetic: false,
    items: orderItems,
    created_at: now,
    updated_at: now,
  }
  db.orders.unshift(order)
  recordAudit(store.id, 'bot', 'order.create', order.id, null, {
    order_number: order.order_number,
    total: order.total,
  })
  return { ok: true as const, order }
}

function advanceOrderState(
  store: StoreRecord,
  conv: ConversationRecord,
  customer: CustomerRecord,
  state: BotState,
): { text: string; buttons: MessageButton[] } {
  // Resolve queued items
  while (state.queue.length > 0) {
    const nextItem = state.queue[0]
    const matchedProducts = matchProduct(store.id, nextItem.product_text)
    if (matchedProducts.length === 0) {
      state.queue.shift()
      return escalateConversation(
        store,
        conv,
        'not_in_data',
        nextItem.product_text,
        `للأسف ما لقيت "${nextItem.product_text}" بالمنتجات المسجلة. حوّلت سؤالك لصاحب المتجر وراح يرد عليك قريباً.`,
      )
    }
    if (matchedProducts.length > 1) {
      state.pending = {
        kind: 'product',
        item: nextItem,
        options: matchedProducts.slice(0, 5).map((p) => ({
          id: p.id,
          title: p.name,
          product_id: p.id,
        })),
      }
      return {
        text: `أي منتج بتقصد من "${nextItem.product_text}"؟`,
        buttons: state.pending.options!.map((o) => ({ id: o.id, title: o.title })),
      }
    }

    const product = matchedProducts[0]
    const variants = matchVariants(product, nextItem)
    if (variants.length === 0) {
      const allVars = db.variants.filter((v) => v.store_id === store.id && v.product_id === product.id && v.is_active)
      state.pending = {
        kind: 'variant',
        item: nextItem,
        options: allVars.slice(0, 6).map((v) => ({
          id: v.id,
          title: v.name,
          product_id: product.id,
          variant_id: v.id,
        })),
      }
      return {
        text: `ما لقيت الخيار المطلوب لـ ${product.name}. أي خيار بتحب؟`,
        buttons: state.pending.options!.map((o) => ({ id: o.id, title: o.title })),
      }
    }

    if (variants.length > 1) {
      const inStock = variants.filter((v) => v.stock_quantity > 0)
      const list = inStock.length > 0 ? inStock : variants
      state.pending = {
        kind: 'variant',
        item: nextItem,
        options: list.slice(0, 6).map((v) => ({
          id: v.id,
          title: v.name,
          product_id: product.id,
          variant_id: v.id,
        })),
      }
      return {
        text: `أي لون أو مقاس بتحب لـ ${product.name}؟`,
        buttons: state.pending.options!.map((o) => ({ id: o.id, title: o.title })),
      }
    }

    const variant = variants[0]
    if (variant.stock_quantity < nextItem.quantity) {
      const alternatives = db.variants.filter(
        (v) => v.store_id === store.id && v.product_id === product.id && v.is_active && v.stock_quantity >= nextItem.quantity,
      )
      state.pending = {
        kind: 'stock',
        item: { ...nextItem, product_text: product.name },
        options: [
          ...alternatives.slice(0, 4).map((v) => ({
            id: v.id,
            title: v.name,
            product_id: product.id,
            variant_id: v.id,
          })),
          { id: `notify:${variant.id}`, title: 'نبّهني لما يتوفر', product_id: product.id, variant_id: variant.id },
        ],
      }
      const msg =
        variant.stock_quantity === 0
          ? `${product.name} (${variant.name}) خالص حالياً.`
          : `متاح فقط ${variant.stock_quantity} من ${product.name} (${variant.name}).`
      return {
        text: alternatives.length > 0 ? `${msg} بتحب تختار خيار تاني ولا أنبّهك لما يتوفر؟` : `${msg} بتحب أنبّهك لما يتوفر؟`,
        buttons: state.pending.options!.map((o) => ({ id: o.id, title: o.title })),
      }
    }

    // Add to confirmed draft items
    const existing = state.items.find((i) => i.variant_id === variant.id)
    if (existing) existing.quantity += nextItem.quantity
    else {
      state.items.push({
        product_id: product.id,
        variant_id: variant.id,
        product_name: product.name,
        variant_name: variant.name,
        quantity: nextItem.quantity,
      })
    }
    state.queue.shift()
  }

  if (state.items.length === 0) {
    return { text: 'أهلاً بك! شو حابب تطلب اليوم؟', buttons: [] }
  }

  // Large order quantity limit check
  const totalQty = state.items.reduce((s, i) => s + i.quantity, 0)
  if (
    state.items.some((i) => i.quantity >= store.large_order_item_qty) ||
    totalQty >= store.large_order_total_qty
  ) {
    return escalateConversation(
      store,
      conv,
      'large_order',
      `طلب بكمية كبيرة (${totalQty} قطعة)`,
      'طلبيتك كبيرة ما شاء الله! حوّلت الطلب لصاحب المتجر عشان يتواصل معك شخصياً بخصوص التجهيز والسعر.',
    )
  }

  // Check active delivery zones (PRD 4.11: missing zones -> escalate)
  const activeZones = db.zones.filter((z) => z.store_id === store.id && z.is_active)
  if (activeZones.length === 0) {
    return escalateConversation(
      store,
      conv,
      'unknown_zone',
      'المتجر لم يضف مناطق توصيل بعد',
      'تم تحويل طلبك لصاحب المتجر لتأكيد التوصيل والرد عليك.',
    )
  }

  // Ask for address/zone
  if (!state.zone_id || !state.address) {
    state.pending = { kind: 'address' }
    return {
      text: 'وين التوصيل لو سمحت؟ اكتب المنطقة والعنوان التفصيلي.',
      buttons: activeZones.slice(0, 5).map((z) => ({ id: z.id, title: z.name })),
    }
  }

  // Ask for phone
  const effectivePhone = state.phone || customer.phone
  if (!effectivePhone) {
    state.pending = { kind: 'phone' }
    return {
      text: 'ممكن رقم هاتفك للتواصل معك عند التوصيل؟',
      buttons: [],
    }
  }
  state.phone = effectivePhone

  // Compute totals & check large order amount
  const totals = computeTotals(store, state)
  if (totals.total >= store.large_order_amount) {
    return escalateConversation(
      store,
      conv,
      'large_order',
      `طلب بمبلغ ${formatMoney(totals.total)} ${store.currency}`,
      'قيمة الطلب كبيرة! حوّلت الطلب لصاحب المتجر للتأكيد والتواصل معك.',
    )
  }

  // Duplicate check
  const dupNum = checkDuplicateOrder(store.id, customer.id, state)
  if (dupNum && !state.duplicate_of_number) {
    state.pending = { kind: 'duplicate_confirm' }
    state.duplicate_of_number = dupNum
    return {
      text: `عندك طلب نفس المنتجات مسجّل خلال آخر 24 ساعة (طلب #${dupNum}). بتحب تسجّل هذا كطلب جديد؟`,
      buttons: [
        { id: 'dup_yes', title: 'نعم، طلب جديد' },
        { id: 'dup_no', title: 'لا، إلغاء' },
      ],
    }
  }

  // Confirmation prompt
  state.pending = { kind: 'confirm' }
  const lines = totals.itemsOut
    .map((l) => {
      const vLabel = l.item.variant_name === DEFAULT_VARIANT ? '' : ` (${l.item.variant_name})`
      return `• ${l.item.quantity} × ${l.item.product_name}${vLabel} = ${formatMoney(l.lineTotal)} ${store.currency}`
    })
    .join('\n')
  const deliveryLine = totals.freeDeliveryApplied
    ? 'التوصيل: مجاني (ضمن العرض)'
    : `التوصيل (${state.zone_name}): ${formatMoney(totals.deliveryFee)} ${store.currency}`

  return {
    text: `ملخص طلبك:\n${lines}\n${deliveryLine}\nالمجموع الكلي: ${formatMoney(totals.total)} ${store.currency}\nالعنوان: ${state.address}\nالهاتف: ${state.phone}\n\nبأكّد الطلب؟`,
    buttons: [
      { id: 'confirm_yes', title: 'نعم، أكّد الطلب' },
      { id: 'confirm_no', title: 'إلغاء' },
    ],
  }
}

export async function handleInboundCustomerMessage(
  store: StoreRecord,
  conv: ConversationRecord,
  customer: CustomerRecord,
  text: string,
): Promise<{ text: string; buttons: MessageButton[] } | null> {
  if (!store.bot_enabled || store.suspended_at || conv.bot_paused || conv.status === 'owner' || conv.status === 'waiting_owner' || conv.status === 'closed') {
    return null
  }

  const state: BotState = conv.bot_state || emptyBotState()
  const norm = normalizeArabic(text)

  // 1. Forced keyword escalation rules FIRST (always wins, no LLM needed)
  const kwRule = keywordRule(text)
  if (kwRule) {
    const messages: Record<EscalationRule, string> = {
      human_requested: 'تمام، حوّلت المحادثة لصاحب المتجر وراح يتواصل معك بأقرب وقت.',
      complaint: 'نعتذر منك جداً! تم تحويل رسالتك لصاحب المتجر فوراً لمتابعتها وحلها معك.',
      allergy_ingredients: 'تم تحويل سؤالك لصاحب المتجر للتأكد من المكونات والرد عليك بدقة.',
      discount: 'بخصوص الأسعار الخاصة والخصومات، حوّلت طلبك لصاحب المتجر وراح يرد عليك.',
      large_order: 'طلبيتك كبيرة! حوّلتها لصاحب المتجر للتنسيق معك مباشرة.',
      return_request: 'تم تحويل طلب التبديل/الإرجاع لصاحب المتجر للمتابعة معك.',
      order_status: 'حوّلت استفسارك عن حالة الطلب لصاحب المتجر ليتأكدلك ويرد عليك.',
      unknown_zone: 'تم تحويل طلبك لصاحب المتجر.',
      not_in_data: 'حوّلت سؤالك لصاحب المتجر.',
      llm_failure: 'تم تحويل رسالتك لصاحب المتجر.',
    }
    const reply = escalateConversation(store, conv, kwRule, text, messages[kwRule])
    conv.bot_state = state
    saveState()
    return reply
  }

  // 2. Fast-path pending interaction handling (buttons / direct answers)
  if (state.pending) {
    if (state.pending.kind === 'confirm' || state.pending.kind === 'duplicate_confirm') {
      if (/^(نعم|اكد|تأكيد|تاكيد|موافق|تمام|اوك|ok|yes|نعم، أكّد الطلب|نعم، طلب جديد)/.test(norm)) {
        const res = placeOrder(store, conv, customer, state)
        if (!res.ok) {
          conv.bot_state = emptyBotState()
          saveState()
          return { text: `عذراً، ${res.reason}`, buttons: [] }
        }
        conv.bot_state = emptyBotState()
        saveState()
        return {
          text: `تم تسجيل طلبك رقم #${res.order.order_number} بنجاح!\nالمجموع: ${res.order.total} ${store.currency}\nتقدر تتابع حالة طلبك من الرابط:\n/track/${res.order.tracking_token}`,
          buttons: [],
        }
      }
      if (/^(لا|إلغاء|الغاء|بطلت|no|cancel)/.test(norm)) {
        conv.bot_state = emptyBotState()
        saveState()
        return { text: 'تم إلغاء المسودة. إذا حابب تطلب أي إشي تاني، أنا بالخدمة!', buttons: [] }
      }
    }

    if (state.pending.kind === 'product' && state.pending.item && state.pending.options) {
      const opt = state.pending.options.find(
        (o) => normalizeArabic(o.title) === norm || scoreTextMatch(text, o.title) >= 0.75,
      )
      if (opt) {
        state.queue[0] = { ...state.pending.item, product_text: opt.title }
        state.pending = null
        const out = advanceOrderState(store, conv, customer, state)
        conv.bot_state = state
        saveState()
        return out
      }
    }

    if (state.pending.kind === 'variant' && state.pending.item && state.pending.options) {
      const opt = state.pending.options.find(
        (o) => normalizeArabic(o.title) === norm || scoreTextMatch(text, o.title) >= 0.75,
      )
      if (opt && opt.variant_id) {
        const variant = db.variants.find((v) => v.id === opt.variant_id)
        if (variant) {
          state.queue[0] = {
            ...state.pending.item,
            color: variant.options.color ?? null,
            size: variant.options.size ?? null,
          }
          state.pending = null
          const out = advanceOrderState(store, conv, customer, state)
          conv.bot_state = state
          saveState()
          return out
        }
      }
    }

    if (state.pending.kind === 'stock' && state.pending.options) {
      if (norm.includes('نبه') || norm.includes('نبّه')) {
        const notifyOpt = state.pending.options.find((o) => o.id.startsWith('notify:'))
        if (notifyOpt?.variant_id) {
          db.interests.push({
            id: newId(),
            store_id: store.id,
            customer_id: customer.id,
            variant_id: notifyOpt.variant_id,
            notified_at: null,
            created_at: new Date().toISOString(),
          })
        }
        state.queue.shift()
        state.pending = null
        const reply =
          state.items.length > 0
            ? advanceOrderState(store, conv, customer, state)
            : { text: 'تمام، سجّلت طلب التنبيه وراح نخبرك أول ما يتوفر!', buttons: [] }
        conv.bot_state = state
        saveState()
        return reply
      }
      const alt = state.pending.options.find(
        (o) => !o.id.startsWith('notify:') && (normalizeArabic(o.title) === norm || scoreTextMatch(text, o.title) >= 0.75),
      )
      if (alt && alt.variant_id && state.pending.item) {
        const variant = db.variants.find((v) => v.id === alt.variant_id)
        if (variant) {
          state.queue[0] = {
            ...state.pending.item,
            color: variant.options.color ?? null,
            size: variant.options.size ?? null,
          }
          state.pending = null
          const out = advanceOrderState(store, conv, customer, state)
          conv.bot_state = state
          saveState()
          return out
        }
      }
    }

    if (state.pending.kind === 'phone') {
      const phone = normalizePhone(text, store.phone_country_code)
      if (phone) {
        state.phone = phone
        customer.phone = phone
        state.pending = null
        const out = advanceOrderState(store, conv, customer, state)
        conv.bot_state = state
        saveState()
        return out
      }
    }

    if (state.pending.kind === 'address') {
      const zone = matchZone(store.id, text)
      const activeZones = db.zones.filter((z) => z.store_id === store.id && z.is_active)
      if (zone) {
        state.zone_id = zone.id
        state.zone_name = zone.name
        state.address = text.trim()
        state.pending = null
        const out = advanceOrderState(store, conv, customer, state)
        conv.bot_state = state
        saveState()
        return out
      }
      // If text looks like a city/address outside delivery zones and didn't mention a product:
      if (!isCatalogQuestion(text) && activeZones.length > 0) {
        const names = activeZones.map((z) => z.name).join('، ')
        conv.bot_state = state
        saveState()
        return {
          text: `نعتذر، حالياً التوصيل متوفر فقط للمناطق التالية: ${names}. إذا بتحب تغيّر المنطقة أو تختار الاستلام من المحل، خبرني.`,
          buttons: activeZones.slice(0, 5).map((z) => ({ id: z.id, title: z.name })),
        }
      }
    }
  }

  // 3. Call Gemini for structured extraction & intent analysis
  const recentMsgs = db.messages
    .filter((m) => m.conversation_id === conv.id)
    .slice(-6)
    .map((m) => `${m.sender}: ${m.content}`)
    .join('\n')

  let analysis
  try {
    analysis = await analyzeCustomerMessage({
      storeName: store.name,
      currency: store.currency,
      productsCatalog: catalogSummary(store.id),
      zonesList: zonesSummary(store.id),
      draftSummary: state.items.length
        ? state.items.map((i) => `${i.quantity}x ${i.product_name} (${i.variant_name})`).join(', ')
        : 'لا يوجد',
      historySummary: recentMsgs || 'بداية المحادثة',
      customerText: text,
    })
  } catch (err) {
    console.warn('[OrderFlow] Gemini analysis failed, escalating conversation:', (err as Error).message)
    const reply = escalateConversation(
      store,
      conv,
      'llm_failure',
      text,
      'تم تحويل رسالتك لصاحب المتجر للمتابعة والرد عليك في أقرب وقت.',
    )
    conv.bot_state = state
    saveState()
    return reply
  }

  // Update customer metadata if extracted
  if (analysis.customer_name && (!customer.name || customer.name === 'عميل تجريبي')) {
    customer.name = analysis.customer_name
  }
  if (analysis.phone) {
    const ph = normalizePhone(analysis.phone, store.phone_country_code)
    if (ph) {
      state.phone = ph
      customer.phone = ph
    }
  }
  if (analysis.zone_text || analysis.address) {
    const z = matchZone(store.id, `${analysis.zone_text ?? ''} ${analysis.address ?? ''}`)
    if (z) {
      state.zone_id = z.id
      state.zone_name = z.name
      state.address = analysis.address || analysis.zone_text || z.name
    } else if (analysis.zone_text && analysis.items.length === 0) {
      const activeZones = db.zones.filter((zo) => zo.store_id === store.id && zo.is_active)
      if (activeZones.length > 0) {
        const names = activeZones.map((zo) => zo.name).join('، ')
        conv.bot_state = state
        saveState()
        return {
          text: `نعتذر، التوصيل غير متوفر لمنطقة "${analysis.zone_text}". المناطق المتوفرة هي: ${names}.`,
          buttons: activeZones.slice(0, 5).map((zo) => ({ id: zo.id, title: zo.name })),
        }
      }
    }
  }

  if (analysis.sensitive_reason) {
    const reply = escalateConversation(
      store,
      conv,
      analysis.sensitive_reason,
      text,
      'تم تحويل طلبك لصاحب المتجر للرد عليك شخصياً في أقرب وقت.',
    )
    conv.bot_state = state
    saveState()
    return reply
  }

  if (analysis.intent === 'cancel') {
    conv.bot_state = emptyBotState()
    saveState()
    return { text: 'تم إلغاء الطلب الحالي. إذا حابب تطلب إشي تاني، أهلاً وسهلاً!', buttons: [] }
  }

  if (analysis.intent === 'chitchat' && analysis.items.length === 0 && !state.pending) {
    conv.bot_state = state
    saveState()
    return { text: analysis.chitchat_reply || `أهلاً بك في ${store.name}! كيف بقدر أساعدك اليوم؟`, buttons: [] }
  }

  if (analysis.intent === 'question' && analysis.items.length === 0) {
    try {
      const qa = await answerCustomerQuestion({
        storeName: store.name,
        currency: store.currency,
        catalogText: catalogSummary(store.id),
        zonesText: zonesSummary(store.id),
        kbText: kbSummary(store.id),
        question: text,
      })
      if (qa.answered && qa.reply) {
        conv.bot_state = state
        saveState()
        return { text: qa.reply, buttons: [] }
      }
    } catch (err) {
      console.warn('[OrderFlow] Gemini Q&A failed:', (err as Error).message)
    }
    const reply = escalateConversation(
      store,
      conv,
      'not_in_data',
      text,
      'ما عندي معلومة مؤكدة عن هالسؤال، حوّلته لصاحب المتجر وراح يرد عليك قريباً.',
    )
    conv.bot_state = state
    saveState()
    return reply
  }

  if (analysis.items.length > 0) {
    for (const item of analysis.items) {
      state.queue.push(item)
    }
  }

  const out = advanceOrderState(store, conv, customer, state)
  conv.bot_state = state
  saveState()
  return out
}
