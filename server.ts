import 'dotenv/config'
import express, { type NextFunction, type Request, type Response } from 'express'
import multer from 'multer'
import crypto from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { normalizeArabic, scoreTextMatch, toLatinDigits } from './server/arabic.ts'
import { handleInboundCustomerMessage } from './server/chatEngine.ts'
import { answerDashboardAssistant, parseOwnerStockCommand } from './server/llm.ts'
import {
  ALLOWED_NEXT,
  applyImportPlan,
  beginMutation,
  buildVariantName,
  computeForecast,
  computeLowStock,
  computeSalesReport,
  computeStockByProduct,
  db,
  emptyBotState,
  endMutation,
  flushRemoteSync,
  formatMoney,
  getOfferStatus,
  getOrderOut,
  getStoreProductsOut,
  hashPassword,
  hasPendingRemoteSync,
  initRemoteStore,
  isInstantAccountEmail,
  newId,
  parseImportSpreadsheet,
  recordAudit,
  refreshRemoteState,
  saveState,
  signToken,
  verifyPassword,
  verifyToken,
} from './server/store.ts'
import type {
  ChannelConnection,
  ConversationMode,
  ConversationRecord,
  OfferKind,
  OrderStatus,
  StoreRecord,
  UserRecord,
  VariantRecord,
} from './server/types.ts'

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME)
const useTelegramWebhook = isServerless || process.env.TELEGRAM_MODE === 'webhook'
const PORT = process.env.RENDER && process.env.PORT ? Number(process.env.PORT) : 3000
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })

interface AuthedRequest extends Request {
  user?: UserRecord
  store?: StoreRecord
}

function makeSessionPayload(user: UserRecord) {
  const access_token = signToken({ sub: user.id, email: user.email, isAdmin: user.isAdmin, iat: Date.now() })
  return {
    access_token,
    token_type: 'bearer',
    expires_in: 86400 * 7,
    user: {
      id: user.id,
      email: user.email,
      aud: 'authenticated',
      role: 'authenticated',
    },
  }
}

function getBearerToken(req: Request): string | null {
  const auth = req.headers.authorization
  if (!auth || !auth.startsWith('Bearer ')) return null
  return auth.slice(7).trim() || null
}

const supabaseUserCache = new Map<string, { id: string; email: string; expiresAt: number }>()

