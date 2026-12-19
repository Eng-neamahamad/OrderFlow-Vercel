import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useI18n } from '../i18n/I18nProvider'
import {
  answerEscalation,
  getConversation,
  listConversations,
  pauseConversation,
  replyToConversation,
  resumeConversation,
  type ConversationDetail,
  type ConversationEscalation,
  type ConversationMode,
  type ConversationSummary,
  type ConversationView,
} from '../lib/api'

const MODE_CLS: Record<ConversationMode, string> = {
  waiting_owner: 'danger',
  owner: 'warn',
  paused: 'warn',
  bot: '',
  closed: 'muted-badge',
}

const LIST_MS = 10_000
const DETAIL_MS = 4_000

export default function ConversationsPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { t, fmtDate } = useI18n()
  const [list, setList] = useState<ConversationSummary[] | null>(null)
  const [view, setView] = useState<ConversationView>('')
  const [query, setQuery] = useState('')
  const [q, setQ] = useState('')
  const [error, setError] = useState<string | null>(null)

  const customerLabel = (c: { customer_name: string | null; customer_phone: string | null }) =>
    c.customer_name || c.customer_phone || t.conversations.unnamedCustomer

  const fmt = (iso: string) => fmtDate(iso, { dateStyle: 'short', timeStyle: 'short' })

  const loadList = useCallback(async () => {
    try {
      setList(await listConversations(view, q))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [view, q])

  useEffect(() => {
    loadList()
    const timer = window.setInterval(loadList, LIST_MS)
    return () => window.clearInterval(timer)
  }, [loadList])

  useEffect(() => {
    const tmr = window.setTimeout(() => setQ(query.trim()), 300)
    return () => window.clearTimeout(tmr)
  }, [query])

  return (
    <section className="stack wide conv-page">
      <div className="conversations">
        <div className={`conv-list ${id ? 'has-selection' : ''}`}>
          <div className="conv-list-head">
            <div className="row">
              <h1>{t.conversations.title}</h1>
              <span className="spacer" />
              <button type="button" className="link small" onClick={loadList}>{t.common.refresh}</button>
            </div>
            <div className="tabs" role="tablist" aria-label={t.conversations.filterAria}>
              {t.conversations.views.map((v) => (
                <button key={v.value} type="button" role="tab" aria-selected={view === v.value}
                  className={view === v.value ? 'active' : ''} onClick={() => setView(v.value)}>{v.label}</button>
              ))}
            </div>
            <input type="search" placeholder={t.conversations.searchPlaceholder} value={query}
              onChange={(e) => setQuery(e.target.value)} />
          </div>
          {error && <p className="msg error">{error}</p>}
          {!list ? <p className="muted conv-empty-list">{t.common.loading}</p> : list.length === 0 ? (
            <p className="muted small conv-empty-list">{view || q ? t.conversations.emptyFiltered : t.conversations.emptyAll}</p>
          ) : (
            <ul className="conv-items">
              {list.map((c) => (
                <li key={c.id}>
                  <button type="button" className={`conv-item ${c.id === id ? 'active' : ''} ${c.mode === 'waiting_owner' ? 'waiting' : ''}`}
                    onClick={() => navigate(`/conversations/${c.id}`)}>
                    <span className="conv-item-top">
                      <strong>{customerLabel(c)}</strong>
                      <span className="muted small conv-time">{fmt(c.last_message_at)}</span>
                    </span>
                    <span className="muted small conv-preview">
                      {c.last_sender === 'bot' ? t.conversations.botPrefix : c.last_sender === 'owner' ? t.conversations.ownerPrefix : ''}{c.last_message ?? ''}
                    </span>
                    {c.mode !== 'bot' && (
                      <span className={`badge ${MODE_CLS[c.mode]}`}>{t.conversations.modes[c.mode]}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="conv-detail">
          {id ? <ConversationPanel key={id} id={id} onChanged={loadList} /> : (
            <div className="conv-empty">
              <p>{t.conversations.emptyTitle}</p>
              <p className="muted small">{t.conversations.emptySub}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

function ConversationPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { t, lang, fmtDate, fmtVariant } = useI18n()
  const [conv, setConv] = useState<ConversationDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)

  const customerLabel = (c: { customer_name: string | null; customer_phone: string | null }) =>
    c.customer_name || c.customer_phone || t.conversations.unnamedCustomer

  const fmt = (iso: string) => fmtDate(iso, { dateStyle: 'short', timeStyle: 'short' })

  const load = useCallback(async () => {
    try {
      setConv(await getConversation(id))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [id])

  useEffect(() => {
    load()
    const timer = window.setInterval(load, DETAIL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const count = conv?.messages.length ?? 0
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [count])

  async function act(action: () => Promise<ConversationDetail>) {
    setBusy(true)
    setError(null)
    try {
      setConv(await action())
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function send(e: FormEvent) {
    e.preventDefault()
    const body = text.trim()
    if (!body) return
    await act(() => replyToConversation(id, body))
    setText('')
  }

  if (!conv) return error ? <p className="msg error">{error}</p> : <p className="muted">{t.common.loading}</p>

  const botAnswering = conv.mode === 'bot'
  const open = conv.escalations.filter((e) => e.status === 'open')
  const sep = lang === 'ar' ? '، ' : ', '

  return (
    <div className="conv-panel">
      <div className="row conv-head">
        <Link to="/conversations" className="small back-link">{t.conversations.backToList}</Link>
        <div className="conv-who">
          <h2 className="no-margin">{customerLabel(conv)}</h2>
          <span className="muted small">
            {conv.channel === 'web' ? t.channels.web : conv.channel === 'telegram' ? t.channels.telegram : conv.channel === 'whatsapp' ? t.channels.whatsapp : conv.channel}
            {conv.customer_phone && conv.customer_name ? `${sep}${conv.customer_phone}` : ''}
          </span>
        </div>
        <span className={`badge ${MODE_CLS[conv.mode]}`}>{t.conversations.modes[conv.mode]}</span>
        <span className="spacer" />
        {botAnswering && (
          <button type="button" onClick={() => act(() => pauseConversation(id))} disabled={busy}>{t.conversations.pauseBot}</button>
        )}
        {!botAnswering && conv.mode !== 'closed' && !conv.draft && (
          <button type="button" onClick={() => act(() => resumeConversation(id, false))} disabled={busy}>{t.conversations.resumeBot}</button>
        )}
      </div>

      {open.length > 0 && conv.can_reply && (
        <AnswerBox escalation={open[0]} others={open.length - 1} busy={busy}
          onAnswer={(input) => act(() => answerEscalation(open[0].id, input))} />
      )}

      {conv.draft && (
        <div className="card wide">
          <strong>{t.conversations.draftTitle}</strong>
          {conv.draft.items.length > 0 ? (
            <ul className="draft-items">
              {conv.draft.items.map((i, n) => (
                <li key={n}>{i.quantity} × {i.product_name}{i.variant_name !== 'الافتراضي' ? ` (${fmtVariant(i.variant_name)})` : ''}</li>
              ))}
            </ul>
          ) : <p className="muted small">{t.conversations.draftNoItems}</p>}
          {conv.draft.unresolved > 0 && <p className="muted small">{t.conversations.draftUnresolved(conv.draft.unresolved)}</p>}
          <p className="muted small">
            {t.conversations.draftAddress} {conv.draft.address ?? '—'}{conv.draft.zone_name ? ` (${conv.draft.zone_name})` : ''} · {t.conversations.draftPhone} {conv.draft.phone ?? '—'}
            {conv.draft.waiting_for && ` · ${t.conversations.draftWaitingFor} ${t.conversations.waitingFor[conv.draft.waiting_for] ?? conv.draft.waiting_for}`}
          </p>
          {!botAnswering && conv.mode !== 'closed' && (
            <div className="row-actions">
              <button type="button" onClick={() => act(() => resumeConversation(id, true))} disabled={busy}>
                {t.conversations.resumeKeepOrder}
              </button>
              <button type="button" className="link" onClick={() => act(() => resumeConversation(id, false))} disabled={busy}>
                {t.conversations.resumeReset}
              </button>
            </div>
          )}
        </div>
      )}

      <div className="chat card wide">
        <div className="chat-log" aria-live="polite">
          {conv.messages.map((m) => (
            <div key={m.id} className={`bubble ${m.sender}`}>
              {m.sender !== 'customer' && <span className="who">{m.sender === 'owner' ? t.common.you : t.common.bot}</span>}
              <span className="text">{m.content}</span>
              <span className="time">{fmt(m.created_at)}</span>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
        {error && <p className="msg error">{error}</p>}
        {conv.can_reply ? (
          <form className="chat-input" onSubmit={send}>
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={2000}
              placeholder={botAnswering ? t.conversations.replyPlaceholderBotOn : t.conversations.replyPlaceholderBotOff} />
            <button type="submit" disabled={busy || !text.trim()}>{t.common.send}</button>
          </form>
        ) : (
          <p className="muted small center">
            {conv.mode === 'closed' ? t.conversations.closedNote : t.conversations.channelNeedsLink}
          </p>
        )}
      </div>
    </div>
  )
}

const LEARNABLE = new Set(['not_in_data', 'llm_failure'])

type AnswerInput = {
  answer: string
  save_to_kb: boolean
  then: 'bot' | 'owner'
  kb_question?: string
  kb_answer?: string
}

function AnswerBox({ escalation, others, busy, onAnswer }: {
  escalation: ConversationEscalation
  others: number
  busy: boolean
  onAnswer: (input: AnswerInput) => Promise<void>
}) {
  const { t } = useI18n()
  const [answer, setAnswer] = useState('')
  const [botAfter, setBotAfter] = useState(true)
  const [saving, setSaving] = useState(false)
  const [kbQuestion, setKbQuestion] = useState('')
  const [kbAnswer, setKbAnswer] = useState('')
  const learnable = LEARNABLE.has(escalation.rule ?? '')

  async function send(input: AnswerInput) {
    await onAnswer(input)
    setAnswer('')
    setSaving(false)
  }

  const then = botAfter ? 'bot' : 'owner'
  const sendPrivate = () => send({ answer: answer.trim(), save_to_kb: false, then })
  const startSaving = () => {
    setKbQuestion(escalation.question)
    setKbAnswer(answer.trim())
    setSaving(true)
  }
  const sendAndSave = () =>
    send({ answer: answer.trim(), save_to_kb: true, then, kb_question: kbQuestion.trim(), kb_answer: kbAnswer.trim() })

  return (
    <div className="answer-box">
      <div className="answer-q">
        <span className="badge danger">{t.conversations.rules[escalation.rule ?? ''] ?? t.conversations.escalatedFallback}</span>
        <p>«{escalation.question}»</p>
        {others > 0 && <span className="muted small">{t.conversations.moreWaiting(others)}</span>}
      </div>
      <textarea rows={2} maxLength={2000} value={answer} onChange={(e) => { setAnswer(e.target.value); setSaving(false) }}
        placeholder={t.conversations.answerPlaceholder} aria-label={t.conversations.answerAria} />
      <label className="inline-label small">
        <input type="checkbox" checked={botAfter} onChange={(e) => setBotAfter(e.target.checked)} />
        {t.conversations.resumeAfterAnswer}
      </label>

      {saving ? (
        <div className="learn-step">
          <p className="small">{t.conversations.learnHint}</p>
          <label className="small">
            {t.conversations.kbQuestion}
            <input value={kbQuestion} maxLength={300} onChange={(e) => setKbQuestion(e.target.value)} />
          </label>
          <label className="small">
            {t.conversations.kbAnswer}
            <textarea rows={2} maxLength={2000} value={kbAnswer} onChange={(e) => setKbAnswer(e.target.value)} />
          </label>
          <div className="row-actions">
            <button type="button" disabled={busy || !kbAnswer.trim()} onClick={sendAndSave}>{t.conversations.sendAndSaveConfirm}</button>
            <button type="button" className="link" onClick={() => setSaving(false)}>{t.common.back}</button>
          </div>
        </div>
      ) : (
        <div className="row-actions">
          <button type="button" disabled={busy || !answer.trim()} onClick={sendPrivate}>{t.conversations.sendPrivate}</button>
          {learnable && (
            <button type="button" className="secondary" disabled={busy || !answer.trim()} onClick={startSaving}>
              {t.conversations.sendAndSave}
            </button>
          )}
        </div>
      )}
      <p className="muted small">
        {learnable
          ? t.conversations.learnExplain
          : `${t.conversations.privateOnlyExplain} ${t.conversations.notLearnableWhy[escalation.rule ?? ''] ?? ''}`}
        {escalation.rule === 'unknown_zone' && <> <Link to="/settings#zones">{t.conversations.addZonesLink}</Link></>}
      </p>
    </div>
  )
}
