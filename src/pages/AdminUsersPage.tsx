import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { useI18n } from '../i18n/I18nProvider'
import {
  createAdminUser,
  deleteAdminUser,
  listAdminUsers,
  updateAdminUser,
  type AdminUser,
} from '../lib/api'

/** Platform user & admin management: create confirmed accounts, promote/demote admins, reset passwords, delete users. */
export default function AdminUsersPage() {
  const { session } = useAuth()
  const { t, fmtDate } = useI18n()
  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [search, setSearch] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [resetUserId, setResetUserId] = useState<string | null>(null)
  const [resetPassword, setResetPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setUsers(await listAdminUsers())
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => { load() }, [load])

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const created = await createAdminUser({ email: email.trim(), password, is_admin: isAdmin })
      setEmail('')
      setPassword('')
      setIsAdmin(false)
      setNotice(t.adminUsers.createdMsg(created.email))
      await load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleRole(u: AdminUser) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await updateAdminUser(u.id, { is_admin: !u.is_admin })
      await load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function submitReset(e: FormEvent, u: AdminUser) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await updateAdminUser(u.id, { password: resetPassword })
      setResetUserId(null)
      setResetPassword('')
      setNotice(t.adminUsers.passUpdatedMsg)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete(u: AdminUser) {
    if (!window.confirm(t.adminUsers.confirmDelete(u.email))) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await deleteAdminUser(u.id)
      await load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const q = search.trim().toLowerCase()
  const filtered = (users ?? []).filter((u) => {
    if (!q) return true
    return u.email.toLowerCase().includes(q) || (u.store_name ?? '').toLowerCase().includes(q)
  })
  const dateOpts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }

  return (
    <section className="stack wide">
      <div className="row">
        <h1>{t.adminUsers.title}</h1>
        <span className="spacer" />
        <button type="button" className="link" onClick={load}>{t.common.refresh}</button>
      </div>
      <p className="muted small">{t.adminUsers.subtitle}</p>

      <form className="card wide stack" onSubmit={handleCreate}>
        <h2 className="no-margin">{t.adminUsers.createTitle}</h2>
        <div className="form-grid">
          <label>
            {t.adminUsers.emailLabel}
            <input type="email" dir="ltr" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            {t.adminUsers.passwordLabel}
            <input type="text" dir="ltr" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        </div>
        <label className="inline-check">
          <input type="checkbox" checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} />
          {t.adminUsers.roleAdminCheck}
        </label>
        <div className="row-actions">
          <button type="submit" disabled={busy}>{t.adminUsers.createBtn}</button>
        </div>
      </form>

      {notice && <p className="msg info">{notice}</p>}
      {error && <p className="msg error" role="alert">{error}</p>}

      <div className="filters">
        <input
          type="search"
          placeholder={t.adminUsers.searchPlaceholder}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {!users && !error && <p className="muted">{t.common.loading}</p>}
      {users && filtered.length === 0 && <p className="muted">{t.adminUsers.empty}</p>}
      {users && filtered.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.adminUsers.colUser}</th>
                <th>{t.adminUsers.colRole}</th>
                <th>{t.adminUsers.colStore}</th>
                <th>{t.adminUsers.colCreated}</th>
                <th>{t.adminUsers.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((u) => {
                const isSelf = session?.user.id === u.id || session?.user.email === u.email
                return (
                  <tr key={u.id}>
                    <td dir="ltr"><strong>{u.email}</strong></td>
                    <td>
                      <span className={`badge ${u.is_admin ? '' : 'muted-badge'}`}>
                        {u.is_admin ? t.adminUsers.roleAdmin : t.adminUsers.roleOwner}
                      </span>
                    </td>
                    <td>{u.store_name || <span className="muted">{t.adminUsers.noStore}</span>}</td>
                    <td>{fmtDate(u.created_at, dateOpts)}</td>
                    <td>
                      {resetUserId === u.id ? (
                        <form className="inline-form row-actions" onSubmit={(e) => submitReset(e, u)}>
                          <input
                            type="text"
                            dir="ltr"
                            required
                            minLength={6}
                            placeholder="••••••"
                            value={resetPassword}
                            onChange={(e) => setResetPassword(e.target.value)}
                          />
                          <button type="submit" disabled={busy}>{t.common.save}</button>
                          <button type="button" className="link" onClick={() => { setResetUserId(null); setResetPassword('') }}>
                            {t.common.cancel}
                          </button>
                        </form>
                      ) : (
                        <div className="row-actions">
                          {!isSelf && (
                            <button type="button" className="link" disabled={busy} onClick={() => toggleRole(u)}>
                              {u.is_admin ? t.adminUsers.removeAdmin : t.adminUsers.makeAdmin}
                            </button>
                          )}
                          <button
                            type="button"
                            className="link"
                            disabled={busy}
                            onClick={() => { setResetUserId(u.id); setResetPassword('') }}
                          >
                            {t.adminUsers.resetPassBtn}
                          </button>
                          {!isSelf && !u.store_id && (
                            <button type="button" className="link danger" disabled={busy} onClick={() => handleDelete(u)}>
                              {t.adminUsers.deleteBtn}
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
