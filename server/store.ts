import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Pool } from 'pg'
import * as XLSX from 'xlsx'
import { normalizeArabic, toLatinDigits } from './arabic.ts'
import type {
  AuditRecord,
  BotState,
  DatabaseState,
  OfferRecord,
  OrderStatus,
  ProductRecord,
  StoreRecord,
  VariantRecord,
} from './types.ts'

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME)
const DATA_FILE = isServerless
  ? path.join('/tmp', '.orderflow-data.json')
  : path.resolve(process.cwd(), '.orderflow-data.json')
const TOKEN_SECRET = process.env.WEB_CHAT_SECRET || crypto.randomBytes(32).toString('hex')
export const DEFAULT_VARIANT = 'الافتراضي'

export const ALLOWED_NEXT: Record<OrderStatus, OrderStatus[]> = {
  new: ['in_progress', 'cancelled'],
  in_progress: ['shipped', 'delivered', 'cancelled'],
  shipped: ['delivered', 'returned'],
  delivered: ['returned'],
  cancelled: [],
  returned: [],
}

export function newId(): string {
  return crypto.randomUUID()
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, 32).toString('hex')
  return `${salt}:${hash}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expected] = stored.split(':')
  if (!salt || !expected) return false
  const actual = crypto.scryptSync(password, salt, 32).toString('hex')
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))
}

export function signToken(payload: Record<string, unknown>): string {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('base64url')
  return `${data}.${sig}`
}

export function verifyToken<T = Record<string, unknown>>(token: string): T | null {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [data, sig] = parts
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('base64url')
  if (sig.length !== expected.length) return null
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null
  try {
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as T
  } catch {
    return null
  }
}

export function emptyBotState(): BotState {
  return {
    items: [],
    queue: [],
    address: null,
    zone_id: null,
    zone_name: null,
    phone: null,
    pending: null,
    duplicate_of_number: null,
  }
}

export function formatMoney(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2)
}

export function buildVariantName(options: Record<string, string>): string {
  const parts = [options.color, options.size].filter((v) => v && v.trim())
  if (parts.length > 0) return parts.join(' / ')
  const other = Object.values(options).filter((v) => v && v.trim())
  return other.length > 0 ? other.join(' / ') : DEFAULT_VARIANT
}

function createInitialSeed(): DatabaseState {
  return {
    users: [],
    stores: [],
    products: [],
    variants: [],
    offers: [],
    zones: [],
    customers: [],
    conversations: [],
    messages: [],
    escalations: [],
    orders: [],
    movements: [],
    knowledge: [],
    interests: [],
    audit: [],
    whatsappRequests: [],
    channels: {},
    pendingStockActions: [],
    webSessions: [],
    orderSeqByStore: {},
  }
}

export function isInstantAccountEmail(email: string): boolean {
  const clean = email.trim().toLowerCase()
  if (!clean) return false
  const ownerEmail = (process.env.OWNER_EMAIL || '').trim().toLowerCase()
  const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase()
  return clean === ownerEmail || clean === adminEmail
}

function ensureDefaultAccounts(state: DatabaseState): boolean {
  let changed = false

  // Requested store-owner account from .env: always enabled without email confirmation
  const ownerEmail = (process.env.OWNER_EMAIL || '').trim().toLowerCase()
  const ownerPassword = process.env.OWNER_PASSWORD || ''
  if (ownerEmail && ownerPassword) {
    let existingOwner = state.users.find((u) => u.email.toLowerCase() === ownerEmail)
    if (!existingOwner) {
      const seededOwner = state.users.find((u) => u.id === '11111111-1111-4111-8111-200320032003')
      if (seededOwner) {
        seededOwner.email = ownerEmail
        seededOwner.passwordHash = hashPassword(ownerPassword)
        seededOwner.isAdmin = false
        changed = true
      } else {
        state.users.push({
          id: '11111111-1111-4111-8111-200320032003',
          email: ownerEmail,
          passwordHash: hashPassword(ownerPassword),
          isAdmin: false,
          createdAt: new Date().toISOString(),
        })
        changed = true
      }
    } else {
      if (!verifyPassword(ownerPassword, existingOwner.passwordHash)) {
        existingOwner.passwordHash = hashPassword(ownerPassword)
        changed = true
      }
      if (existingOwner.isAdmin) {
        existingOwner.isAdmin = false
        changed = true
      }
    }
  }

  // Dedicated platform admin account from .env
  const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase()
  const adminPassword = process.env.ADMIN_PASSWORD || ''
  if (adminEmail && adminPassword) {
    let existingAdmin = state.users.find((u) => u.email.toLowerCase() === adminEmail)
    if (!existingAdmin) {
      const seededAdmin = state.users.find((u) => u.id === '22222222-2222-4222-8222-222222222222')
      if (seededAdmin) {
        seededAdmin.email = adminEmail
        seededAdmin.passwordHash = hashPassword(adminPassword)
        seededAdmin.isAdmin = true
        changed = true
      } else {
        state.users.push({
          id: '22222222-2222-4222-8222-222222222222',
          email: adminEmail,
          passwordHash: hashPassword(adminPassword),
          isAdmin: true,
          createdAt: new Date().toISOString(),
        })
        changed = true
      }
    } else {
      if (!verifyPassword(adminPassword, existingAdmin.passwordHash)) {
        existingAdmin.passwordHash = hashPassword(adminPassword)
        changed = true
      }
      if (!existingAdmin.isAdmin) {
        existingAdmin.isAdmin = true
        changed = true
      }
    }
  }

  if (changed && !isServerless) saveState(state)
  return changed
}

const REMOTE_STATE_ID = 'default'
let pgPool: Pool | null = null
let remoteSyncReady = false
let remoteDirty = false
let schemaInitialized = false
let initPromise: Promise<void> | null = null
let syncTimer: ReturnType<typeof setTimeout> | null = null
let syncChain: Promise<void> = Promise.resolve()

function getPgPool(): Pool | null {
  const connStr = (process.env.DATABASE_URL || '').trim()
  if (!connStr || connStr.includes('YOUR_')) return null
  if (!pgPool) {
    pgPool = new Pool({
      connectionString: connStr,
      ssl: { rejectUnauthorized: false },
      max: isServerless ? 2 : 3,
      connectionTimeoutMillis: 8000,
    })
  }
  return pgPool
}

async function uploadRemoteSnapshot(pool: Pool, state: DatabaseState): Promise<void> {
  await pool.query(
    `INSERT INTO orderflow_state (id, data, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
    [REMOTE_STATE_ID, JSON.stringify(state)],
  )
}

