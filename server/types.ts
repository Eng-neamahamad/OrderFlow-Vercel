export type OrderStatus =
  | 'new'
  | 'in_progress'
  | 'shipped'
  | 'delivered'
  | 'cancelled'
  | 'returned'

export type ConversationMode = 'bot' | 'paused' | 'waiting_owner' | 'owner' | 'closed'

export type EscalationRule =
  | 'human_requested'
  | 'complaint'
  | 'allergy_ingredients'
  | 'discount'
  | 'large_order'
  | 'return_request'
  | 'order_status'
  | 'unknown_zone'
  | 'not_in_data'
  | 'llm_failure'

export interface UserRecord {
  id: string
  email: string
  passwordHash: string
  isAdmin: boolean
  createdAt: string
}

export interface StoreRecord {
  id: string
  ownerUserId: string
  name: string
  phone: string | null
  currency: string
  phone_country_code: string
  timezone: string
  bot_enabled: boolean
  is_demo: boolean
  suspended_at: string | null
  large_order_item_qty: number
  large_order_total_qty: number
  large_order_amount: number
  created_at: string
}

export interface VariantRecord {
  id: string
  product_id: string
  store_id: string
  name: string
  options: Record<string, string>
  sku: string | null
  price_override: string | null
  stock_quantity: number
  low_stock_threshold: number
  is_active: boolean
}

export interface ProductRecord {
  id: string
  store_id: string
  name: string
  category: string | null
  description: string | null
  aliases: string[]
  price: string
  is_active: boolean
  created_at: string
}

export type OfferKind = 'percent_off' | 'fixed_price' | 'free_delivery'

export interface OfferRecord {
  id: string
  store_id: string
  name: string
  kind: OfferKind
  product_id: string | null
  variant_id: string | null
  percent: string | null
  fixed_price: string | null
  min_order_total: string | null
  starts_at: string | null
  ends_at: string | null
  is_active: boolean
  created_at: string
}

export interface ZoneRecord {
  id: string
  store_id: string
  name: string
  fee: string
  is_active: boolean
  is_pickup: boolean
}

export interface CustomerRecord {
  id: string
  store_id: string
  name: string | null
  phone: string | null
  channels: string[]
  external_ids: Record<string, string>
  address: string | null
  first_seen_at: string
  last_message_at: string | null
}

export interface DraftItem {
  product_id: string
  variant_id: string
  product_name: string
  variant_name: string
  quantity: number
}

export interface QueuedItem {
  product_text: string
  color?: string | null
  size?: string | null
  quantity: number
}

export interface PendingChoice {
  kind: 'product' | 'variant' | 'stock' | 'address' | 'phone' | 'confirm' | 'duplicate_confirm'
  item?: QueuedItem
  options?: { id: string; title: string; product_id?: string; variant_id?: string }[]
}

export interface BotState {
  items: DraftItem[]
  queue: QueuedItem[]
  address: string | null
  zone_id: string | null
  zone_name: string | null
  phone: string | null
  pending: PendingChoice | null
  duplicate_of_number: number | null
}

export interface MessageButton {
  id: string
  title: string
}

export interface MessageRecord {
  id: string
  store_id: string
  conversation_id: string
  sender: 'customer' | 'bot' | 'owner'
  content: string
  buttons: MessageButton[]
  external_message_id?: string
  created_at: string
}

export interface EscalationRecord {
  id: string
  store_id: string
  conversation_id: string
  rule: EscalationRule | string | null
  question: string
  status: 'open' | 'answered'
  owner_answer: string | null
  save_to_kb: boolean | null
  created_at: string
}

export interface ConversationRecord {
  id: string
  store_id: string
  customer_id: string
  channel: 'web' | 'telegram' | 'whatsapp'
  status: 'open' | 'waiting_owner' | 'owner' | 'closed'
  bot_paused: boolean
  bot_state: BotState
  last_message_at: string
  created_at: string
}

export interface OrderItemRecord {
  product_id: string
  variant_id: string
  product_name: string
  variant_name: string | null
  quantity: number
  unit_price: string
  list_price: string | null
  notes: string | null
}

export interface OrderRecord {
  id: string
  store_id: string
  customer_id: string
  conversation_id: string | null
  order_number: number
  tracking_token: string
  status: OrderStatus
  customer_name: string | null
  customer_phone: string | null
  channel: string
  delivery_address: string | null
  zone_id: string | null
  zone_name: string | null
  delivery_fee: string
  subtotal: string
  total: string
  notes: string | null
  duplicate_of_number: number | null
  created_by_bot: boolean
  is_synthetic: boolean
  items: OrderItemRecord[]
  created_at: string
  updated_at: string
}

export interface InventoryMovementRecord {
  id: string
  store_id: string
  product_id: string
  variant_id: string
  delta: number
  reason: 'manual' | 'import' | 'order' | 'order_cancel' | 'order_return' | 'owner_chat'
  created_at: string
}

export interface KnowledgeRecord {
  id: string
  store_id: string
  question: string | null
  answer: string
  source: 'upload' | 'owner_answer' | 'manual'
  is_active: boolean
  created_at: string
}

export interface CustomerInterestRecord {
  id: string
  store_id: string
  customer_id: string
  variant_id: string
  notified_at: string | null
  created_at: string
}

export interface AuditRecord {
  id: string
  store_id: string
  actor: 'owner' | 'bot' | 'system' | 'admin'
  action: string
  entity_id: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  created_at: string
}

export interface WhatsAppRequestRecord {
  id: string
  store_id: string
  phone: string
  display_name: string
  status: 'pending' | 'connected' | 'rejected'
  reject_reason: string | null
  phone_number_id: string | null
  created_at: string
  handled_at: string | null
}

export interface ChannelConnection {
  telegram_bot_username?: string | null
  telegram_bot_token?: string | null
  telegram_last_update_id?: number
  telegram_webhook_url?: string | null
  telegram_connected: boolean
  whatsapp_connected: boolean
  whatsapp_display_phone: string | null
  whatsapp_verified_name: string | null
  whatsapp_phone_number_id?: string | null
  whatsapp_access_token?: string | null
  owner_telegram_linked: boolean
}

export interface PendingStockActionRecord {
  id: string
  store_id: string
  product_id: string
  variant_id: string
  product_name: string
  variant_name: string
  old_stock: number
  new_stock: number
  expires_at: string
}

export interface WebSessionRecord {
  token: string
  store_id: string
  customer_id: string
  conversation_id: string
  created_at: string
}

export interface DatabaseState {
  users: UserRecord[]
  stores: StoreRecord[]
  products: ProductRecord[]
  variants: VariantRecord[]
  offers: OfferRecord[]
  zones: ZoneRecord[]
  customers: CustomerRecord[]
  conversations: ConversationRecord[]
  messages: MessageRecord[]
  escalations: EscalationRecord[]
  orders: OrderRecord[]
  movements: InventoryMovementRecord[]
  knowledge: KnowledgeRecord[]
  interests: CustomerInterestRecord[]
  audit: AuditRecord[]
  whatsappRequests: WhatsAppRequestRecord[]
  channels: Record<string, ChannelConnection>
  pendingStockActions: PendingStockActionRecord[]
  webSessions: WebSessionRecord[]
  orderSeqByStore: Record<string, number>
}
