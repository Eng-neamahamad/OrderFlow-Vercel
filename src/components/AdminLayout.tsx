import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { signOut, useAuth } from '../auth/AuthProvider'
import { useI18n } from '../i18n/I18nProvider'
import { listAdminWhatsAppRequests } from '../lib/api'
import LanguageToggle from './LanguageToggle'

/** Frame for the platform admin pages: full platform control console. */
export default function AdminLayout() {
  const { session } = useAuth()
  const { t } = useI18n()
  const [menuOpen, setMenuOpen] = useState(false)
  const [pendingWa, setPendingWa] = useState(0)
  const location = useLocation()

  useEffect(() => setMenuOpen(false), [location.pathname])
  useEffect(() => { document.title = t.pageTitleAdmin }, [t.pageTitleAdmin])
  useEffect(() => {
    listAdminWhatsAppRequests('pending')
      .then((rows) => setPendingWa(rows.length))
      .catch(() => {})
  }, [location.pathname])

  return (
    <div className={`app ${menuOpen ? 'menu-open' : ''}`}>
      <header className="mobilebar">
        <button type="button" onClick={() => setMenuOpen(true)} aria-expanded={menuOpen} aria-controls="sidebar">{t.common.menu}</button>
        <strong>{t.adminLayout.title}</strong>
        <span className="spacer" />
        {pendingWa > 0 && <span className="count">{pendingWa}</span>}
        <LanguageToggle variant="mobile" />
      </header>

      <aside className="sidebar" id="sidebar">
        <div className="brand">
          {t.adminLayout.title}
          <small>{t.adminLayout.subtitle}</small>
        </div>

        <nav className="nav-group" aria-label={t.adminLayout.navGroup}>
          <span>{t.adminLayout.navGroup}</span>
          <NavLink to="/admin" end>{t.adminLayout.navOverview}</NavLink>
          <NavLink to="/admin/stores">{t.adminLayout.navStores}</NavLink>
          <NavLink to="/admin/users">{t.adminLayout.navUsers}</NavLink>
          <NavLink to="/admin/monitor">{t.adminLayout.navMonitor}</NavLink>
          <NavLink to="/admin/whatsapp">
            {t.adminLayout.navWhatsapp}
            {pendingWa > 0 && <span className="count">{pendingWa}</span>}
          </NavLink>
          <NavLink to="/admin/audit">{t.adminLayout.navAudit}</NavLink>
        </nav>

        <div className="sidebar-foot">
          <LanguageToggle variant="sidebar" />
          <span dir="ltr">{session?.user.email}</span>
          <button type="button" className="link" onClick={signOut}>{t.common.signOut}</button>
        </div>
      </aside>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <main className="shell">
        <Outlet />
      </main>
    </div>
  )
}
