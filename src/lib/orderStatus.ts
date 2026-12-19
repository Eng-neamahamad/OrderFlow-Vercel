import type { OrderStatus } from './api'

/** CSS class for each order status badge (orders page, customers page). */
export const ORDER_STATUS_CLS: Record<OrderStatus, string> = {
  new: 'status-new',
  in_progress: 'warn',
  shipped: 'warn',
  delivered: '',
  cancelled: 'muted-badge',
  returned: 'muted-badge',
}

/** Orders that are not sales: shown faded. */
export const isClosedWithoutSale = (s: OrderStatus) => s === 'cancelled' || s === 'returned'
