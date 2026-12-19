import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { askAssistant } from '../lib/api'

type Line = { id: number; who: 'owner' | 'bot'; text: string }
let nextId = 1

/**
 * Read-only assistant on every dashboard page (task 3.13): questions about sales, orders and
 * stock. Answers come from the database; it never changes anything.
 */
export default function AssistantDrawer() {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [lines, setLines] = useState<Line[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const logRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }) }, [lines])
  useEffect(() => { if (open) inputRef.current?.focus() }, [open])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const add = (who: Line['who'], msg: string) => setLines((ls) => [...ls, { id: nextId++, who, text: msg }])

  async function ask(question: string) {
    const q = question.trim()
    if (!q || busy) return
    setText('')
    add('owner', q)
    setBusy(true)
    try {
      add('bot', (await askAssistant(q)).reply)
    } catch (err) {
      add('bot', (err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const submit = (e: FormEvent) => { e.preventDefault(); ask(text) }

  return (
    <>
      <button type="button" className="assistant-fab" aria-expanded={open} aria-controls="assistant-drawer"
        onClick={() => setOpen((o) => !o)}>
        {open ? t.common.close : t.assistant.fabOpen}
      </button>
      {open && (
        <aside className="assistant-drawer card chat" id="assistant-drawer" aria-label={t.assistant.title}>
          <div className="row">
            <h2>{t.assistant.title}</h2>
            <span className="spacer" />
            <button type="button" className="link" onClick={() => setOpen(false)}>{t.common.close}</button>
          </div>
          <p className="muted small">{t.assistant.subtitle}</p>
          <div className="chat-log" ref={logRef} aria-live="polite">
            {lines.length === 0 && (
              <div className="assistant-examples">
                {t.assistant.examples.map((ex) => (
                  <button key={ex} type="button" className="link small" disabled={busy} onClick={() => ask(ex)}>{ex}</button>
                ))}
              </div>
            )}
            {lines.map((l) => (
              <div key={l.id} className={`bubble ${l.who === 'owner' ? 'customer' : 'bot'}`}>
                <span className="who">{l.who === 'owner' ? t.common.you : t.common.assistant}</span>
                {l.text}
              </div>
            ))}
            {busy && <p className="muted small">{t.assistant.searching}</p>}
          </div>
          <form className="chat-input" onSubmit={submit}>
            <input ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} maxLength={500}
              placeholder={t.assistant.placeholder} aria-label={t.assistant.inputAria} disabled={busy} />
            <button type="submit" disabled={busy || !text.trim()}>{busy ? t.common.saving : t.assistant.askBtn}</button>
          </form>
        </aside>
      )}
    </>
  )
}