async function verifySupabaseToken(token: string): Promise<{ id: string; email: string } | null> {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || ''
  if (!supabaseUrl || !anonKey) return null

  const cacheKey = crypto.createHash('sha256').update(token).digest('hex')
  const cached = supabaseUserCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return { id: cached.id, email: cached.email }
  }

  try {
    const resp = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${token}`,
      },
    })
    if (!resp.ok) return null
    const data = (await resp.json()) as { id?: string; email?: string }
    if (!data?.id) return null
    const userInfo = { id: data.id, email: data.email ?? 'user@orderflow.app' }
    supabaseUserCache.set(cacheKey, { ...userInfo, expiresAt: Date.now() + 60_000 })
    return userInfo
  } catch {
    return null
  }
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = getBearerToken(req)
  if (!token) return res.status(401).json({ detail: 'انتهت الجلسة، سجّل الدخول من جديد' })

  const payload = verifyToken<{ sub?: string; email?: string }>(token)
  if (payload?.sub) {
    const user = db.users.find((u) => u.id === payload.sub)
    if (user) {
      req.user = user
      return next()
    }
  }

  const verified = await verifySupabaseToken(token)
  if (verified) {
    let user = db.users.find((u) => u.id === verified.id)
    if (!user) {
      user = {
        id: verified.id,
        email: verified.email,
        passwordHash: '',
        isAdmin: false,
        createdAt: new Date().toISOString(),
      }
      db.users.push(user)
      saveState()
    }
    req.user = user
    return next()
  }

  return res.status(401).json({ detail: 'انتهت الجلسة، سجّل الدخول من جديد' })
}

function requireStore(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ detail: 'غير مصرح' })
  const store = db.stores.find((s) => s.ownerUserId === req.user!.id)
  if (!store) return res.status(404).json({ detail: 'لا يوجد متجر لهذا الحساب' })
  req.store = store
  return next()
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user?.isAdmin) return res.status(403).json({ detail: 'صلاحيات الأدمن مطلوبة' })
  return next()
}

function conversationMode(conv: ConversationRecord): ConversationMode {
  if (conv.status === 'closed') return 'closed'
  if (conv.status === 'waiting_owner') return 'waiting_owner'
  if (conv.status === 'owner') return 'owner'
  if (conv.bot_paused) return 'paused'
  return 'bot'
}

function conversationDetailOut(storeId: string, conv: ConversationRecord) {
  const customer = db.customers.find((c) => c.id === conv.customer_id && c.store_id === storeId)
  const escalations = db.escalations
    .filter((e) => e.store_id === storeId && e.conversation_id === conv.id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
  const messages = db.messages
    .filter((m) => m.store_id === storeId && m.conversation_id === conv.id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))

  const st = conv.bot_state
  const hasDraft = Boolean(st && (st.items.length || st.queue.length || st.pending))
  return {
    id: conv.id,
    channel: conv.channel,
    mode: conversationMode(conv),
    customer_name: customer?.name ?? null,
    customer_phone: customer?.phone ?? null,
    can_reply: conv.status !== 'closed',
    draft: hasDraft
      ? {
          items: st.items.map((i) => ({
            product_name: i.product_name,
            variant_name: i.variant_name,
            quantity: i.quantity,
          })),
          unresolved: st.queue.length + (st.pending?.item ? 1 : 0),
          address: st.address,
          zone_name: st.zone_name,
          phone: st.phone,
          waiting_for: st.pending?.kind ?? null,
        }
      : null,
    escalations: escalations.map((e) => ({
      id: e.id,
      rule: e.rule,
      question: e.question,
      status: e.status,
      owner_answer: e.owner_answer,
      save_to_kb: e.save_to_kb,
      created_at: e.created_at,
    })),
    messages: messages.map((m) => ({
      id: m.id,
      sender: m.sender,
      content: m.content,
      created_at: m.created_at,
    })),
  }
}

function storeOut(s: StoreRecord) {
  return {
    id: s.id,
    name: s.name,
    phone: s.phone,
    currency: s.currency,
    phone_country_code: s.phone_country_code,
    timezone: s.timezone,
    bot_enabled: s.bot_enabled,
    suspended_at: s.suspended_at,
    created_at: s.created_at,
  }
}

function offerOut(storeId: string, o: typeof db.offers[number]) {
  const prod = o.product_id ? db.products.find((p) => p.id === o.product_id && p.store_id === storeId) : null
  const variant = o.variant_id ? db.variants.find((v) => v.id === o.variant_id && v.store_id === storeId) : null
  return {
    id: o.id,
    name: o.name,
    kind: o.kind,
    product_id: o.product_id,
    variant_id: o.variant_id,
    product_name: prod?.name ?? null,
    variant_name: variant?.name ?? null,
    percent: o.percent,
    fixed_price: o.fixed_price,
    min_order_total: o.min_order_total,
    starts_at: o.starts_at,
    ends_at: o.ends_at,
    is_active: o.is_active,
    status: getOfferStatus(o),
  }
}

function normalizeStorePhone(raw: string | null | undefined, countryCode: string): string | null {
  if (!raw) return null
  const clean = toLatinDigits(raw).replace(/\D/g, '')
  if (!clean) return null
  const cc = countryCode.replace(/\D/g, '')
  if (raw.trim().startsWith('+')) return `+${clean}`
  if (clean.startsWith('0') && cc) return `+${cc}${clean.slice(1)}`
  if (cc && !clean.startsWith(cc)) return `+${cc}${clean}`
  return `+${clean}`
}

export function createApp(options?: { startPolling?: boolean }) {
  const app = express()
  app.use(express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      ;(req as Request & { rawBody?: Buffer }).rawBody = buf
    },
  }))

  // On serverless (Vercel), refresh state from Postgres before each API/webhook request
  // and flush any pending write before sending the response so nothing is lost on freeze.
  app.use(['/api', '/webhooks'], async (_req, res, next) => {
    if (!isServerless) return next()
    try {
      await initRemoteStore()
      await refreshRemoteState()
    } catch (err) {
      console.warn('[OrderFlow] Serverless DB refresh warning:', err instanceof Error ? err.message : err)
    }

    const isMutation = _req.method !== 'GET' && _req.method !== 'HEAD' && _req.method !== 'OPTIONS'
    let released = false
    const releaseMutation = () => {
      if (isMutation && !released) {
        released = true
        endMutation()
      }
    }
    if (isMutation) beginMutation()
    res.on('close', releaseMutation)

    const origEnd = res.end.bind(res) as (...args: unknown[]) => Response
    let ended = false
    res.end = ((...args: unknown[]) => {
      if (ended) return res
      ended = true
      if (hasPendingRemoteSync()) {
        flushRemoteSync()
          .catch(() => undefined)
          .finally(() => {
            releaseMutation()
            origEnd(...args)
          })
        return res
      }
      releaseMutation()
      return origEnd(...args)
    }) as typeof res.end

    next()
  })

  app.get('/health', (_req, res) => {
    res.type('text/plain').send('ok')
  })

  // --- Auth endpoints (for local mode without external Supabase env) ---
  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase()
    const password = String(req.body?.password ?? '')
    const instant = isInstantAccountEmail(email)
    const user = db.users.find((u) => u.email.toLowerCase() === email)
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(400).json({ detail: 'Invalid login credentials', instant })
    }
    return res.json({ session: makeSessionPayload(user), instant })
  })

  app.post('/api/auth/signup', (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase()
    const password = String(req.body?.password ?? '')
    const instant = isInstantAccountEmail(email)
    if (!email || !email.includes('@')) return res.status(400).json({ detail: 'الإيميل غير صحيح', instant })
    if (password.length < 6) return res.status(400).json({ detail: 'Password should be at least 6 characters', instant })
    const existing = db.users.find((u) => u.email.toLowerCase() === email)
    if (existing) {
      if (instant && verifyPassword(password, existing.passwordHash)) {
        return res.json({ session: makeSessionPayload(existing), instant: true })
      }
      return res.status(400).json({ detail: 'User already registered', instant })
    }
    const user: UserRecord = {
      id: newId(),
      email,
      passwordHash: hashPassword(password),
      isAdmin: false,
      createdAt: new Date().toISOString(),
    }
    db.users.push(user)
    saveState()
    return res.status(201).json({ session: makeSessionPayload(user), instant })
  })

  app.get('/api/auth/session', requireAuth, (req: AuthedRequest, res) => {
    return res.json({ user: { id: req.user!.id, email: req.user!.email } })
  })

  app.post('/api/auth/reset-password', (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase()
    return res.json({ ok: true, instant: isInstantAccountEmail(email) })
  })

  app.post('/api/auth/update-user', requireAuth, (req: AuthedRequest, res) => {
    const password = String(req.body?.password ?? '')
    if (password.length < 6) return res.status(400).json({ detail: 'Password should be at least 6 characters' })
    req.user!.passwordHash = hashPassword(password)
    saveState()
    return res.json({ user: { id: req.user!.id, email: req.user!.email } })
  })

  // --- /api/me ---
  app.get('/api/me', requireAuth, (req: AuthedRequest, res) => {
    const store = db.stores.find((s) => s.ownerUserId === req.user!.id)
    return res.json({
      user_id: req.user!.id,
      email: req.user!.email,
      store_id: store?.id ?? null,
      is_admin: req.user!.isAdmin,
    })
  })

  // --- /api/store ---
  app.get('/api/store', requireAuth, requireStore, (req: AuthedRequest, res) => {
    return res.json(storeOut(req.store!))
  })

  app.post('/api/store', requireAuth, (req: AuthedRequest, res) => {
    if (db.stores.some((s) => s.ownerUserId === req.user!.id)) {
      return res.status(409).json({ detail: 'الحساب عنده متجر مسجل بالفعل' })
    }
    const name = String(req.body?.name ?? '').trim()
    if (!name) return res.status(422).json({ detail: 'اسم المتجر مطلوب' })
    const currency = String(req.body?.currency ?? 'ILS').trim().toUpperCase() || 'ILS'
    const phoneCountryCode = toLatinDigits(String(req.body?.phone_country_code ?? '970')).replace(/\D/g, '') || '970'
    const phone = req.body?.phone ? String(req.body.phone).trim() : null

    const store: StoreRecord = {
      id: newId(),
      ownerUserId: req.user!.id,
      name,
      phone,
      currency,
      phone_country_code: phoneCountryCode,
      timezone: 'Asia/Jerusalem',
      bot_enabled: true,
      is_demo: false,
      suspended_at: null,
      large_order_item_qty: 10,
      large_order_total_qty: 20,
      large_order_amount: 1000,
      created_at: new Date().toISOString(),
    }
    db.stores.push(store)
    db.channels[store.id] = {
      telegram_bot_username: null,
      telegram_connected: false,
      whatsapp_connected: false,
      whatsapp_display_phone: null,
      whatsapp_verified_name: null,
      owner_telegram_linked: false,
    }
    db.orderSeqByStore[store.id] = 1000
    recordAudit(store.id, 'owner', 'store.create', store.id, null, { name: store.name })
    saveState()
    return res.status(201).json(storeOut(store))
  })

  app.patch('/api/store', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const store = req.store!
    const before = { name: store.name, bot_enabled: store.bot_enabled }
    if (typeof req.body?.name === 'string' && req.body.name.trim()) store.name = req.body.name.trim()
    if ('phone' in req.body) store.phone = req.body.phone ? String(req.body.phone).trim() : null
    if (typeof req.body?.currency === 'string' && req.body.currency.trim()) store.currency = req.body.currency.trim().toUpperCase()
    if (typeof req.body?.phone_country_code === 'string' && req.body.phone_country_code.trim()) {
      store.phone_country_code = toLatinDigits(req.body.phone_country_code).replace(/\D/g, '') || store.phone_country_code
    }
    if (typeof req.body?.bot_enabled === 'boolean') {
      if (req.body.bot_enabled && store.suspended_at) {
        return res.status(403).json({ detail: 'المتجر موقوف من إدارة المنصة، ما بتقدر تشغّل الرد الآلي' })
      }
      store.bot_enabled = req.body.bot_enabled
    }
    recordAudit(store.id, 'owner', 'store.update', store.id, before, { name: store.name, bot_enabled: store.bot_enabled })
    saveState()
    return res.json(storeOut(store))
  })

  // --- Owner Telegram Notifications ---
  app.get('/api/store/telegram', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const ch = db.channels[req.store!.id]
    return res.json({ available: true, linked: Boolean(ch?.owner_telegram_linked) })
  })

  app.post('/api/store/telegram/link', requireAuth, requireStore, (req: AuthedRequest, res) => {
    return res.json({ url: `https://t.me/OrderFlowNotifyBot?start=${req.store!.id.slice(0, 8)}`, expires_in: 600 })
  })

  app.post('/api/store/telegram/verify', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const ch = (db.channels[req.store!.id] ??= {
      telegram_connected: false,
      whatsapp_connected: false,
      whatsapp_display_phone: null,
      whatsapp_verified_name: null,
      owner_telegram_linked: false,
    })
    ch.owner_telegram_linked = true
    saveState()
    return res.json({ available: true, linked: true })
  })

  app.post('/api/store/telegram/test', requireAuth, requireStore, (_req, res) => {
    return res.status(204).end()
  })

  app.delete('/api/store/telegram', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const ch = db.channels[req.store!.id]
    if (ch) ch.owner_telegram_linked = false
    saveState()
    return res.json({ available: true, linked: false })
  })

  // --- Products & Variants ---
  app.get('/api/products', requireAuth, requireStore, (req: AuthedRequest, res) => {
    return res.json(getStoreProductsOut(req.store!.id))
  })

  app.post('/api/products', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const store = req.store!
    const name = String(req.body?.name ?? '').replace(/\s+/g, ' ').trim()
    const priceNum = Number(toLatinDigits(String(req.body?.price ?? '')))
    const variantsIn = Array.isArray(req.body?.variants) ? req.body.variants : []
    if (!name) return res.status(422).json({ detail: 'اسم المنتج مطلوب' })
    if (!Number.isFinite(priceNum) || priceNum < 0) return res.status(422).json({ detail: 'السعر غير صحيح' })
    if (variantsIn.length === 0) return res.status(422).json({ detail: 'لازم تضيف نسخة واحدة على الأقل' })

    if (db.products.some((p) => p.store_id === store.id && p.is_active && normalizeArabic(p.name) === normalizeArabic(name))) {
      return res.status(409).json({ detail: 'في منتج مسجّل بهالاسم من قبل' })
    }

    const productId = newId()
    const product = {
      id: productId,
      store_id: store.id,
      name,
      category: req.body?.category ? String(req.body.category).trim() : null,
      description: req.body?.description ? String(req.body.description).trim() : null,
      aliases: [] as string[],
      price: formatMoney(priceNum),
      is_active: true,
      created_at: new Date().toISOString(),
    }

    const newVariants: VariantRecord[] = []
    const seenNames = new Set<string>()
    for (const v of variantsIn) {
      const options: Record<string, string> = {}
      if (v.color && String(v.color).trim()) options.color = toLatinDigits(String(v.color).trim())
      if (v.size && String(v.size).trim()) options.size = toLatinDigits(String(v.size).trim())
      const vName = buildVariantName(options)
      const vNorm = normalizeArabic(vName)
      if (seenNames.has(vNorm)) {
        return res.status(422).json({ detail: 'في نسختين بنفس اللون والمقاس' })
      }
      seenNames.add(vNorm)
      const qty = Math.max(0, Math.floor(Number(v.quantity ?? 0)))
      const po = v.price_override !== null && v.price_override !== undefined && String(v.price_override).trim() !== ''
        ? formatMoney(Number(toLatinDigits(String(v.price_override))))
        : null
      const vid = newId()
      newVariants.push({
        id: vid,
        product_id: productId,
        store_id: store.id,
        name: vName,
        options,
        sku: v.sku ? String(v.sku).trim() : null,
        price_override: po,
        stock_quantity: qty,
        low_stock_threshold: 5,
        is_active: true,
      })
    }

    db.products.push(product)
    for (const nv of newVariants) {
      db.variants.push(nv)
      if (nv.stock_quantity > 0) {
        db.movements.push({
          id: newId(),
          store_id: store.id,
          product_id: productId,
          variant_id: nv.id,
          delta: nv.stock_quantity,
          reason: 'manual',
          created_at: new Date().toISOString(),
        })
      }
    }
    recordAudit(store.id, 'owner', 'product.create', productId, null, { name: product.name, price: product.price })
    saveState()
    const created = getStoreProductsOut(store.id).find((p) => p.id === productId)
    return res.status(201).json(created)
  })

  app.post('/api/products/:id/variants', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const store = req.store!
    const product = db.products.find((p) => p.id === req.params.id && p.store_id === store.id && p.is_active)
    if (!product) return res.status(404).json({ detail: 'المنتج غير موجود' })

    const options: Record<string, string> = {}
    if (req.body?.color && String(req.body.color).trim()) options.color = toLatinDigits(String(req.body.color).trim())
    if (req.body?.size && String(req.body.size).trim()) options.size = toLatinDigits(String(req.body.size).trim())
    const vName = buildVariantName(options)

    if (
      db.variants.some(
        (v) =>
          v.store_id === store.id &&
          v.product_id === product.id &&
          v.is_active &&
          normalizeArabic(v.name) === normalizeArabic(vName),
      )
    ) {
      return res.status(409).json({ detail: 'هالنسخة موجودة بالفعل لهالمنتج' })
    }

    const qty = Math.max(0, Math.floor(Number(req.body?.quantity ?? 0)))
    const po =
      req.body?.price_override !== null &&
      req.body?.price_override !== undefined &&
      String(req.body.price_override).trim() !== ''
        ? formatMoney(Number(toLatinDigits(String(req.body.price_override))))
        : null

    const nv: VariantRecord = {
      id: newId(),
      product_id: product.id,
      store_id: store.id,
      name: vName,
      options,
      sku: req.body?.sku ? String(req.body.sku).trim() : null,
      price_override: po,
      stock_quantity: qty,
      low_stock_threshold: 5,
      is_active: true,
    }
    db.variants.push(nv)
    if (qty > 0) {
      db.movements.push({
        id: newId(),
        store_id: store.id,
        product_id: product.id,
        variant_id: nv.id,
        delta: qty,
        reason: 'manual',
        created_at: new Date().toISOString(),
      })
    }
    recordAudit(store.id, 'owner', 'variant.create', nv.id, null, { name: nv.name, quantity: qty })
    saveState()
    return res.status(201).json(getStoreProductsOut(store.id).find((p) => p.id === product.id))
  })

  app.patch('/api/products/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const store = req.store!
    const product = db.products.find((p) => p.id === req.params.id && p.store_id === store.id && p.is_active)
    if (!product) return res.status(404).json({ detail: 'المنتج غير موجود' })
    const before = { price: product.price }
    if (req.body?.price !== undefined) {
      const p = Number(toLatinDigits(String(req.body.price)))
      if (!Number.isFinite(p) || p < 0) return res.status(422).json({ detail: 'السعر غير صحيح' })
      product.price = formatMoney(p)
    }
    recordAudit(store.id, 'owner', 'product.update', product.id, before, { price: product.price })
    saveState()
    return res.json(getStoreProductsOut(store.id).find((p) => p.id === product.id))
  })

  app.delete('/api/products/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const store = req.store!
    const product = db.products.find((p) => p.id === req.params.id && p.store_id === store.id && p.is_active)
    if (!product) return res.status(404).json({ detail: 'المنتج غير موجود' })
    product.is_active = false
    for (const v of db.variants) {
      if (v.product_id === product.id && v.store_id === store.id) v.is_active = false
    }
    recordAudit(store.id, 'owner', 'product.delete', product.id, { name: product.name }, null)
    saveState()
    return res.status(204).end()
  })

  app.patch('/api/variants/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const store = req.store!
    const v = db.variants.find((x) => x.id === req.params.id && x.store_id === store.id && x.is_active)
    if (!v) return res.status(404).json({ detail: 'النسخة غير موجودة' })
    const before = { stock_quantity: v.stock_quantity, price_override: v.price_override, low_stock_threshold: v.low_stock_threshold }

    if (typeof req.body?.stock_quantity === 'number') {
      const nextStock = Math.max(0, Math.floor(req.body.stock_quantity))
      const delta = nextStock - v.stock_quantity
      v.stock_quantity = nextStock
      if (delta !== 0) {
        db.movements.push({
          id: newId(),
          store_id: store.id,
          product_id: v.product_id,
          variant_id: v.id,
          delta,
          reason: 'manual',
          created_at: new Date().toISOString(),
        })
      }
    }
    if ('price_override' in req.body) {
      v.price_override =
        req.body.price_override === null || req.body.price_override === ''
          ? null
          : formatMoney(Number(toLatinDigits(String(req.body.price_override))))
    }
    if (typeof req.body?.low_stock_threshold === 'number') {
      v.low_stock_threshold = Math.max(0, Math.floor(req.body.low_stock_threshold))
    }

    recordAudit(store.id, 'owner', 'variant.update', v.id, before, {
      stock_quantity: v.stock_quantity,
      price_override: v.price_override,
      low_stock_threshold: v.low_stock_threshold,
    })
    saveState()
    const outProd = getStoreProductsOut(store.id).find((p) => p.id === v.product_id)
    const outVar = outProd?.variants.find((x) => x.id === v.id)
    return res.json(outVar)
  })

  app.delete('/api/variants/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const store = req.store!
    const v = db.variants.find((x) => x.id === req.params.id && x.store_id === store.id && x.is_active)
    if (!v) return res.status(404).json({ detail: 'النسخة غير موجودة' })
    v.is_active = false
    recordAudit(store.id, 'owner', 'variant.delete', v.id, { name: v.name }, null)
    saveState()
    return res.status(204).end()
  })

  app.post('/api/products/import/preview', requireAuth, requireStore, upload.single('file'), (req: AuthedRequest, res) => {
    if (!req.file) return res.status(400).json({ detail: 'ارفع ملف إكسل أو CSV' })
    try {
      const plan = parseImportSpreadsheet(req.store!.id, req.file.originalname, req.file.buffer)
      return res.json({
        total_rows: plan.total_rows,
        valid_rows: plan.valid_rows,
        errors: plan.errors,
        products: plan.products.map((p) => ({
          name: p.name,
          price: p.price,
          category: p.category,
          is_new: p.is_new,
          variants: p.variants.map((v) => ({
            row: v.row,
            name: v.name,
            quantity: v.quantity,
            current_quantity: v.current_quantity,
            price_override: v.price_override,
            sku: v.sku,
          })),
        })),
      })
    } catch (err) {
      return res.status(400).json({ detail: (err as Error).message })
    }
  })

  app.post('/api/products/import/confirm', requireAuth, requireStore, upload.single('file'), (req: AuthedRequest, res) => {
    if (!req.file) return res.status(400).json({ detail: 'ارفع ملف إكسل أو CSV' })
    try {
      const plan = parseImportSpreadsheet(req.store!.id, req.file.originalname, req.file.buffer)
      const result = applyImportPlan(req.store!.id, plan)
      recordAudit(req.store!.id, 'owner', 'products.import', null, null, result)
      saveState()
      return res.json(result)
    } catch (err) {
      return res.status(400).json({ detail: (err as Error).message })
    }
  })

  // --- Offers ---
  app.get('/api/offers', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    return res.json(db.offers.filter((o) => o.store_id === storeId).map((o) => offerOut(storeId, o)))
  })

  app.post('/api/offers', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const name = String(req.body?.name ?? '').trim()
    const kind = String(req.body?.kind ?? '') as OfferKind
    if (!name) return res.status(422).json({ detail: 'اسم العرض مطلوب' })
    if (!['percent_off', 'fixed_price', 'free_delivery'].includes(kind)) {
      return res.status(422).json({ detail: 'نوع العرض غير صحيح' })
    }
    const offer = {
      id: newId(),
      store_id: storeId,
      name,
      kind,
      product_id: req.body?.product_id || null,
      variant_id: req.body?.variant_id || null,
      percent: req.body?.percent ? formatMoney(Number(toLatinDigits(String(req.body.percent)))) : null,
      fixed_price: req.body?.fixed_price ? formatMoney(Number(toLatinDigits(String(req.body.fixed_price)))) : null,
      min_order_total: req.body?.min_order_total ? formatMoney(Number(toLatinDigits(String(req.body.min_order_total)))) : null,
      starts_at: req.body?.starts_at || null,
      ends_at: req.body?.ends_at || null,
      is_active: true,
      created_at: new Date().toISOString(),
    }
    db.offers.unshift(offer)
    recordAudit(storeId, 'owner', 'offer.create', offer.id, null, { name: offer.name, kind: offer.kind })
    saveState()
    return res.status(201).json(offerOut(storeId, offer))
  })

  app.patch('/api/offers/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const offer = db.offers.find((o) => o.id === req.params.id && o.store_id === storeId)
    if (!offer) return res.status(404).json({ detail: 'العرض غير موجود' })
    if (typeof req.body?.name === 'string' && req.body.name.trim()) offer.name = req.body.name.trim()
    if ('percent' in req.body) offer.percent = req.body.percent ? formatMoney(Number(toLatinDigits(String(req.body.percent)))) : null
    if ('fixed_price' in req.body) offer.fixed_price = req.body.fixed_price ? formatMoney(Number(toLatinDigits(String(req.body.fixed_price)))) : null
    if ('min_order_total' in req.body) offer.min_order_total = req.body.min_order_total ? formatMoney(Number(toLatinDigits(String(req.body.min_order_total)))) : null
    if ('starts_at' in req.body) offer.starts_at = req.body.starts_at || null
    if ('ends_at' in req.body) offer.ends_at = req.body.ends_at || null
    if (typeof req.body?.is_active === 'boolean') offer.is_active = req.body.is_active
    recordAudit(storeId, 'owner', 'offer.update', offer.id, null, { is_active: offer.is_active })
    saveState()
    return res.json(offerOut(storeId, offer))
  })

  app.delete('/api/offers/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const idx = db.offers.findIndex((o) => o.id === req.params.id && o.store_id === storeId)
    if (idx === -1) return res.status(404).json({ detail: 'العرض غير موجود' })
    const [removed] = db.offers.splice(idx, 1)
    recordAudit(storeId, 'owner', 'offer.delete', removed.id, { name: removed.name }, null)
    saveState()
    return res.status(204).end()
  })

  // --- Delivery Zones ---
  app.get('/api/delivery-zones', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    return res.json(db.zones.filter((z) => z.store_id === storeId))
  })

  app.post('/api/delivery-zones', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const name = String(req.body?.name ?? '').trim()
    const isPickup = Boolean(req.body?.is_pickup)
    const feeNum = isPickup ? 0 : Number(toLatinDigits(String(req.body?.fee ?? '0')))
    if (!name) return res.status(422).json({ detail: 'اسم المنطقة مطلوب' })
    if (!Number.isFinite(feeNum) || feeNum < 0) return res.status(422).json({ detail: 'أجرة التوصيل غير صحيحة' })
    if (db.zones.some((z) => z.store_id === storeId && normalizeArabic(z.name) === normalizeArabic(name))) {
      return res.status(409).json({ detail: 'هالمنطقة مسجلة من قبل' })
    }
    const zone = {
      id: newId(),
      store_id: storeId,
      name,
      fee: formatMoney(feeNum),
      is_active: true,
      is_pickup: isPickup,
    }
    db.zones.push(zone)
    recordAudit(storeId, 'owner', 'zone.create', zone.id, null, { name: zone.name, fee: zone.fee })
    saveState()
    return res.status(201).json(zone)
  })

  app.patch('/api/delivery-zones/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const zone = db.zones.find((z) => z.id === req.params.id && z.store_id === storeId)
    if (!zone) return res.status(404).json({ detail: 'المنطقة غير موجودة' })
    if (typeof req.body?.name === 'string' && req.body.name.trim()) zone.name = req.body.name.trim()
    if (req.body?.fee !== undefined) zone.fee = formatMoney(Math.max(0, Number(toLatinDigits(String(req.body.fee)))))
    if (typeof req.body?.is_active === 'boolean') zone.is_active = req.body.is_active
    if (typeof req.body?.is_pickup === 'boolean') zone.is_pickup = req.body.is_pickup
    recordAudit(storeId, 'owner', 'zone.update', zone.id, null, { name: zone.name, is_active: zone.is_active })
    saveState()
    return res.json(zone)
  })

  app.delete('/api/delivery-zones/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const idx = db.zones.findIndex((z) => z.id === req.params.id && z.store_id === storeId)
    if (idx === -1) return res.status(404).json({ detail: 'المنطقة غير موجودة' })
    const [removed] = db.zones.splice(idx, 1)
    recordAudit(storeId, 'owner', 'zone.delete', removed.id, { name: removed.name }, null)
    saveState()
    return res.status(204).end()
  })

  // --- Orders & Tracking ---
  app.get('/api/orders/incomplete', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const twoHoursAgo = Date.now() - 2 * 3600 * 1000
    const sevenDaysAgo = Date.now() - 7 * 86_400_000
    const out = []

    for (const c of db.conversations) {
      if (c.store_id !== storeId || c.status === 'closed') continue
      const ts = new Date(c.last_message_at).getTime()
      if (ts > twoHoursAgo || ts < sevenDaysAgo) continue
      const st = c.bot_state
      if (!st || (st.items.length === 0 && st.queue.length === 0)) continue

      const cust = db.customers.find((x) => x.id === c.customer_id && x.store_id === storeId)
      const missing: string[] = []
      if (st.queue.length > 0 || (st.pending && (st.pending.kind === 'variant' || st.pending.kind === 'product'))) {
        missing.push('تحديد منتج أو خيار')
      }
      if (st.pending?.kind === 'stock') missing.push('رد على نقص المخزون')
      if (!st.address || !st.zone_id) missing.push('العنوان')
      if (!st.phone && !cust?.phone) missing.push('رقم الهاتف')
      if (missing.length === 0) missing.push('تأكيد العميل')

      out.push({
        conversation_id: c.id,
        channel: c.channel,
        customer_name: cust?.name ?? null,
        customer_phone: cust?.phone ?? null,
        last_message_at: c.last_message_at,
        items: [
          ...st.items.map((i) => `${i.product_name}${i.variant_name === 'الافتراضي' ? '' : ` (${i.variant_name})`} × ${i.quantity}`),
          ...st.queue.map((q) => q.product_text),
        ],
        missing,
      })
    }
    return res.json(out)
  })

  app.get('/api/orders', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const statusFilter = String(req.query.status ?? '').trim()
    const q = String(req.query.q ?? '').trim()
    const from = String(req.query.from ?? '').trim()
    const to = String(req.query.to ?? '').trim()

    let list = db.orders.filter((o) => o.store_id === storeId)
    if (statusFilter) list = list.filter((o) => o.status === statusFilter)
    if (from) list = list.filter((o) => o.created_at.slice(0, 10) >= from)
    if (to) list = list.filter((o) => o.created_at.slice(0, 10) <= to)
    if (q) {
      const qNorm = normalizeArabic(q)
      list = list.filter(
        (o) =>
          String(o.order_number).includes(qNorm) ||
          normalizeArabic(o.customer_name ?? '').includes(qNorm) ||
          (o.customer_phone ?? '').includes(qNorm) ||
          o.items.some((i) => normalizeArabic(i.product_name).includes(qNorm)),
      )
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at))
    return res.json(list.map(getOrderOut))
  })

  app.patch('/api/orders/:id/status', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const order = db.orders.find((o) => o.id === req.params.id && o.store_id === storeId)
    if (!order) return res.status(404).json({ detail: 'الطلب غير موجود' })
    const next = String(req.body?.status ?? '') as OrderStatus
    if (!ALLOWED_NEXT[order.status].includes(next)) {
      return res.status(409).json({ detail: 'ما بتقدر تنقل الطلب لهالحالة' })
    }
    const prev = order.status
    order.status = next
    order.updated_at = new Date().toISOString()

    if ((next === 'cancelled' || next === 'returned') && prev !== 'cancelled' && prev !== 'returned') {
      const reason = next === 'cancelled' ? 'order_cancel' : 'order_return'
      for (const item of order.items) {
        const v = db.variants.find((x) => x.id === item.variant_id && x.store_id === storeId)
        if (v) {
          v.stock_quantity += item.quantity
          db.movements.push({
            id: newId(),
            store_id: storeId,
            product_id: item.product_id,
            variant_id: v.id,
            delta: item.quantity,
            reason,
            created_at: new Date().toISOString(),
          })
        }
      }
    }

    recordAudit(storeId, 'owner', 'order.status', order.id, { status: prev }, { status: next })
    saveState()
    return res.json(getOrderOut(order))
  })

  app.get('/api/track/:token', (req, res) => {
    const order = db.orders.find((o) => o.tracking_token === req.params.token)
    if (!order) return res.status(404).json({ detail: 'الطلب غير موجود' })
    const store = db.stores.find((s) => s.id === order.store_id)
    return res.json({
      store_name: store?.name ?? '',
      currency: store?.currency ?? 'ILS',
      order_number: order.order_number,
      status: order.status,
      steps: ['new', 'in_progress', 'shipped', 'delivered'],
      zone_name: order.zone_name,
      delivery_fee: order.delivery_fee,
      total: order.total,
      items: order.items.map((i) => ({
        product_name: i.product_name,
        variant_name: i.variant_name,
        quantity: i.quantity,
      })),
      created_at: order.created_at,
      updated_at: order.updated_at,
    })
  })

  // --- Conversations & Escalations ---
  app.get('/api/conversations', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const view = String(req.query.view ?? '')
    const q = String(req.query.q ?? '').trim()

    let list = db.conversations.filter((c) => c.store_id === storeId)
    if (view === 'waiting') list = list.filter((c) => conversationMode(c) === 'waiting_owner')
    else if (view === 'owner') list = list.filter((c) => conversationMode(c) === 'owner' || conversationMode(c) === 'paused')
    else if (view === 'bot') list = list.filter((c) => conversationMode(c) === 'bot')
    else if (view === 'closed') list = list.filter((c) => conversationMode(c) === 'closed')

    const summaries = list.map((c) => {
      const cust = db.customers.find((x) => x.id === c.customer_id && x.store_id === storeId)
      const msgs = db.messages
        .filter((m) => m.conversation_id === c.id && m.store_id === storeId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
      const openEsc = db.escalations.filter(
        (e) => e.conversation_id === c.id && e.store_id === storeId && e.status === 'open',
      ).length
      return {
        id: c.id,
        channel: c.channel,
        mode: conversationMode(c),
        customer_name: cust?.name ?? null,
        customer_phone: cust?.phone ?? null,
        last_message: msgs[0]?.content ?? null,
        last_sender: msgs[0]?.sender ?? null,
        open_escalations: openEsc,
        last_message_at: c.last_message_at,
      }
    })

    const filtered = q
      ? summaries.filter((s) => {
          const qn = normalizeArabic(q)
          return (
            normalizeArabic(s.customer_name ?? '').includes(qn) ||
            (s.customer_phone ?? '').includes(qn) ||
            normalizeArabic(s.last_message ?? '').includes(qn)
          )
        })
      : summaries

    filtered.sort((a, b) => b.last_message_at.localeCompare(a.last_message_at))
    return res.json(filtered)
  })

  app.get('/api/conversations/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const conv = db.conversations.find((c) => c.id === req.params.id && c.store_id === storeId)
    if (!conv) return res.status(404).json({ detail: 'المحادثة غير موجودة' })
    return res.json(conversationDetailOut(storeId, conv))
  })

  app.post('/api/conversations/:id/pause', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const conv = db.conversations.find((c) => c.id === req.params.id && c.store_id === storeId)
    if (!conv) return res.status(404).json({ detail: 'المحادثة غير موجودة' })
    if (conv.status === 'closed') return res.status(409).json({ detail: 'المحادثة مسكّرة' })
    conv.bot_paused = true
    conv.status = 'owner'
    recordAudit(storeId, 'owner', 'conversation.pause', conv.id, null, null)
    saveState()
    return res.json(conversationDetailOut(storeId, conv))
  })

  app.post('/api/conversations/:id/resume', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const conv = db.conversations.find((c) => c.id === req.params.id && c.store_id === storeId)
    if (!conv) return res.status(404).json({ detail: 'المحادثة غير موجودة' })
    if (conv.status === 'closed') return res.status(409).json({ detail: 'المحادثة مسكّرة' })
    const keepOrder = Boolean(req.body?.keep_order)
    conv.bot_paused = false
    conv.status = 'open'
    if (!keepOrder) conv.bot_state = emptyBotState()
    recordAudit(storeId, 'owner', 'conversation.resume', conv.id, null, { keep_order: keepOrder })
    saveState()
    return res.json(conversationDetailOut(storeId, conv))
  })

  async function sendChannelOutbound(
    storeId: string,
    conv: ConversationRecord,
    text: string,
    buttons?: { id: string; title: string }[],
  ): Promise<void> {
    const ch = db.channels[storeId]
    const customer = db.customers.find((c) => c.id === conv.customer_id && c.store_id === storeId)
    if (!ch || !customer) return

    if (
      conv.channel === 'whatsapp' &&
      ch.whatsapp_connected &&
      ch.whatsapp_phone_number_id &&
      ch.whatsapp_access_token &&
      customer.external_ids.whatsapp
    ) {
      try {
        const version = process.env.WHATSAPP_GRAPH_VERSION || 'v25.0'
        const waResp = await fetch(
          `https://graph.facebook.com/${version}/${encodeURIComponent(ch.whatsapp_phone_number_id)}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${ch.whatsapp_access_token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              to: customer.external_ids.whatsapp,
              type: 'text',
              text: { body: text },
            }),
          },
        )
        if (!waResp.ok) {
          console.warn('[OrderFlow] WhatsApp outbound error:', waResp.status, await waResp.text().catch(() => ''))
        }
      } catch (err) {
        console.warn('[OrderFlow] WhatsApp outbound exception:', err instanceof Error ? err.message : err)
      }
      return
    }

    if (
      conv.channel === 'telegram' &&
      ch.telegram_connected &&
      ch.telegram_bot_token &&
      customer.external_ids.telegram
    ) {
      try {
        const body: Record<string, unknown> = {
          chat_id: customer.external_ids.telegram,
          text,
        }
        if (buttons && buttons.length > 0) {
          body.reply_markup = {
            keyboard: buttons.map((b) => [{ text: b.title }]),
            one_time_keyboard: true,
            resize_keyboard: true,
          }
        }
        await fetch(`https://api.telegram.org/bot${ch.telegram_bot_token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      } catch {
        // Ignore transient Telegram delivery failure
      }
    }
  }

  app.post('/api/conversations/:id/reply', requireAuth, requireStore, async (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const conv = db.conversations.find((c) => c.id === req.params.id && c.store_id === storeId)
    if (!conv) return res.status(404).json({ detail: 'المحادثة غير موجودة' })
    if (conv.status === 'closed') return res.status(409).json({ detail: 'المحادثة مسكّرة' })
    const text = String(req.body?.text ?? '').trim()
    if (!text) return res.status(422).json({ detail: 'اكتب نص الرد' })
    const now = new Date().toISOString()
    db.messages.push({
      id: newId(),
      store_id: storeId,
      conversation_id: conv.id,
      sender: 'owner',
      content: text,
      buttons: [],
      created_at: now,
    })
    conv.last_message_at = now
    conv.status = 'owner'
    recordAudit(storeId, 'owner', 'conversation.reply', conv.id, null, null)
    saveState()
    await sendChannelOutbound(storeId, conv, text)
    return res.json(conversationDetailOut(storeId, conv))
  })

  app.get('/api/escalations', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const statusFilter = String(req.query.status ?? '')
    let list = db.escalations.filter((e) => e.store_id === storeId)
    if (statusFilter) list = list.filter((e) => e.status === statusFilter)
    list.sort((a, b) => b.created_at.localeCompare(a.created_at))
    return res.json(list)
  })

  app.post('/api/escalations/:id/answer', requireAuth, requireStore, async (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const esc = db.escalations.find((e) => e.id === req.params.id && e.store_id === storeId)
    if (!esc) return res.status(404).json({ detail: 'التحويل غير موجود' })
    const conv = db.conversations.find((c) => c.id === esc.conversation_id && c.store_id === storeId)
    if (!conv) return res.status(404).json({ detail: 'المحادثة غير موجودة' })

    const answer = String(req.body?.answer ?? '').trim()
    const saveToKb = Boolean(req.body?.save_to_kb)
    const thenMode = req.body?.then === 'bot' ? 'bot' : 'owner'
    if (!answer) return res.status(422).json({ detail: 'اكتب الجواب' })

    const now = new Date().toISOString()
    esc.status = 'answered'
    esc.owner_answer = answer
    esc.save_to_kb = saveToKb

    db.messages.push({
      id: newId(),
      store_id: storeId,
      conversation_id: conv.id,
      sender: 'owner',
      content: answer,
      buttons: [],
      created_at: now,
    })
    conv.last_message_at = now

    if (saveToKb) {
      db.knowledge.unshift({
        id: newId(),
        store_id: storeId,
        question: String(req.body?.kb_question ?? esc.question).trim() || null,
        answer: String(req.body?.kb_answer ?? answer).trim(),
        source: 'owner_answer',
        is_active: true,
        created_at: now,
      })
    }

    if (thenMode === 'bot') {
      conv.bot_paused = false
      conv.status = 'open'
    } else {
      conv.status = 'owner'
    }

    recordAudit(storeId, 'owner', 'escalation.answer', esc.id, null, { save_to_kb: saveToKb, then: thenMode })
    saveState()
    await sendChannelOutbound(storeId, conv, answer)
    return res.json(conversationDetailOut(storeId, conv))
  })

  // --- Knowledge Base ---
  app.get('/api/knowledge', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    return res.json(
      db.knowledge
        .filter((k) => k.store_id === storeId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at)),
    )
  })

  app.post('/api/knowledge', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const answer = String(req.body?.answer ?? '').trim()
    if (!answer) return res.status(422).json({ detail: 'النص مطلوب' })
    const entry = {
      id: newId(),
      store_id: storeId,
      question: req.body?.question ? String(req.body.question).trim() : null,
      answer,
      source: 'manual' as const,
      is_active: true,
      created_at: new Date().toISOString(),
    }
    db.knowledge.unshift(entry)
    recordAudit(storeId, 'owner', 'knowledge.create', entry.id, null, { question: entry.question })
    saveState()
    return res.status(201).json(entry)
  })

  app.post('/api/knowledge/upload', requireAuth, requireStore, upload.single('file'), (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    if (!req.file) return res.status(400).json({ detail: 'ارفع ملف نصي أو CSV' })
    const text = req.file.buffer.toString('utf8')
    const blocks = text
      .split(/\r?\n\s*\r?\n/)
      .map((b) => b.trim())
      .filter(Boolean)
      .slice(0, 100)
    if (blocks.length === 0) return res.status(400).json({ detail: 'الملف فاضي' })

    const created = []
    for (const block of blocks) {
      const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      let question: string | null = null
      let answer = block
      if (lines.length >= 2 && (lines[0].endsWith('؟') || lines[0].endsWith('?') || lines[0].startsWith('س:'))) {
        question = lines[0].replace(/^س:\s*/, '')
        answer = lines.slice(1).join('\n').replace(/^ج:\s*/, '')
      }
      const entry = {
        id: newId(),
        store_id: storeId,
        question,
        answer,
        source: 'upload' as const,
        is_active: true,
        created_at: new Date().toISOString(),
      }
      db.knowledge.unshift(entry)
      created.push(entry)
    }
    recordAudit(storeId, 'owner', 'knowledge.upload', null, null, { count: created.length })
    saveState()
    return res.status(201).json(created)
  })

  app.patch('/api/knowledge/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const entry = db.knowledge.find((k) => k.id === req.params.id && k.store_id === storeId)
    if (!entry) return res.status(404).json({ detail: 'غير موجود' })
    if ('question' in req.body) entry.question = req.body.question ? String(req.body.question).trim() : null
    if (typeof req.body?.answer === 'string' && req.body.answer.trim()) entry.answer = req.body.answer.trim()
    if (typeof req.body?.is_active === 'boolean') entry.is_active = req.body.is_active
    saveState()
    return res.json(entry)
  })

  app.delete('/api/knowledge/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const idx = db.knowledge.findIndex((k) => k.id === req.params.id && k.store_id === storeId)
    if (idx === -1) return res.status(404).json({ detail: 'غير موجود' })
    db.knowledge.splice(idx, 1)
    saveState()
    return res.status(204).end()
  })

  app.post('/api/knowledge/search', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const query = String(req.body?.query ?? '').trim()
    if (!query) return res.json([])
    const hits = db.knowledge
      .filter((k) => k.store_id === storeId && k.is_active)
      .map((k) => ({
        id: k.id,
        question: k.question,
        answer: k.answer,
        similarity: Math.max(scoreTextMatch(query, k.question ?? ''), scoreTextMatch(query, k.answer)),
      }))
      .filter((h) => h.similarity > 0.1)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 8)
    return res.json(hits)
  })

  // --- Customers ---
  app.get('/api/customers', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const q = String(req.query.q ?? '').trim()
    const summaries = db.customers
      .filter((c) => c.store_id === storeId)
      .map((c) => {
        const custOrders = db.orders.filter(
          (o) => o.store_id === storeId && o.customer_id === c.id && o.status !== 'cancelled' && o.status !== 'returned',
        )
        const totalSpent = custOrders.reduce((s, o) => s + Number(o.total), 0)
        const lastOrder = [...custOrders].sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
        return {
          id: c.id,
          name: c.name,
          phone: c.phone,
          channels: c.channels,
          orders_count: custOrders.length,
          total_spent: formatMoney(totalSpent),
          last_order_at: lastOrder?.created_at ?? null,
          last_message_at: c.last_message_at,
        }
      })

    const filtered = q
      ? summaries.filter(
          (c) =>
            normalizeArabic(c.name ?? '').includes(normalizeArabic(q)) || (c.phone ?? '').includes(toLatinDigits(q)),
        )
      : summaries
    filtered.sort((a, b) => (b.last_message_at ?? '').localeCompare(a.last_message_at ?? ''))
    return res.json(filtered)
  })

  app.get('/api/customers/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const c = db.customers.find((x) => x.id === req.params.id && x.store_id === storeId)
    if (!c) return res.status(404).json({ detail: 'العميل غير موجود' })
    const custOrders = db.orders
      .filter((o) => o.store_id === storeId && o.customer_id === c.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
    const validOrders = custOrders.filter((o) => o.status !== 'cancelled' && o.status !== 'returned')
    const custConvs = db.conversations
      .filter((co) => co.store_id === storeId && co.customer_id === c.id)
      .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at))

    return res.json({
      id: c.id,
      name: c.name,
      phone: c.phone,
      channels: c.channels,
      orders_count: validOrders.length,
      total_spent: formatMoney(validOrders.reduce((s, o) => s + Number(o.total), 0)),
      last_order_at: validOrders[0]?.created_at ?? null,
      last_message_at: c.last_message_at,
      address: c.address,
      first_seen_at: c.first_seen_at,
      orders: custOrders.map((o) => ({
        id: o.id,
        order_number: o.order_number,
        status: o.status,
        total: o.total,
        items_count: o.items.reduce((s, i) => s + i.quantity, 0),
        created_at: o.created_at,
      })),
      conversations: custConvs.map((co) => ({
        id: co.id,
        channel: co.channel,
        status: co.status,
        last_message_at: co.last_message_at,
      })),
    })
  })

  // --- Interests ("tell me when back") ---
  app.get('/api/interests', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const open = db.interests.filter((i) => i.store_id === storeId && !i.notified_at)
    const grouped = new Map<string, typeof open>()
    for (const i of open) {
      const list = grouped.get(i.variant_id) ?? []
      list.push(i)
      grouped.set(i.variant_id, list)
    }
    const out = []
    for (const [variantId, list] of grouped.entries()) {
      const v = db.variants.find((x) => x.id === variantId && x.store_id === storeId)
      const p = v ? db.products.find((x) => x.id === v.product_id && x.store_id === storeId) : null
      if (!v || !p) continue
      const names = list.map((i) => {
        const cust = db.customers.find((c) => c.id === i.customer_id)
        return cust?.name || cust?.phone || 'عميل'
      })
      out.push({
        variant_id: variantId,
        product_name: p.name,
        variant_name: v.name === 'الافتراضي' ? null : v.name,
        stock_quantity: v.stock_quantity,
        waiting: list.length,
        since: list.map((i) => i.created_at).sort()[0],
        customer_names: names,
      })
    }
    return res.json(out)
  })

  app.post('/api/interests/:variantId/notify', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const now = new Date().toISOString()
    let sent = 0
    for (const i of db.interests) {
      if (i.store_id === storeId && i.variant_id === req.params.variantId && !i.notified_at) {
        i.notified_at = now
        sent += 1
      }
    }
    saveState()
    return res.json({ sent, failed: 0 })
  })

  // --- Reports ---
  app.get('/api/reports/sales', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const days = Math.max(7, Math.min(365, Number(req.query.days ?? 30) || 30))
    return res.json(computeSalesReport(req.store!, days))
  })

  app.get('/api/reports/low-stock', requireAuth, requireStore, (req: AuthedRequest, res) => {
    return res.json(computeLowStock(req.store!.id))
  })

  app.get('/api/reports/stock', requireAuth, requireStore, (req: AuthedRequest, res) => {
    return res.json(computeStockByProduct(req.store!.id))
  })

  app.get('/api/reports/forecast', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const days = Math.max(1, Math.min(90, Number(req.query.days ?? 14) || 14))
    return res.json(computeForecast(req.store!.id, days))
  })

  // --- Owner Stock Chat (propose -> confirm / cancel) ---
  app.post('/api/owner-chat', requireAuth, requireStore, async (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const text = String(req.body?.text ?? '').trim()
    if (!text) return res.status(422).json({ detail: 'اكتب طلبك' })

    const variantsList = getStoreProductsOut(storeId)
      .flatMap((p) =>
        p.variants.map((v) => `id=${v.id} | ${p.name} (${v.name}) | المخزون الحالي=${v.stock_quantity}`),
      )
      .join('\n')

    if (!variantsList) {
      return res.json({ reply: 'ما في منتجات مسجلة بالمتجر بعد.', action: null })
    }

    try {
      const parsed = await parseOwnerStockCommand({ variantsList, command: text })
      if (!parsed.matched || !parsed.variant_id || parsed.new_stock === null) {
        return res.json({ reply: parsed.reply, action: null })
      }
      const v = db.variants.find((x) => x.id === parsed.variant_id && x.store_id === storeId && x.is_active)
      const p = v ? db.products.find((x) => x.id === v.product_id) : null
      if (!v || !p) {
        return res.json({ reply: 'ما لقيت هالنسخة بالمتجر.', action: null })
      }
      const action = {
        id: newId(),
        store_id: storeId,
        product_id: p.id,
        variant_id: v.id,
        product_name: p.name,
        variant_name: v.name,
        old_stock: v.stock_quantity,
        new_stock: parsed.new_stock,
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      }
      db.pendingStockActions.push(action)
      saveState()
      return res.json({
        reply: parsed.reply,
        action: {
          id: action.id,
          product_name: action.product_name,
          variant_name: action.variant_name,
          old_stock: action.old_stock,
          new_stock: action.new_stock,
          expires_at: action.expires_at,
        },
      })
    } catch (err) {
      return res.status(503).json({ detail: `تعذّر التواصل مع الذكاء الاصطناعي: ${(err as Error).message}` })
    }
  })

  app.post('/api/owner-chat/confirm/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const idx = db.pendingStockActions.findIndex((a) => a.id === req.params.id && a.store_id === storeId)
    if (idx === -1) return res.status(404).json({ detail: 'الإجراء منتهي أو غير موجود' })
    const [action] = db.pendingStockActions.splice(idx, 1)
    if (new Date(action.expires_at).getTime() < Date.now()) {
      saveState()
      return res.status(410).json({ detail: 'انتهت مهلة التأكيد، ابعت الأمر من جديد' })
    }
    const v = db.variants.find((x) => x.id === action.variant_id && x.store_id === storeId)
    if (!v) return res.status(404).json({ detail: 'النسخة غير موجودة' })
    const oldStock = v.stock_quantity
    v.stock_quantity = action.new_stock
    const delta = action.new_stock - oldStock
    if (delta !== 0) {
      db.movements.push({
        id: newId(),
        store_id: storeId,
        product_id: v.product_id,
        variant_id: v.id,
        delta,
        reason: 'owner_chat',
        created_at: new Date().toISOString(),
      })
    }
    recordAudit(storeId, 'owner', 'stock.owner_chat', v.id, { stock_quantity: oldStock }, { stock_quantity: v.stock_quantity })
    saveState()
    return res.json({
      reply: `تم تحديث مخزون ${action.product_name} (${action.variant_name}) إلى ${action.new_stock} ✓`,
      product_name: action.product_name,
      variant_name: action.variant_name,
      old_stock: oldStock,
      new_stock: action.new_stock,
    })
  })

  app.post('/api/owner-chat/cancel/:id', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const idx = db.pendingStockActions.findIndex((a) => a.id === req.params.id && a.store_id === storeId)
    if (idx !== -1) {
      db.pendingStockActions.splice(idx, 1)
      saveState()
    }
    return res.status(204).end()
  })

  // --- Read-Only Dashboard Assistant ---
  app.post('/api/assistant', requireAuth, requireStore, async (req: AuthedRequest, res) => {
    const store = req.store!
    const text = String(req.body?.text ?? '').trim()
    if (!text) return res.status(422).json({ detail: 'اكتب سؤالك' })

    const sales = computeSalesReport(store, 30)
    const lowStock = computeLowStock(store.id)
    const forecast = computeForecast(store.id, 14)
    const openEsc = db.escalations.filter((e) => e.store_id === store.id && e.status === 'open').length
    const productsList = db.products.filter((p) => p.store_id === store.id)
    const variantsCount = db.variants.filter((v) => v.store_id === store.id).length
    const zonesList = db.zones.filter((z) => z.store_id === store.id && z.is_active)
    const recentOrders = db.orders
      .filter((o) => o.store_id === store.id)
      .slice(0, 8)
      .map((o) => `#${o.order_number}: ${o.status} - ${o.total} ${store.currency} (${o.customer_name ?? 'عميل'})`)
      .join('\n')

    const storeContext = `المتجر: ${store.name} (${store.currency})
المنتجات: ${productsList.length} منتج (${variantsCount} نسخة): ${productsList.map((p) => `${p.name} (${p.price} ${store.currency})`).join('، ') || 'لا يوجد'}
مناطق التوصيل الفعّالة: ${zonesList.map((z) => `${z.name} (${z.fee} ${store.currency})`).join('، ') || 'لا يوجد'}
مبيعات آخر 30 يوم: ${sales.revenue} ${store.currency} من ${sales.orders_count} طلب (متوسط الطلب: ${sales.average_order ?? 'لا يوجد'})
طلبات جديدة: ${sales.new_orders} | قيد التجهيز/الشحن: ${sales.in_progress_orders}
محادثات بانتظار رد التاجر: ${openEsc}
الأكثر طلباً: ${sales.top_products.map((p) => `${p.product_name} (${p.quantity} قطعة - ${p.revenue})`).join('، ') || 'لا يوجد'}
مخزون منخفض/خلصان: ${lowStock.map((l) => `${l.product_name} (${l.variant_name}): ${l.stock_quantity}`).join('، ') || 'لا يوجد'}
متوقع نفادهم قريباً (14 يوم): ${forecast.items.map((f) => `${f.product_name} (${f.variant_name}): باقي ${f.days_left} يوم`).join('، ') || 'لا يوجد'}
آخر الطلبات:\n${recentOrders || 'لا يوجد'}`

    try {
      const reply = await answerDashboardAssistant({ storeContext, question: text })
      return res.json({ reply })
    } catch (err) {
      return res.status(503).json({ detail: `تعذّر التواصل مع المساعد الذكي: ${(err as Error).message}` })
    }
  })

  // --- Audit Log ---
  app.get('/api/audit', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const storeId = req.store!.id
    const actor = String(req.query.actor ?? '')
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0)
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 100) || 100))

    let list = db.audit.filter((a) => a.store_id === storeId)
    if (actor) list = list.filter((a) => a.actor === actor)
    return res.json(list.slice(offset, offset + limit))
  })

  // --- Customer Channels (Telegram / WhatsApp) ---
  async function processTelegramUpdate(store: StoreRecord, update: Record<string, unknown>): Promise<void> {
    const msg = (update.message ?? (update.callback_query as { message?: unknown })?.message) as
      | { message_id?: number; chat?: { id?: number | string }; from?: { first_name?: string; last_name?: string; username?: string }; text?: string }
      | undefined
    const callbackData = (update.callback_query as { data?: string; from?: { first_name?: string; last_name?: string; username?: string } } | undefined)?.data
    const text = String(callbackData ?? msg?.text ?? '').trim()
    const chatId = msg?.chat?.id ? String(msg.chat.id) : ''
    if (!chatId || !text) return

    const fromUser = (update.callback_query as { from?: { first_name?: string; last_name?: string; username?: string } } | undefined)?.from ?? msg?.from
    const fullName = [fromUser?.first_name, fromUser?.last_name].filter(Boolean).join(' ').trim() || (fromUser?.username ? `@${fromUser.username}` : null)
    const extMsgId = msg?.message_id ? `tg:${chatId}:${msg.message_id}` : `tg:${update.update_id ?? newId()}`

    if (db.messages.some((m) => m.store_id === store.id && m.external_message_id === extMsgId)) {
      return
    }

    const inboundText = text === '/start' ? 'مرحبا' : text
    const now = new Date().toISOString()

    let customer = db.customers.find((c) => c.store_id === store.id && c.external_ids.telegram === chatId)
    if (!customer) {
      customer = {
        id: newId(),
        store_id: store.id,
        name: fullName,
        phone: null,
        channels: ['telegram'],
        external_ids: { telegram: chatId },
        address: null,
        first_seen_at: now,
        last_message_at: now,
      }
      db.customers.push(customer)
    } else {
      if (fullName && !customer.name) customer.name = fullName
      if (!customer.channels.includes('telegram')) customer.channels.push('telegram')
      customer.last_message_at = now
    }

    let conv = db.conversations.find(
      (c) => c.store_id === store.id && c.customer_id === customer!.id && c.channel === 'telegram' && c.status !== 'closed',
    )
    if (!conv) {
      conv = {
        id: newId(),
        store_id: store.id,
        customer_id: customer.id,
        channel: 'telegram',
        status: 'open',
        bot_paused: false,
        bot_state: emptyBotState(),
        last_message_at: now,
        created_at: now,
      }
      db.conversations.push(conv)
    }

    db.messages.push({
      id: newId(),
      store_id: store.id,
      conversation_id: conv.id,
      sender: 'customer',
      content: inboundText,
      buttons: [],
      external_message_id: extMsgId,
      created_at: now,
    })
    conv.last_message_at = now
    saveState()
    if (isServerless) await flushRemoteSync()

    const reply = await handleInboundCustomerMessage(store, conv, customer, inboundText)
    if (reply) {
      const replyNow = new Date().toISOString()
      db.messages.push({
        id: newId(),
        store_id: store.id,
        conversation_id: conv.id,
        sender: 'bot',
        content: reply.text,
        buttons: reply.buttons,
        created_at: replyNow,
      })
      conv.last_message_at = replyNow
      saveState()
      if (isServerless) await flushRemoteSync()
      await sendChannelOutbound(store.id, conv, reply.text, reply.buttons)
    }
  }

  async function registerTelegramWebhook(
    botToken: string,
    storeId: string,
    baseUrl: string,
  ): Promise<{ ok: boolean; error: string | null; url: string }> {
    const webhookUrl = `${baseUrl}/webhooks/telegram/${encodeURIComponent(storeId)}`
    const payload: Record<string, unknown> = {
      url: webhookUrl,
      drop_pending_updates: false,
    }
    if (process.env.TELEGRAM_WEBHOOK_SECRET) {
      payload.secret_token = process.env.TELEGRAM_WEBHOOK_SECRET
    }
    try {
      const resp = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = (await resp.json()) as { ok?: boolean; description?: string }
      if (!resp.ok || !json.ok) {
        return { ok: false, error: json.description || 'تعذر تسجيل Webhook تيليجرام', url: webhookUrl }
      }
      return { ok: true, error: null, url: webhookUrl }
    } catch {
      return { ok: false, error: 'تعذر الاتصال بخوادم Telegram لتسجيل Webhook', url: webhookUrl }
    }
  }

  app.get('/api/channels/telegram', requireAuth, requireStore, async (req: AuthedRequest, res) => {
    const ch = db.channels[req.store!.id]
    if (!ch?.telegram_connected) {
      return res.json({ connected: false, bot_username: null, webhook_ok: null, webhook_error: null })
    }
    let webhookOk: boolean | null = true
    let webhookError: string | null = null
    if (useTelegramWebhook && ch.telegram_bot_token) {
      const base = getPublicBaseUrl(req)
      const expectedUrl = `${base}/webhooks/telegram/${encodeURIComponent(req.store!.id)}`
      if (base.startsWith('https://') && ch.telegram_webhook_url !== expectedUrl) {
        const result = await registerTelegramWebhook(ch.telegram_bot_token, req.store!.id, base)
        webhookOk = result.ok
        webhookError = result.error
        if (result.ok) {
          ch.telegram_webhook_url = result.url
          saveState()
        }
      }
    }
    return res.json({
      connected: true,
      bot_username: ch.telegram_bot_username ?? null,
      webhook_ok: webhookOk,
      webhook_error: webhookError,
    })
  })

  app.post('/api/channels/telegram', requireAuth, requireStore, async (req: AuthedRequest, res) => {
    const botToken = String(req.body?.bot_token ?? '').trim()
    if (!botToken || !botToken.includes(':')) {
      return res.status(422).json({ detail: 'توكن البوت مش صحيح' })
    }

    let botUsername = `store_${req.store!.id.slice(0, 6)}_bot`
    let webhookOk = true
    let webhookError: string | null = null
    let webhookUrl: string | null = null
    try {
      const meResp = await fetch(`https://api.telegram.org/bot${botToken}/getMe`)
      const meJson = (await meResp.json()) as { ok?: boolean; result?: { username?: string }; description?: string }
      if (!meResp.ok || !meJson.ok || !meJson.result?.username) {
        return res.status(422).json({ detail: meJson.description || 'توكن البوت غير صالح في Telegram' })
      }
      botUsername = meJson.result.username
      if (useTelegramWebhook) {
        const base = getPublicBaseUrl(req)
        const hookRes = await registerTelegramWebhook(botToken, req.store!.id, base)
        webhookOk = hookRes.ok
        webhookError = hookRes.error
        webhookUrl = hookRes.ok ? hookRes.url : null
      } else {
        // Clear any previous webhook so live getUpdates polling works immediately without needing a public tunnel
        await fetch(`https://api.telegram.org/bot${botToken}/deleteWebhook`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ drop_pending_updates: false }),
        }).catch(() => {})
      }
    } catch {
      return res.status(502).json({ detail: 'تعذر الاتصال بخوادم Telegram للتحقق من التوكن' })
    }

    const ch = (db.channels[req.store!.id] ??= {
      telegram_connected: false,
      whatsapp_connected: false,
      whatsapp_display_phone: null,
      whatsapp_verified_name: null,
      owner_telegram_linked: false,
    })
    ch.telegram_connected = true
    ch.telegram_bot_token = botToken
    ch.telegram_bot_username = botUsername
    ch.telegram_webhook_url = webhookUrl
    ch.telegram_last_update_id = ch.telegram_last_update_id ?? 0
    recordAudit(req.store!.id, 'owner', 'telegram.connect', req.store!.id, null, { username: botUsername })
    saveState()
    return res.json({
      connected: true,
      bot_username: ch.telegram_bot_username,
      webhook_ok: webhookOk,
      webhook_error: webhookError,
    })
  })

  app.delete('/api/channels/telegram', requireAuth, requireStore, async (req: AuthedRequest, res) => {
    const ch = db.channels[req.store!.id]
    if (ch?.telegram_bot_token) {
      await fetch(`https://api.telegram.org/bot${ch.telegram_bot_token}/deleteWebhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drop_pending_updates: false }),
      }).catch(() => {})
    }
    if (ch) {
      ch.telegram_connected = false
      ch.telegram_bot_username = null
      ch.telegram_bot_token = null
      ch.telegram_webhook_url = null
      ch.telegram_last_update_id = undefined
    }
    saveState()
    return res.json({ connected: false, bot_username: null, webhook_ok: null, webhook_error: null })
  })

  app.post('/webhooks/telegram/:storeId', async (req, res) => {
    const store = db.stores.find((s) => s.id === req.params.storeId)
    const ch = store ? db.channels[store.id] : undefined
    if (store && ch?.telegram_connected) {
      const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET || ''
      if (expectedSecret && ch.telegram_webhook_url) {
        const providedSecret = req.get('x-telegram-bot-api-secret-token') || ''
        const a = Buffer.from(providedSecret)
        const b = Buffer.from(expectedSecret)
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return res.status(401).json({ detail: 'Invalid Telegram webhook secret' })
        }
      }
      await processTelegramUpdate(store, (req.body ?? {}) as Record<string, unknown>)
    }
    return res.status(200).json({ ok: true })
  })

  function getPublicBaseUrl(req?: Request): string {
    const appUrl = process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL' ? process.env.APP_URL : ''
    const pubUrl = process.env.PUBLIC_BASE_URL || ''
    const vercelProdUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : ''
    const vercelUrl = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : ''
    const rawProto = req?.headers['x-forwarded-proto']
    const proto = rawProto ? String(rawProto).split(',')[0].trim() : req?.protocol || 'https'
    const reqOrigin = req?.get('host') ? `${proto}://${req.get('host')}` : ''
    return (appUrl || pubUrl || vercelProdUrl || reqOrigin || vercelUrl || `http://localhost:${PORT}`).replace(/\/+$/, '')
  }

  app.get('/api/channels/whatsapp', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const ch = db.channels[req.store!.id]
    const base = getPublicBaseUrl(req)
    return res.json({
      connected: Boolean(ch?.whatsapp_connected),
      display_phone_number: ch?.whatsapp_display_phone ?? null,
      verified_name: ch?.whatsapp_verified_name ?? null,
      webhook_url: `${base}/webhooks/whatsapp`,
      webhook_ready: Boolean(process.env.WHATSAPP_VERIFY_TOKEN),
    })
  })

  app.post('/api/channels/whatsapp', requireAuth, requireStore, async (req: AuthedRequest, res) => {
    const phoneNumberId = String(req.body?.phone_number_id ?? '').trim()
    const accessToken = String(req.body?.access_token ?? '').trim()
    if (!phoneNumberId || !accessToken) {
      return res.status(422).json({ detail: 'أدخل Phone Number ID و Access Token' })
    }

    let displayPhone = req.store!.phone ?? '+970599000000'
    let verifiedName = req.store!.name

    try {
      const version = process.env.WHATSAPP_GRAPH_VERSION || 'v25.0'
      const graphResp = await fetch(
        `https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      )
      if (graphResp.ok) {
        const info = (await graphResp.json()) as { display_phone_number?: string; verified_name?: string }
        if (info.display_phone_number) displayPhone = info.display_phone_number
        if (info.verified_name) verifiedName = info.verified_name
      }
    } catch {
      // Fallback to store profile if Graph API is unreachable in local/offline tests
    }

    const ch = (db.channels[req.store!.id] ??= {
      telegram_connected: false,
      whatsapp_connected: false,
      whatsapp_display_phone: null,
      whatsapp_verified_name: null,
      owner_telegram_linked: false,
    })
    ch.whatsapp_connected = true
    ch.whatsapp_phone_number_id = phoneNumberId
    ch.whatsapp_access_token = accessToken
    ch.whatsapp_display_phone = displayPhone
    ch.whatsapp_verified_name = verifiedName
    recordAudit(req.store!.id, 'owner', 'whatsapp.connect', req.store!.id, null, { phone: displayPhone })
    saveState()
    const base = getPublicBaseUrl(req)
    return res.json({
      connected: true,
      display_phone_number: ch.whatsapp_display_phone,
      verified_name: ch.whatsapp_verified_name,
      webhook_url: `${base}/webhooks/whatsapp`,
      webhook_ready: Boolean(process.env.WHATSAPP_VERIFY_TOKEN),
    })
  })

  app.delete('/api/channels/whatsapp', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const ch = db.channels[req.store!.id]
    if (ch) {
      ch.whatsapp_connected = false
      ch.whatsapp_display_phone = null
      ch.whatsapp_verified_name = null
      ch.whatsapp_phone_number_id = null
      ch.whatsapp_access_token = null
    }
    saveState()
    const base = getPublicBaseUrl(req)
    return res.json({
      connected: false,
      display_phone_number: null,
      verified_name: null,
      webhook_url: `${base}/webhooks/whatsapp`,
      webhook_ready: Boolean(process.env.WHATSAPP_VERIFY_TOKEN),
    })
  })

  // --- WhatsApp Cloud API Public Webhooks ---
  app.get('/webhooks/whatsapp', (req, res) => {
    const mode = req.query['hub.mode']
    const token = req.query['hub.verify_token']
    const challenge = req.query['hub.challenge']
    const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN
    if (mode === 'subscribe' && expectedToken && token === expectedToken) {
      return res.status(200).type('text/plain').send(String(challenge ?? ''))
    }
    return res.status(403).type('text/plain').send('Forbidden')
  })

  app.post('/webhooks/whatsapp', async (req, res) => {
    const appSecret = (process.env.WHATSAPP_APP_SECRET || '').trim()
    const sigHeader = req.get('x-hub-signature-256')
    if (appSecret && sigHeader) {
      const rawBody = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}))
      const expectedSig = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`
      const a = Buffer.from(sigHeader)
      const b = Buffer.from(expectedSig)
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(401).json({ detail: 'Invalid signature' })
      }
    }

    const entries = Array.isArray(req.body?.entry) ? req.body.entry : []
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : []
      for (const change of changes) {
        const value = change?.value
        const phoneNumberId = value?.metadata?.phone_number_id ? String(value.metadata.phone_number_id) : ''
        if (!phoneNumberId) continue

        const matchedStoreEntry = Object.entries(db.channels).find(
          ([, ch]) => ch.whatsapp_connected && ch.whatsapp_phone_number_id === phoneNumberId,
        )
        if (!matchedStoreEntry) continue
        const [storeId, ch] = matchedStoreEntry
        const store = db.stores.find((s) => s.id === storeId)
        if (!store) continue

        const contacts = Array.isArray(value?.contacts) ? value.contacts : []
        const messages = Array.isArray(value?.messages) ? value.messages : []

        for (const msg of messages) {
          const from = msg?.from ? String(msg.from) : ''
          const extMsgId = msg?.id ? String(msg.id) : ''
          const text =
            msg?.type === 'text'
              ? String(msg?.text?.body ?? '').trim()
              : msg?.type === 'interactive'
                ? String(msg?.interactive?.button_reply?.title ?? msg?.interactive?.list_reply?.title ?? '').trim()
                : ''
          if (!from || !text) continue
          if (extMsgId && db.messages.some((m) => m.store_id === store.id && m.external_message_id === extMsgId)) {
            continue
          }

          const now = new Date().toISOString()
          const contactName =
            contacts.find((c: { wa_id?: string; profile?: { name?: string } }) => c?.wa_id === from)?.profile?.name ?? null

          let customer = db.customers.find((c) => c.store_id === store.id && c.external_ids.whatsapp === from)
          if (!customer) {
            customer = {
              id: newId(),
              store_id: store.id,
              name: contactName,
              phone: `+${from.replace(/\D/g, '')}`,
              channels: ['whatsapp'],
              external_ids: { whatsapp: from },
              address: null,
              first_seen_at: now,
              last_message_at: now,
            }
            db.customers.push(customer)
          } else {
            if (contactName && !customer.name) customer.name = contactName
            if (!customer.channels.includes('whatsapp')) customer.channels.push('whatsapp')
            customer.last_message_at = now
          }

          let conv = db.conversations.find(
            (c) => c.store_id === store.id && c.customer_id === customer!.id && c.channel === 'whatsapp' && c.status !== 'closed',
          )
          if (!conv) {
            conv = {
              id: newId(),
              store_id: store.id,
              customer_id: customer.id,
              channel: 'whatsapp',
              status: 'open',
              bot_paused: false,
              bot_state: emptyBotState(),
              last_message_at: now,
              created_at: now,
            }
            db.conversations.push(conv)
          }

          db.messages.push({
            id: newId(),
            store_id: store.id,
            conversation_id: conv.id,
            sender: 'customer',
            content: text,
            buttons: [],
            external_message_id: extMsgId || undefined,
            created_at: now,
          })
          conv.last_message_at = now
          saveState()
          if (isServerless) await flushRemoteSync()

          const reply = await handleInboundCustomerMessage(store, conv, customer, text)
          if (reply) {
            const replyNow = new Date().toISOString()
            db.messages.push({
              id: newId(),
              store_id: store.id,
              conversation_id: conv.id,
              sender: 'bot',
              content: reply.text,
              buttons: reply.buttons,
              created_at: replyNow,
            })
            conv.last_message_at = replyNow
            saveState()
            if (isServerless) await flushRemoteSync()

            if (ch.whatsapp_access_token) {
              try {
                const version = process.env.WHATSAPP_GRAPH_VERSION || 'v25.0'
                const waResp = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}/messages`, {
                  method: 'POST',
                  headers: {
                    Authorization: `Bearer ${ch.whatsapp_access_token}`,
                    'Content-Type': 'application/json',
                  },
                  body: JSON.stringify({
                    messaging_product: 'whatsapp',
                    to: from,
                    type: 'text',
                    text: { body: reply.text },
                  }),
                })
                if (!waResp.ok) {
                  console.warn('[OrderFlow] WhatsApp reply error:', waResp.status, await waResp.text().catch(() => ''))
                }
              } catch (err) {
                console.warn('[OrderFlow] WhatsApp reply exception:', err instanceof Error ? err.message : err)
              }
            }
          }
        }
      }
    }

    return res.status(200).json({ status: 'ok' })
  })

  app.get('/api/channels/whatsapp/request', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const latest = db.whatsappRequests
      .filter((r) => r.store_id === req.store!.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
    return res.json(latest ?? null)
  })

  app.post('/api/channels/whatsapp/request', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const store = req.store!
    if (db.whatsappRequests.some((r) => r.store_id === store.id && r.status === 'pending')) {
      return res.status(409).json({ detail: 'في طلب قيد المراجعة بالفعل' })
    }
    const phone = normalizeStorePhone(req.body?.phone, store.phone_country_code)
    const displayName = String(req.body?.display_name ?? '').trim()
    if (!phone) return res.status(422).json({ detail: 'رقم الواتساب غير صحيح' })
    if (!displayName) return res.status(422).json({ detail: 'اسم العرض مطلوب' })
    if (!req.body?.confirm_not_on_app) return res.status(422).json({ detail: 'لازم تأكد إنه الرقم مش مستخدم على تطبيق واتساب' })

    const item = {
      id: newId(),
      store_id: store.id,
      phone,
      display_name: displayName,
      status: 'pending' as const,
      reject_reason: null,
      phone_number_id: null,
      created_at: new Date().toISOString(),
      handled_at: null,
    }
    db.whatsappRequests.unshift(item)
    saveState()
    return res.status(201).json(item)
  })

  app.delete('/api/channels/whatsapp/request', requireAuth, requireStore, (req: AuthedRequest, res) => {
    const idx = db.whatsappRequests.findIndex((r) => r.store_id === req.store!.id && r.status === 'pending')
    if (idx !== -1) {
      db.whatsappRequests.splice(idx, 1)
      saveState()
    }
    return res.status(204).end()
  })

  // --- Platform Admin Routes ---
  app.get('/api/admin/overview', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const includeDemo = req.query.include_demo === 'true'
    const period = req.query.period === 'month' ? 'month' : 'week'
    const visibleStores = db.stores.filter((s) => includeDemo || !s.is_demo)
    const storeIds = new Set(visibleStores.map((s) => s.id))
    const storeCurrency = new Map(visibleStores.map((s) => [s.id, s.currency]))

    const orders = db.orders.filter(
      (o) => storeIds.has(o.store_id) && (includeDemo || !o.is_synthetic) && o.status !== 'cancelled' && o.status !== 'returned',
    )
    const convs = db.conversations.filter((c) => storeIds.has(c.store_id))
    const now = Date.now()
    const monthStart = new Date().toISOString().slice(0, 7)

    const salesByCur = new Map<string, { orders: number; ordersByBot: number; rev: number }>()
    for (const o of orders) {
      const cur = storeCurrency.get(o.store_id) ?? 'ILS'
      const entry = salesByCur.get(cur) ?? { orders: 0, ordersByBot: 0, rev: 0 }
      entry.orders += 1
      if (o.created_by_bot) entry.ordersByBot += 1
      entry.rev += Number(o.total)
      salesByCur.set(cur, entry)
    }

    const activeStoreIds = new Set(
      convs.filter((c) => now - new Date(c.last_message_at).getTime() <= 30 * 86_400_000).map((c) => c.store_id),
    )

    const handedOver = convs.filter((c) => c.status === 'waiting_owner' || c.status === 'owner').length
    const botShare = convs.length > 0 ? (convs.length - handedOver) / convs.length : null

    const channelMap = new Map<string, { conversations: number; orders: number }>()
    for (const c of convs) {
      const e = channelMap.get(c.channel) ?? { conversations: 0, orders: 0 }
      e.conversations += 1
      channelMap.set(c.channel, e)
    }
    for (const o of orders) {
      const e = channelMap.get(o.channel) ?? { conversations: 0, orders: 0 }
      e.orders += 1
      channelMap.set(o.channel, e)
    }

    const growth = []
    const buckets = 12
    for (let i = buckets - 1; i >= 0; i -= 1) {
      const d = new Date()
      if (period === 'week') d.setUTCDate(d.getUTCDate() - i * 7)
      else d.setUTCMonth(d.getUTCMonth() - i, 1)
      const start = d.toISOString().slice(0, 10)
      growth.push({
        start,
        orders: i === 0 ? orders.length : 0,
        new_stores: i === 0 ? visibleStores.length : 0,
        revenue: Object.fromEntries(
          Array.from(salesByCur.entries()).map(([cur, v]) => [cur, formatMoney(i === 0 ? v.rev : 0)]),
        ),
      })
    }

    return res.json({
      include_demo: includeDemo,
      stores_total: visibleStores.length,
      stores_active_30d: activeStoreIds.size,
      stores_new_this_month: visibleStores.filter((s) => s.created_at.startsWith(monthStart)).length,
      stores_suspended: db.stores.filter((s) => Boolean(s.suspended_at)).length,
      users_total: db.users.length,
      open_escalations: db.escalations.filter((e) => e.status === 'open').length,
      pending_whatsapp_requests: db.whatsappRequests.filter((r) => r.status === 'pending').length,
      orders_total: orders.length,
      orders_by_bot: orders.filter((o) => o.created_by_bot).length,
      sales: Array.from(salesByCur.entries()).map(([currency, v]) => ({
        currency,
        orders: v.orders,
        orders_by_bot: v.ordersByBot,
        revenue: formatMoney(v.rev),
      })),
      conversations_total: convs.length,
      conversations_handed_over: handedOver,
      bot_share: botShare,
      channels: Array.from(channelMap.entries()).map(([channel, v]) => ({ channel, ...v })),
      top_stores: visibleStores
        .map((s) => ({
          id: s.id,
          name: s.name,
          orders: orders.filter((o) => o.store_id === s.id).length,
        }))
        .sort((a, b) => b.orders - a.orders)
        .slice(0, 5),
      period,
      growth,
    })
  })

  app.get('/api/admin/stores', requireAuth, requireAdmin, (_req, res) => {
    return res.json(
      db.stores.map((s) => {
        const owner = db.users.find((u) => u.id === s.ownerUserId)
        const ch = db.channels[s.id]
        const channels: string[] = ['web']
        if (ch?.telegram_connected) channels.push('telegram')
        if (ch?.whatsapp_connected) channels.push('whatsapp')
        const lastConv = db.conversations
          .filter((c) => c.store_id === s.id)
          .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at))[0]
        const storeOrders = db.orders.filter((o) => o.store_id === s.id && o.status !== 'cancelled' && o.status !== 'returned')
        const revenue = storeOrders.reduce((sum, o) => sum + Number(o.total), 0)
        return {
          id: s.id,
          name: s.name,
          phone: s.phone,
          phone_country_code: s.phone_country_code,
          owner_email: owner?.email ?? null,
          created_at: s.created_at,
          currency: s.currency,
          is_demo: s.is_demo,
          suspended_at: s.suspended_at,
          bot_enabled: s.bot_enabled,
          channels,
          whatsapp_display_phone: ch?.whatsapp_display_phone ?? null,
          whatsapp_verified_name: ch?.whatsapp_verified_name ?? null,
          telegram_bot_username: ch?.telegram_bot_username ?? null,
          last_activity: lastConv?.last_message_at ?? null,
          orders_count: db.orders.filter((o) => o.store_id === s.id).length,
          products_count: db.products.filter((p) => p.store_id === s.id && p.is_active).length,
          customers_count: db.customers.filter((c) => c.store_id === s.id).length,
          open_escalations: db.escalations.filter((e) => e.store_id === s.id && e.status === 'open').length,
          revenue: formatMoney(revenue),
        }
      }),
    )
  })

  app.post('/api/admin/stores/:id/suspend', requireAuth, requireAdmin, (req, res) => {
    const store = db.stores.find((s) => s.id === req.params.id)
    if (!store) return res.status(404).json({ detail: 'المتجر غير موجود' })
    store.suspended_at = new Date().toISOString()
    recordAudit(store.id, 'admin', 'store.suspend', store.id, null, { suspended_at: store.suspended_at })
    saveState()
    return res.status(204).end()
  })

  app.post('/api/admin/stores/:id/unsuspend', requireAuth, requireAdmin, (req, res) => {
    const store = db.stores.find((s) => s.id === req.params.id)
    if (!store) return res.status(404).json({ detail: 'المتجر غير موجود' })
    store.suspended_at = null
    recordAudit(store.id, 'admin', 'store.unsuspend', store.id, null, null)
    saveState()
    return res.status(204).end()
  })

  app.post('/api/admin/stores/:id/bot', requireAuth, requireAdmin, (req, res) => {
    const store = db.stores.find((s) => s.id === req.params.id)
    if (!store) return res.status(404).json({ detail: 'المتجر غير موجود' })
    const before = { bot_enabled: store.bot_enabled }
    store.bot_enabled = Boolean(req.body?.enabled)
    recordAudit(store.id, 'admin', 'store.update', store.id, before, { bot_enabled: store.bot_enabled })
    saveState()
    return res.json({ bot_enabled: store.bot_enabled })
  })

  app.patch('/api/admin/stores/:id', requireAuth, requireAdmin, (req, res) => {
    const store = db.stores.find((s) => s.id === req.params.id)
    if (!store) return res.status(404).json({ detail: 'المتجر غير موجود' })
    if (typeof req.body?.is_demo === 'boolean') store.is_demo = req.body.is_demo
    recordAudit(store.id, 'admin', 'store.demo_flag', store.id, null, { is_demo: store.is_demo })
    saveState()
    return res.status(204).end()
  })

  app.delete('/api/admin/stores/:id', requireAuth, requireAdmin, (req, res) => {
    const idx = db.stores.findIndex((s) => s.id === req.params.id)
    if (idx === -1) return res.status(404).json({ detail: 'المتجر غير موجود' })
    const storeId = db.stores[idx].id
    db.stores.splice(idx, 1)
    db.products = db.products.filter((x) => x.store_id !== storeId)
    db.variants = db.variants.filter((x) => x.store_id !== storeId)
    db.offers = db.offers.filter((x) => x.store_id !== storeId)
    db.zones = db.zones.filter((x) => x.store_id !== storeId)
    db.customers = db.customers.filter((x) => x.store_id !== storeId)
    db.conversations = db.conversations.filter((x) => x.store_id !== storeId)
    db.messages = db.messages.filter((x) => x.store_id !== storeId)
    db.escalations = db.escalations.filter((x) => x.store_id !== storeId)
    db.orders = db.orders.filter((x) => x.store_id !== storeId)
    db.movements = db.movements.filter((x) => x.store_id !== storeId)
    db.knowledge = db.knowledge.filter((x) => x.store_id !== storeId)
    db.interests = db.interests.filter((x) => x.store_id !== storeId)
    db.whatsappRequests = db.whatsappRequests.filter((x) => x.store_id !== storeId)
    db.pendingStockActions = db.pendingStockActions.filter((x) => x.store_id !== storeId)
    db.webSessions = db.webSessions.filter((x) => x.store_id !== storeId)
    delete db.channels[storeId]
    delete db.orderSeqByStore[storeId]
    saveState()
    return res.status(204).end()
  })

  app.get('/api/admin/users', requireAuth, requireAdmin, (_req, res) => {
    return res.json(
      db.users.map((u) => {
        const store = db.stores.find((s) => s.ownerUserId === u.id)
        return {
          id: u.id,
          email: u.email,
          is_admin: u.isAdmin,
          created_at: u.createdAt,
          store_id: store?.id ?? null,
          store_name: store?.name ?? null,
        }
      }),
    )
  })

  app.post('/api/admin/users', requireAuth, requireAdmin, (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase()
    const password = String(req.body?.password ?? '')
    const isAdmin = Boolean(req.body?.is_admin)
    if (!email || !email.includes('@')) return res.status(422).json({ detail: 'البريد الإلكتروني غير صحيح' })
    if (password.length < 6) return res.status(422).json({ detail: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' })
    if (db.users.some((u) => u.email.toLowerCase() === email)) {
      return res.status(409).json({ detail: 'هذا البريد مسجل بالفعل' })
    }
    const user: UserRecord = {
      id: newId(),
      email,
      passwordHash: hashPassword(password),
      isAdmin,
      createdAt: new Date().toISOString(),
    }
    db.users.push(user)
    saveState()
    return res.status(201).json({
      id: user.id,
      email: user.email,
      is_admin: user.isAdmin,
      created_at: user.createdAt,
      store_id: null,
      store_name: null,
    })
  })

  app.patch('/api/admin/users/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const user = db.users.find((u) => u.id === req.params.id)
    if (!user) return res.status(404).json({ detail: 'المستخدم غير موجود' })
    if (typeof req.body?.is_admin === 'boolean') {
      if (user.id === req.user!.id && !req.body.is_admin) {
        return res.status(400).json({ detail: 'لا يمكنك إزالة صلاحية الأدمن عن حسابك الحالي' })
      }
      user.isAdmin = req.body.is_admin
    }
    if (typeof req.body?.password === 'string' && req.body.password.length > 0) {
      if (req.body.password.length < 6) {
        return res.status(422).json({ detail: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' })
      }
      user.passwordHash = hashPassword(req.body.password)
    }
    saveState()
    const store = db.stores.find((s) => s.ownerUserId === user.id)
    return res.json({
      id: user.id,
      email: user.email,
      is_admin: user.isAdmin,
      created_at: user.createdAt,
      store_id: store?.id ?? null,
      store_name: store?.name ?? null,
    })
  })

  app.delete('/api/admin/users/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const idx = db.users.findIndex((u) => u.id === req.params.id)
    if (idx === -1) return res.status(404).json({ detail: 'المستخدم غير موجود' })
    if (db.users[idx].id === req.user!.id) {
      return res.status(400).json({ detail: 'لا يمكنك حذف حسابك الحالي' })
    }
    if (db.stores.some((s) => s.ownerUserId === db.users[idx].id)) {
      return res.status(409).json({ detail: 'هذا الحساب يملك متجراً؛ احذف المتجر أولاً من صفحة المتاجر' })
    }
    db.users.splice(idx, 1)
    saveState()
    return res.status(204).end()
  })

  app.get('/api/admin/orders', requireAuth, requireAdmin, (req, res) => {
    const storeId = String(req.query.store_id ?? '')
    const status = String(req.query.status ?? '')
    const q = normalizeArabic(String(req.query.q ?? ''))
    const storeMap = new Map(db.stores.map((s) => [s.id, s]))

    let list = [...db.orders].sort((a, b) => b.created_at.localeCompare(a.created_at))
    if (storeId) list = list.filter((o) => o.store_id === storeId)
    if (status) list = list.filter((o) => o.status === status)
    if (q) {
      list = list.filter((o) => {
        const s = storeMap.get(o.store_id)
        return (
          String(o.order_number).includes(q) ||
          normalizeArabic(o.customer_name ?? '').includes(q) ||
          normalizeArabic(o.customer_phone ?? '').includes(q) ||
          normalizeArabic(s?.name ?? '').includes(q)
        )
      })
    }
    return res.json(
      list.slice(0, 150).map((o) => {
        const s = storeMap.get(o.store_id)
        return {
          id: o.id,
          store_id: o.store_id,
          store_name: s?.name ?? '',
          currency: s?.currency ?? 'ILS',
          order_number: o.order_number,
          status: o.status,
          customer_name: o.customer_name,
          customer_phone: o.customer_phone,
          channel: o.channel,
          total: o.total,
          items_count: o.items.reduce((sum, it) => sum + it.quantity, 0),
          created_by_bot: o.created_by_bot,
          created_at: o.created_at,
        }
      }),
    )
  })

  app.get('/api/admin/escalations', requireAuth, requireAdmin, (req, res) => {
    const storeId = String(req.query.store_id ?? '')
    const status = String(req.query.status ?? '')
    const storeMap = new Map(db.stores.map((s) => [s.id, s]))
    let list = [...db.escalations].sort((a, b) => b.created_at.localeCompare(a.created_at))
    if (storeId) list = list.filter((e) => e.store_id === storeId)
    if (status) list = list.filter((e) => e.status === status)
    return res.json(
      list.slice(0, 150).map((e) => {
        const s = storeMap.get(e.store_id)
        const conv = db.conversations.find((c) => c.id === e.conversation_id)
        const cust = conv ? db.customers.find((c) => c.id === conv.customer_id) : null
        return {
          id: e.id,
          store_id: e.store_id,
          store_name: s?.name ?? '',
          conversation_id: e.conversation_id,
          channel: conv?.channel ?? 'web',
          customer_name: cust?.name ?? null,
          customer_phone: cust?.phone ?? null,
          rule: e.rule,
          question: e.question,
          status: e.status,
          owner_answer: e.owner_answer,
          created_at: e.created_at,
        }
      }),
    )
  })

  app.get('/api/admin/audit', requireAuth, requireAdmin, (req, res) => {
    const storeId = String(req.query.store_id ?? '')
    const actor = String(req.query.actor ?? '')
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 100) || 100))
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0)
    const storeMap = new Map(db.stores.map((s) => [s.id, s.name]))
    let list = db.audit
    if (storeId) list = list.filter((a) => a.store_id === storeId)
    if (actor) list = list.filter((a) => a.actor === actor)
    return res.json(
      list.slice(offset, offset + limit).map((a) => ({
        ...a,
        store_name: storeMap.get(a.store_id) ?? '—',
      })),
    )
  })

  app.get('/api/admin/whatsapp-requests', requireAuth, requireAdmin, (req, res) => {
    const statusFilter = String(req.query.status ?? '')
    let list = db.whatsappRequests
    if (statusFilter) list = list.filter((r) => r.status === statusFilter)
    return res.json(
      list.map((r) => {
        const store = db.stores.find((s) => s.id === r.store_id)
        return { ...r, store_name: store?.name ?? '' }
      }),
    )
  })

  app.get('/api/admin/whatsapp-config', requireAuth, requireAdmin, (req, res) => {
    const base = getPublicBaseUrl(req)
    return res.json({
      webhook_url: `${base}/webhooks/whatsapp`,
      graph_version: process.env.WHATSAPP_GRAPH_VERSION || 'v25.0',
      verify_token_configured: Boolean(process.env.WHATSAPP_VERIFY_TOKEN),
      app_secret_configured: Boolean(process.env.WHATSAPP_APP_SECRET),
    })
  })

  app.post('/api/admin/whatsapp-requests/:id/connect', requireAuth, requireAdmin, (req, res) => {
    const item = db.whatsappRequests.find((r) => r.id === req.params.id)
    if (!item) return res.status(404).json({ detail: 'الطلب غير موجود' })
    const phoneNumberId = String(req.body?.phone_number_id ?? '').trim()
    if (!phoneNumberId) return res.status(422).json({ detail: 'phone_number_id مطلوب' })
    item.status = 'connected'
    item.phone_number_id = phoneNumberId
    item.handled_at = new Date().toISOString()
    const ch = (db.channels[item.store_id] ??= {
      telegram_connected: false,
      whatsapp_connected: false,
      whatsapp_display_phone: null,
      whatsapp_verified_name: null,
      owner_telegram_linked: false,
    })
    ch.whatsapp_connected = true
    ch.whatsapp_phone_number_id = phoneNumberId
    ch.whatsapp_display_phone = item.phone
    ch.whatsapp_verified_name = item.display_name
    recordAudit(item.store_id, 'admin', 'whatsapp.connect', item.id, null, { phone: item.phone })
    saveState()
    return res.json({ display_phone_number: item.phone, verified_name: item.display_name })
  })

  app.post('/api/admin/whatsapp-requests/:id/reject', requireAuth, requireAdmin, (req, res) => {
    const item = db.whatsappRequests.find((r) => r.id === req.params.id)
    if (!item) return res.status(404).json({ detail: 'الطلب غير موجود' })
    item.status = 'rejected'
    item.reject_reason = String(req.body?.reason ?? '').trim() || null
    item.handled_at = new Date().toISOString()
    recordAudit(item.store_id, 'admin', 'whatsapp.reject', item.id, null, { reason: item.reject_reason })
    saveState()
    return res.status(204).end()
  })

  // --- Public Web Chat Simulator Webhooks ---
  app.post('/webhooks/web/:storeId/sessions', (req, res) => {
    const store = db.stores.find((s) => s.id === req.params.storeId)
    if (!store) return res.status(404).json({ detail: 'المتجر غير موجود' })

    const customerId = newId()
    const conversationId = newId()
    const now = new Date().toISOString()

    db.customers.push({
      id: customerId,
      store_id: store.id,
      name: 'عميل تجريبي',
      phone: null,
      channels: ['web'],
      external_ids: { web: customerId },
      address: null,
      first_seen_at: now,
      last_message_at: now,
    })

    db.conversations.push({
      id: conversationId,
      store_id: store.id,
      customer_id: customerId,
      channel: 'web',
      status: 'open',
      bot_paused: false,
      bot_state: emptyBotState(),
      last_message_at: now,
      created_at: now,
    })

    const sessionToken = signToken({
      kind: 'webchat',
      store_id: store.id,
      customer_id: customerId,
      conversation_id: conversationId,
    })
    db.webSessions.push({
      token: sessionToken,
      store_id: store.id,
      customer_id: customerId,
      conversation_id: conversationId,
      created_at: now,
    })
    saveState()
    return res.status(201).json({ session_token: sessionToken, customer_id: customerId })
  })

  function resolveWebSession(req: Request) {
    const token = String(req.headers['x-session-token'] ?? '').trim()
    if (!token) return null
    const payload = verifyToken<{ kind?: string; store_id?: string; customer_id?: string; conversation_id?: string }>(token)
    if (!payload || payload.kind !== 'webchat' || payload.store_id !== req.params.storeId) return null
    const conv = db.conversations.find((c) => c.id === payload.conversation_id && c.store_id === payload.store_id)
    const customer = db.customers.find((c) => c.id === payload.customer_id && c.store_id === payload.store_id)
    const store = db.stores.find((s) => s.id === payload.store_id)
    if (!conv || !customer || !store) return null
    return { store, conv, customer }
  }

  app.post('/webhooks/web/:storeId/messages', async (req, res) => {
    const ctx = resolveWebSession(req)
    if (!ctx) return res.status(401).json({ detail: 'جلسة الشات منتهية، افتح محادثة جديدة' })

    const text = String(req.body?.text ?? '').trim()
    const clientMsgId = String(req.body?.client_message_id ?? '').trim()
    const customerName = req.body?.customer_name ? String(req.body.customer_name).trim() : null
    if (!text) return res.status(422).json({ detail: 'اكتب رسالة' })

    if (clientMsgId && db.messages.some((m) => m.conversation_id === ctx.conv.id && m.external_message_id === clientMsgId)) {
      return res.json({ status: 'duplicate' })
    }

    if (customerName) ctx.customer.name = customerName
    const now = new Date().toISOString()
    db.messages.push({
      id: newId(),
      store_id: ctx.store.id,
      conversation_id: ctx.conv.id,
      sender: 'customer',
      content: text,
      buttons: [],
      external_message_id: clientMsgId || undefined,
      created_at: now,
    })
    ctx.conv.last_message_at = now
    ctx.customer.last_message_at = now
    saveState()

    const reply = await handleInboundCustomerMessage(ctx.store, ctx.conv, ctx.customer, text)
    if (reply) {
      const replyNow = new Date().toISOString()
      db.messages.push({
        id: newId(),
        store_id: ctx.store.id,
        conversation_id: ctx.conv.id,
        sender: 'bot',
        content: reply.text,
        buttons: reply.buttons,
        created_at: replyNow,
      })
      ctx.conv.last_message_at = replyNow
      saveState()
    }

    return res.json({ status: 'received' })
  })

  app.get('/webhooks/web/:storeId/conversation', (req, res) => {
    const ctx = resolveWebSession(req)
    if (!ctx) return res.status(401).json({ detail: 'جلسة غير صالحة' })
    const botReplies =
      ctx.store.bot_enabled &&
      !ctx.store.suspended_at &&
      !ctx.conv.bot_paused &&
      ctx.conv.status !== 'owner' &&
      ctx.conv.status !== 'waiting_owner' &&
      ctx.conv.status !== 'closed'
    return res.json({ status: ctx.conv.status, bot_replies: botReplies })
  })

  app.get('/webhooks/web/:storeId/messages', (req, res) => {
    const ctx = resolveWebSession(req)
    if (!ctx) return res.status(401).json({ detail: 'جلسة غير صالحة' })
    const msgs = db.messages
      .filter((m) => m.conversation_id === ctx.conv.id && m.store_id === ctx.store.id)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((m) => ({
        id: m.id,
        sender: m.sender,
        content: m.content,
        buttons: m.buttons ?? [],
        created_at: m.created_at,
      }))
    return res.json(msgs)
  })

  if (options?.startPolling && !useTelegramWebhook) {
    let pollingTelegram = false
    setInterval(async () => {
      if (pollingTelegram) return
      pollingTelegram = true
      try {
        for (const [storeId, ch] of Object.entries(db.channels)) {
          if (!ch?.telegram_connected || !ch.telegram_bot_token) continue
          const store = db.stores.find((s) => s.id === storeId)
          if (!store) continue
          try {
            const offset = (ch.telegram_last_update_id ?? 0) + 1
            const resp = await fetch(
              `https://api.telegram.org/bot${ch.telegram_bot_token}/getUpdates?timeout=0&offset=${offset}`,
            )
            if (!resp.ok) continue
            const json = (await resp.json()) as { ok?: boolean; result?: Array<Record<string, unknown>> }
            if (!json.ok || !Array.isArray(json.result) || json.result.length === 0) continue
            for (const upd of json.result) {
              const updId = typeof upd.update_id === 'number' ? upd.update_id : 0
              if (updId > (ch.telegram_last_update_id ?? 0)) {
                ch.telegram_last_update_id = updId
              }
              await processTelegramUpdate(store, upd)
            }
            saveState()
          } catch {
            // Ignore transient Telegram polling errors
          }
        }
      } finally {
        pollingTelegram = false
      }
    }, 2000)
  }

  return app
}

async function startServer() {
  await initRemoteStore()
  const app = createApp({ startPolling: !useTelegramWebhook })

  // --- Vite dev middleware or static production build ---
  const isProd = process.env.NODE_ENV === 'production'
  const distDir = path.resolve(process.cwd(), 'dist')
  if (isProd && fs.existsSync(distDir)) {
    app.use(express.static(distDir))
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'))
    })
  } else {
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    })
    app.use(vite.middlewares)
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`OrderFlow server running on http://0.0.0.0:${PORT}`)
  })
}

const isMainModule =
  !isServerless &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMainModule) {
  startServer().catch((err) => {
    console.error('Failed to start OrderFlow server:', err)
    process.exit(1)
  })
}