export function hasPendingRemoteSync(): boolean {
  return remoteDirty
}

export async function flushRemoteSync(): Promise<void> {
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
  }
  if (!remoteDirty) {
    await syncChain
    return
  }
  const pool = getPgPool()
  if (!pool) return
  const snapshot = JSON.parse(JSON.stringify(db)) as DatabaseState
  remoteDirty = false
  const run = syncChain.then(() => uploadRemoteSnapshot(pool, snapshot))
  syncChain = run.catch((err) => {
    remoteDirty = true
    console.warn('[OrderFlow] Postgres sync error:', err instanceof Error ? err.message : err)
  })
  await run.catch(() => undefined)
}

function scheduleRemoteSync(): void {
  if (!remoteSyncReady) return
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    syncTimer = null
    void flushRemoteSync()
  }, 250)
}

let activeMutations = 0

export function beginMutation(): void {
  activeMutations += 1
}

export function endMutation(): void {
  if (activeMutations > 0) activeMutations -= 1
}

export async function refreshRemoteState(): Promise<void> {
  if (!isServerless || !remoteSyncReady) return
  if (remoteDirty || activeMutations > 0) return
  const pool = getPgPool()
  if (!pool) return
  const res = await pool.query<{ data: DatabaseState }>(
    'SELECT data FROM orderflow_state WHERE id = $1 LIMIT 1',
    [REMOTE_STATE_ID],
  )
  // Re-check after await in case a mutation started while querying Postgres
  if (remoteDirty || activeMutations > 0) return
  const parsed = res.rows[0]?.data
  if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.stores)) {
    Object.assign(db, parsed)
    remoteDirty = false
  }
}

