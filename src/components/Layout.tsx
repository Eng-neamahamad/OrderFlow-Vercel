import { useCallback, useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { signOut, useAuth } from '../auth/AuthProvider'
import { useI18n } from '../i18n/I18nProvider'
import { getLowStock, listConversations, listOrders } from '../lib/api'
import { useStore } from '../store/StoreProvider'
import AssistantDrawer from './AssistantDrawer'
import { BotOffBanner, BotSwitch } from './BotSwitch'
import LanguageToggle from './LanguageToggle'

const COUNTS_MS = 30_000

/** What is waiting for the owner right now: escalated chats and new orders. */
function useWaitingCounts() {
  const [counts, setCounts] = useState({ chats: 0, orders: 0, lowStock: 0 })
  const location = useLocation()

  const load = useCallback(async () => {
    try {
      const [chats, orders, low] = await Promise.all([
        listConversations('waiting', ''), listOrders({ status: 'new' }), getLowStock(),
      ])
      setCounts({ chats: chats.length, orders: orders.length, lowStock: low.length })
    } catch {
      // Counts are a hint; the pages themselves show errors.
    }
  }, [])

  useEffect(() => {
    load()
    const timer = window.setInterval(load, COUNTS_MS)
    return () => window.clearInterval(timer)
  }, [load, location.pathname])

  return counts
}

function Count({ n, label }: { n: number; label: string }) {
  if (n <= 0) return null
  return <span className="count" aria-label={`${n} ${label}`}>{n}</span>
}

/** Dashboard frame: sidebar grouped by job, with counts of what needs the owner. */
export default function Layout() {
  const { store } = useStore()
  const { session } = useAuth()
  const { t } = useI18n()
  const counts = useWaitingCounts()
  const [menuOpen, setMenuOpen] = useState(false)
  const location = useLocation()

  useEffect(() => setMenuOpen(false), [location.pathname])

  const waiting = counts.chats + counts.orders

  return (
    <div className={`app ${menuOpen ? 'menu-open' : ''}`}>
      <header className="mobilebar">
        <button type="button" onClick={() => setMenuOpen(true)} aria-expanded={menuOpen} aria-controls="sidebar">{t.common.menu}</button>
        <strong>{store?.name}</strong>
        <span className="spacer" />
        <Count n={waiting} label={t.layout.waitingAria} />
        <LanguageToggle variant="mobile" />
      </header>

      <aside className="sidebar" id="sidebar">
        <div className="brand">
          {store?.name}
          <small>{t.layout.brandSub}</small>
        </div>
        <BotSwitch className="in-sidebar" />

        <nav className="nav-group" aria-label={t.layout.navToday}>
          <span>{t.layout.navToday}</span>
          <NavLink to="/dashboard">{t.layout.navOverview}</NavLink>
          <NavLink to="/conversations">{t.layout.navConversations} <Count n={counts.chats} label={t.layout.waitingChatsAria} /></NavLink>
          <NavLink to="/orders">{t.layout.navOrders} <Count n={counts.orders} label={t.layout.waitingOrdersAria} /></NavLink>
          <NavLink to="/customers">{t.layout.navCustomers}</NavLink>
        </nav>

        <nav className="nav-group" aria-label={t.layout.navStore}>
          <span>{t.layout.navStore}</span>
          <NavLink to="/products">{t.layout.navProducts}</NavLink>
          <NavLink to="/stock">{t.layout.navStock} <Count n={counts.lowStock} label={t.layout.lowStockAria} /></NavLink>
          <NavLink to="/knowledge">{t.layout.navKnowledge}</NavLink>
        </nav>

        <nav className="nav-group" aria-label={t.layout.navTest}>
          <span>{t.layout.navTest}</span>
          <NavLink to="/simulator">{t.layout.navSimulator}</NavLink>
          <NavLink to="/settings">{t.layout.navSettings}</NavLink>
          <NavLink to="/activity">{t.layout.navActivity}</NavLink>
        </nav>

        <div className="sidebar-foot">
          <LanguageToggle variant="sidebar" />
          <span dir="ltr">{session?.user.email}</span>
          <button type="button" className="link" onClick={signOut}>{t.common.signOut}</button>
        </div>
      </aside>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <main className="shell">
        <BotOffBanner />
        <Outlet />
      </main>
      <AssistantDrawer />
    </div>
  )
}