export async function initRemoteStore(): Promise<void> {
  if (initPromise) return initPromise
  initPromise = (async () => {
    const pool = getPgPool()
    if (!pool) return

    try {
      if (!schemaInitialized) {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS orderflow_state (
            id TEXT PRIMARY KEY,
            data JSONB NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `)
        await pool.query(`ALTER TABLE orderflow_state ENABLE ROW LEVEL SECURITY;`)
        schemaInitialized = true
      }

      const res = await pool.query<{ data: DatabaseState }>(
        'SELECT data FROM orderflow_state WHERE id = $1 LIMIT 1',
        [REMOTE_STATE_ID],
      )

      if (res.rows.length > 0 && res.rows[0]?.data) {
        const parsed = res.rows[0].data
        if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.stores)) {
          const useRemote = parsed.stores.length > 0 || db.stores.length === 0
          if (useRemote) {
            Object.assign(db, parsed)
            const accountsChanged = ensureDefaultAccounts(db)
            if (!isServerless) {
              fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2), 'utf8')
            }
            remoteSyncReady = true
            if (accountsChanged) {
              await uploadRemoteSnapshot(pool, db)
            }
            remoteDirty = false
            return
          }
        }
      }

      // Seed Postgres from current local state if remote is missing or empty
      ensureDefaultAccounts(db)
      await uploadRemoteSnapshot(pool, db)
      remoteSyncReady = true
      remoteDirty = false
    } catch (err) {
      console.warn('[OrderFlow] Postgres persistence init warning:', err instanceof Error ? err.message : err)
      remoteSyncReady = true
      initPromise = null
    }
  })()
  return initPromise
}

function loadState(): DatabaseState {
  if (!isServerless) {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, 'utf8')
        const parsed = JSON.parse(raw) as DatabaseState
        if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.stores)) {
          ensureDefaultAccounts(parsed)
          return parsed
        }
      }
    } catch (err) {
      console.warn('[OrderFlow] Failed to load persisted data, re-seeding:', err)
    }
  }
  const initial = createInitialSeed()
  ensureDefaultAccounts(initial)
  if (!isServerless) saveState(initial)
  return initial
}

export function saveState(state: DatabaseState = db): void {
  if (!isServerless) {
    try {
      fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2), 'utf8')
    } catch (err) {
      console.warn('[OrderFlow] Failed to persist state:', err)
    }
  }
  if (state === db) {
    remoteDirty = true
    if (!isServerless) {
      scheduleRemoteSync()
    }
  }
}

export const db: DatabaseState = loadState()

export function recordAudit(
  storeId: string,
  actor: AuditRecord['actor'],
  action: string,
  entityId: string | null,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): void {
  db.audit.unshift({
    id: newId(),
    store_id: storeId,
    actor,
    action,
    entity_id: entityId,
    before,
    after,
    created_at: new Date().toISOString(),
  })
  if (db.audit.length > 500) db.audit.length = 500
}

export function getOfferStatus(offer: OfferRecord, now = new Date()): 'live' | 'scheduled' | 'ended' | 'paused' {
  if (!offer.is_active) return 'paused'
  if (offer.starts_at && new Date(offer.starts_at) > now) return 'scheduled'
  if (offer.ends_at && new Date(offer.ends_at) < now) return 'ended'
  return 'live'
}

export function computeVariantPrice(
  basePriceStr: string,
  productId: string,
  variantId: string,
  storeOffers: OfferRecord[],
  now = new Date(),
): { unitPrice: number; listPrice: number; offerName: string | null } {
  const listPrice = Number(basePriceStr)
  let bestPrice = listPrice
  let bestOfferName: string | null = null

  for (const offer of storeOffers) {
    if (getOfferStatus(offer, now) !== 'live') continue
    if (offer.kind === 'free_delivery') continue
    const matches =
      offer.variant_id === variantId ||
      (offer.variant_id === null && offer.product_id === productId) ||
      (offer.variant_id === null && offer.product_id === null)
    if (!matches) continue

    let candidate = listPrice
    if (offer.kind === 'percent_off' && offer.percent) {
      candidate = listPrice * (1 - Number(offer.percent) / 100)
    } else if (offer.kind === 'fixed_price' && offer.fixed_price) {
      candidate = Math.min(listPrice, Number(offer.fixed_price))
    }
    if (candidate < bestPrice) {
      bestPrice = candidate
      bestOfferName = offer.name
    }
  }
  return { unitPrice: Math.max(0, Math.round(bestPrice * 100) / 100), listPrice, offerName: bestOfferName }
}

export function getStoreProductsOut(storeId: string) {
  const now = new Date()
  const storeOffers = db.offers.filter((o) => o.store_id === storeId)
  return db.products
    .filter((p) => p.store_id === storeId && p.is_active)
    .map((p) => {
      const variants = db.variants
        .filter((v) => v.store_id === storeId && v.product_id === p.id && v.is_active)
        .map((v) => {
          const eff = v.price_override ?? p.price
          const priced = computeVariantPrice(eff, p.id, v.id, storeOffers, now)
          return {
            id: v.id,
            name: v.name,
            options: v.options,
            sku: v.sku,
            price_override: v.price_override,
            effective_price: formatMoney(Number(eff)),
            stock_quantity: v.stock_quantity,
            low_stock_threshold: v.low_stock_threshold,
            is_active: v.is_active,
            offer_price: priced.offerName ? formatMoney(priced.unitPrice) : null,
            offer_name: priced.offerName,
          }
        })
      return {
        id: p.id,
        name: p.name,
        category: p.category,
        price: formatMoney(Number(p.price)),
        is_active: p.is_active,
        variants,
      }
    })
}

export function getOrderOut(order: DatabaseState['orders'][number]) {
  return {
    id: order.id,
    order_number: order.order_number,
    status: order.status,
    customer_name: order.customer_name,
    customer_phone: order.customer_phone,
    channel: order.channel,
    delivery_address: order.delivery_address,
    zone_name: order.zone_name,
    delivery_fee: order.delivery_fee,
    subtotal: order.subtotal,
    total: order.total,
    notes: order.notes,
    duplicate_of_number: order.duplicate_of_number,
    items: order.items.map((i) => ({
      product_name: i.product_name,
      variant_name: i.variant_name,
      quantity: i.quantity,
      unit_price: i.unit_price,
      list_price: i.list_price,
      notes: i.notes,
    })),
    allowed_next: ALLOWED_NEXT[order.status],
    created_at: order.created_at,
    updated_at: order.updated_at,
  }
}

export function computeSalesReport(store: StoreRecord, days: number) {
  const end = new Date()
  const dayPoints: { day: string; orders_count: number; revenue: string }[] = []
  const byDay = new Map<string, { count: number; rev: number }>()

  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(end)
    d.setUTCDate(d.getUTCDate() - i)
    const key = d.toISOString().slice(0, 10)
    byDay.set(key, { count: 0, rev: 0 })
  }

  const startKey = Array.from(byDay.keys())[0]
  const endKey = Array.from(byDay.keys())[byDay.size - 1]
  const productTotals = new Map<string, { qty: number; rev: number }>()

  const storeOrders = db.orders.filter((o) => o.store_id === store.id)
  for (const o of storeOrders) {
    if (o.status === 'cancelled' || o.status === 'returned') continue
    const dayKey = o.created_at.slice(0, 10)
    const bucket = byDay.get(dayKey)
    if (bucket) {
      bucket.count += 1
      bucket.rev += Number(o.total)
      for (const item of o.items) {
        const cur = productTotals.get(item.product_name) ?? { qty: 0, rev: 0 }
        cur.qty += item.quantity
        cur.rev += Number(item.unit_price) * item.quantity
        productTotals.set(item.product_name, cur)
      }
    }
  }

  let ordersCount = 0
  let totalRev = 0
  for (const [day, b] of byDay.entries()) {
    ordersCount += b.count
    totalRev += b.rev
    dayPoints.push({ day, orders_count: b.count, revenue: formatMoney(b.rev) })
  }

  const topProducts = Array.from(productTotals.entries())
    .map(([product_name, t]) => ({ product_name, quantity: t.qty, revenue: formatMoney(t.rev) }))
    .sort((a, b) => b.quantity - a.quantity || Number(b.revenue) - Number(a.revenue))
    .slice(0, 5)

  const newOrders = storeOrders.filter((o) => o.status === 'new').length
  const inProgressOrders = storeOrders.filter((o) => o.status === 'in_progress' || o.status === 'shipped').length

  return {
    currency: store.currency,
    phone_country_code: store.phone_country_code,
    start: startKey,
    end: endKey,
    orders_count: ordersCount,
    revenue: formatMoney(totalRev),
    average_order: ordersCount > 0 ? formatMoney(totalRev / ordersCount) : null,
    new_orders: newOrders,
    in_progress_orders: inProgressOrders,
    days: dayPoints,
    top_products: topProducts,
  }
}

export function computeLowStock(storeId: string) {
  const productsById = new Map(db.products.filter((p) => p.store_id === storeId && p.is_active).map((p) => [p.id, p]))
  return db.variants
    .filter((v) => {
      if (v.store_id !== storeId || !v.is_active) return false
      const p = productsById.get(v.product_id)
      return Boolean(p) && v.stock_quantity <= v.low_stock_threshold
    })
    .map((v) => ({
      variant_id: v.id,
      product_id: v.product_id,
      product_name: productsById.get(v.product_id)!.name,
      variant_name: v.name,
      stock_quantity: v.stock_quantity,
      low_stock_threshold: v.low_stock_threshold,
    }))
    .sort((a, b) => a.stock_quantity - b.stock_quantity || a.product_name.localeCompare(b.product_name, 'ar'))
}

export function computeStockByProduct(storeId: string) {
  const variantsByProduct = new Map<string, VariantRecord[]>()
  for (const v of db.variants) {
    if (v.store_id === storeId && v.is_active) {
      const list = variantsByProduct.get(v.product_id) ?? []
      list.push(v)
      variantsByProduct.set(v.product_id, list)
    }
  }
  return db.products
    .filter((p) => p.store_id === storeId && p.is_active)
    .map((p) => {
      const vars = variantsByProduct.get(p.id) ?? []
      return {
        product_id: p.id,
        name: p.name,
        variants_count: vars.length,
        total_stock: vars.reduce((sum, v) => sum + v.stock_quantity, 0),
      }
    })
    .sort((a, b) => a.total_stock - b.total_stock || a.name.localeCompare(b.name, 'ar'))
}

export function computeForecast(storeId: string, withinDays: number) {
  const WINDOW_DAYS = 28
  const cutoff = Date.now() - WINDOW_DAYS * 86_400_000
  const productsById = new Map(db.products.filter((p) => p.store_id === storeId && p.is_active).map((p) => [p.id, p]))

  const soldByVariant = new Map<string, { sold: number; firstMove: number }>()
  for (const m of db.movements) {
    if (m.store_id !== storeId) continue
    const ts = new Date(m.created_at).getTime()
    if (ts < cutoff) continue
    if (m.reason !== 'order' && m.reason !== 'order_cancel' && m.reason !== 'order_return') continue
    const cur = soldByVariant.get(m.variant_id) ?? { sold: 0, firstMove: ts }
    cur.sold += -m.delta
    if (ts < cur.firstMove) cur.firstMove = ts
    soldByVariant.set(m.variant_id, cur)
  }

  const items = []
  for (const v of db.variants) {
    if (v.store_id !== storeId || !v.is_active || v.stock_quantity <= 0) continue
    const prod = productsById.get(v.product_id)
    if (!prod) continue
    const stat = soldByVariant.get(v.id)
    if (!stat || stat.sold <= 0) continue
    const activeDays = Math.max(1, Math.min(WINDOW_DAYS, Math.ceil((Date.now() - stat.firstMove) / 86_400_000)))
    const dailyRate = stat.sold / activeDays
    if (dailyRate <= 0) continue
    const daysLeft = Math.floor(v.stock_quantity / dailyRate)
    if (daysLeft > withinDays) continue
    const runOut = new Date(Date.now() + daysLeft * 86_400_000).toISOString().slice(0, 10)
    items.push({
      variant_id: v.id,
      product_id: prod.id,
      product_name: prod.name,
      variant_name: v.name,
      stock_quantity: v.stock_quantity,
      sold: stat.sold,
      daily_rate: formatMoney(dailyRate),
      days_left: daysLeft,
      run_out_date: runOut,
    })
  }
  items.sort((a, b) => a.days_left - b.days_left || a.product_name.localeCompare(b.product_name, 'ar'))
  return { window_days: WINDOW_DAYS, within_days: withinDays, items }
}

const HEADER_ALIASES: Record<string, string> = {
  product_name: 'product_name',
  product: 'product_name',
  name: 'product_name',
  'اسم المنتج': 'product_name',
  'المنتج': 'product_name',
  price: 'price',
  'السعر': 'price',
  quantity: 'quantity',
  qty: 'quantity',
  'الكمية': 'quantity',
  color: 'color',
  colour: 'color',
  'اللون': 'color',
  size: 'size',
  'المقاس': 'size',
  'الحجم': 'size',
  variant_price: 'variant_price',
  'سعر خاص': 'variant_price',
  'سعر النسخة': 'variant_price',
  sku: 'sku',
  category: 'category',
  'التصنيف': 'category',
  description: 'description',
  'الوصف': 'description',
  aliases: 'aliases',
  'أسماء بديلة': 'aliases',
}

export function parseImportSpreadsheet(storeId: string, filename: string, buffer: Buffer) {
  const lower = filename.toLowerCase()
  if (!lower.endsWith('.xlsx') && !lower.endsWith('.csv')) {
    throw new Error('نوع الملف غير مدعوم. ارفع ملف .xlsx أو .csv')
  }
  const wb = XLSX.read(buffer, { type: 'buffer' })
  const sheetName = wb.SheetNames[0]
  if (!sheetName) throw new Error('الملف فاضي')
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, defval: '' })
  if (rows.length < 2) throw new Error('الملف فاضي')

  const headers = (rows[0] as unknown[]).map((h) => {
    const raw = String(h ?? '').trim()
    return HEADER_ALIASES[raw.toLowerCase()] || HEADER_ALIASES[raw] || null
  })
  for (const req of ['product_name', 'price', 'quantity']) {
    if (!headers.includes(req)) throw new Error(`أعمدة ناقصة: ${req}`)
  }

  const existingProducts = new Map<string, ProductRecord>()
  for (const p of db.products) {
    if (p.store_id === storeId && p.is_active) {
      existingProducts.set(normalizeArabic(p.name), p)
    }
  }

  const errors: { row: number; message: string }[] = []
  const grouped = new Map<
    string,
    {
      name: string
      price: string
      category: string | null
      description: string | null
      aliases: string[]
      is_new: boolean
      existing_product_id?: string
      variants: {
        row: number
        name: string
        options: Record<string, string>
        quantity: number
        current_quantity: number | null
        price_override: string | null
        sku: string | null
      }[]
    }
  >()

  let totalRows = 0
  let validRows = 0
  for (let i = 1; i < rows.length; i += 1) {
    const values = rows[i] as unknown[]
    const rec: Record<string, string> = {}
    headers.forEach((key, idx) => {
      if (key && !(key in rec)) rec[key] = String(values[idx] ?? '').trim()
    })
    if (!Object.values(rec).some(Boolean)) continue
    totalRows += 1
    const rowNum = i + 1
    const pname = rec.product_name?.replace(/\s+/g, ' ').trim()
    if (!pname) {
      errors.push({ row: rowNum, message: 'اسم المنتج ناقص' })
      continue
    }
    const priceNum = Number(toLatinDigits(rec.price || ''))
    if (!Number.isFinite(priceNum) || priceNum < 0) {
      errors.push({ row: rowNum, message: 'السعر مش رقم صحيح' })
      continue
    }
    const qtyNum = Number(toLatinDigits(rec.quantity || ''))
    if (!Number.isInteger(qtyNum) || qtyNum < 0) {
      errors.push({ row: rowNum, message: 'الكمية لازم تكون عدد صحيح >= 0' })
      continue
    }
    let priceOverride: string | null = null
    if (rec.variant_price) {
      const vp = Number(toLatinDigits(rec.variant_price))
      if (!Number.isFinite(vp) || vp < 0) {
        errors.push({ row: rowNum, message: 'سعر النسخة مش رقم صحيح' })
        continue
      }
      priceOverride = formatMoney(vp)
    }

    const options: Record<string, string> = {}
    if (rec.color) options.color = toLatinDigits(rec.color)
    if (rec.size) options.size = toLatinDigits(rec.size)
    const vName = buildVariantName(options)

    const pKey = normalizeArabic(pname)
    const existingP = existingProducts.get(pKey)
    let group = grouped.get(pKey)
    if (!group) {
      group = {
        name: pname,
        price: formatMoney(priceNum),
        category: rec.category || null,
        description: rec.description || null,
        aliases: rec.aliases ? rec.aliases.split(/[،,]/).map((s) => s.trim()).filter(Boolean) : [],
        is_new: !existingP,
        existing_product_id: existingP?.id,
        variants: [],
      }
      grouped.set(pKey, group)
    }

    let currentQty: number | null = null
    if (existingP) {
      const existingV = db.variants.find(
        (v) =>
          v.store_id === storeId &&
          v.product_id === existingP.id &&
          v.is_active &&
          normalizeArabic(v.name) === normalizeArabic(vName),
      )
      if (existingV) currentQty = existingV.stock_quantity
    }

    group.variants.push({
      row: rowNum,
      name: vName,
      options,
      quantity: qtyNum,
      current_quantity: currentQty,
      price_override: priceOverride,
      sku: rec.sku || null,
    })
    validRows += 1
  }

  return {
    total_rows: totalRows,
    valid_rows: validRows,
    errors,
    products: Array.from(grouped.values()),
  }
}

export function applyImportPlan(storeId: string, preview: ReturnType<typeof parseImportSpreadsheet>) {
  let productsCreated = 0
  let productsUpdated = 0
  let variantsCreated = 0
  let variantsUpdated = 0
  let movements = 0

  for (const pPlan of preview.products) {
    let product = pPlan.existing_product_id
      ? db.products.find((p) => p.id === pPlan.existing_product_id && p.store_id === storeId)
      : undefined
    if (!product) {
      product = {
        id: newId(),
        store_id: storeId,
        name: pPlan.name,
        category: pPlan.category,
        description: pPlan.description,
        aliases: pPlan.aliases,
        price: pPlan.price,
        is_active: true,
        created_at: new Date().toISOString(),
      }
      db.products.push(product)
      productsCreated += 1
    } else {
      product.price = pPlan.price
      if (pPlan.category) product.category = pPlan.category
      productsUpdated += 1
    }

    for (const vPlan of pPlan.variants) {
      const existingV = db.variants.find(
        (v) =>
          v.store_id === storeId &&
          v.product_id === product!.id &&
          v.is_active &&
          normalizeArabic(v.name) === normalizeArabic(vPlan.name),
      )
      if (!existingV) {
        const nv: VariantRecord = {
          id: newId(),
          product_id: product.id,
          store_id: storeId,
          name: vPlan.name,
          options: vPlan.options,
          sku: vPlan.sku,
          price_override: vPlan.price_override,
          stock_quantity: vPlan.quantity,
          low_stock_threshold: 5,
          is_active: true,
        }
        db.variants.push(nv)
        db.movements.push({
          id: newId(),
          store_id: storeId,
          product_id: product.id,
          variant_id: nv.id,
          delta: vPlan.quantity,
          reason: 'import',
          created_at: new Date().toISOString(),
        })
        variantsCreated += 1
        movements += 1
      } else {
        const delta = vPlan.quantity - existingV.stock_quantity
        existingV.stock_quantity = vPlan.quantity
        if (vPlan.price_override !== null) existingV.price_override = vPlan.price_override
        if (vPlan.sku !== null) existingV.sku = vPlan.sku
        if (delta !== 0) {
          db.movements.push({
            id: newId(),
            store_id: storeId,
            product_id: product.id,
            variant_id: existingV.id,
            delta,
            reason: 'import',
            created_at: new Date().toISOString(),
          })
          movements += 1
        }
        variantsUpdated += 1
      }
    }
  }

  saveState()
  return {
    products_created: productsCreated,
    products_updated: productsUpdated,
    variants_created: variantsCreated,
    variants_updated: variantsUpdated,
    movements,
    skipped_rows: preview.errors,
  }
}
