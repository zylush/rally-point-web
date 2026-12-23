import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Megaphone, Pin, Send, Trash2 } from 'lucide-react'
import { MemberAvatar } from './MemberIdentity'
import { api } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import type { OpenPlayChatSnapshot } from '../types'
import { fmtDateTime } from '../types'

/**
 * Participant-only group chat for an Open Play session.
 * Shows pinned host announcements at top, messages, composer, and moderation tools.
 */
export function OpenPlayChatPanel({ openPlayId }: { openPlayId: string }) {
  const { user } = useAuth()
  const [chat, setChat] = useState<OpenPlayChatSnapshot | null>(null)
  const [body, setBody] = useState('')
  const [announce, setAnnounce] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const snap = await api.listOpenPlayMessages(openPlayId, 100)
      setChat(snap)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load group chat.')
    }
  }, [openPlayId])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 15000)
    return () => window.clearInterval(timer)
  }, [load])

  async function handleSend(e: FormEvent) {
    e.preventDefault()
    const clean = body.trim()
    if (!clean || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.sendOpenPlayMessage(openPlayId, clean, announce)
      setBody('')
      setAnnounce(false)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send message.')
    } finally {
      setBusy(false)
    }
  }

  async function moderate(msgId: string, action: 'delete' | 'pin' | 'unpin') {
    setBusy(true)
    setError(null)
    try {
      await api.moderateOpenPlayMessage(msgId, action)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update message.')
    } finally {
      setBusy(false)
    }
  }

  const pinned = (chat?.messages ?? []).filter((m) => m.is_pinned && !m.is_deleted)
  const regular = (chat?.messages ?? []).filter((m) => !m.is_pinned || m.is_deleted)

  return (
    <section className="card p-4 space-y-3" aria-labelledby={`op-chat-heading-${openPlayId}`}>
      <h3 id={`op-chat-heading-${openPlayId}`} className="text-subtitle font-bold text-ink">
        Group chat
      </h3>

      {error ? <p role="alert" className="text-body font-semibold text-red-700">{error}</p> : null}

      {pinned.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
          <p className="flex items-center gap-1.5 text-body font-bold text-amber-950">
            <Pin size={15} aria-hidden /> Pinned announcement
          </p>
          {pinned.map((m) => (
            <div key={m.id} className="flex items-start justify-between gap-2 text-body text-amber-950">
              <p className="min-w-0 flex-1">
                <strong>{m.sender_name}:</strong> {m.body}
              </p>
              {chat?.can_moderate ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void moderate(m.id, 'unpin')}
                  className="text-body font-semibold underline shrink-0 min-h-12 px-2"
                >
                  Unpin
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {chat && regular.length === 0 && pinned.length === 0 ? (
        <p className="text-body text-muted">No messages yet. Say hello to the group!</p>
      ) : (
        <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {regular.map((m) => (
            <li key={m.id} className="flex items-start gap-2.5 rounded-xl border border-line bg-slate-50/70 p-2.5">
              <MemberAvatar name={m.sender_name} photoUrl={m.sender_photo_url} size="sm" shape="circle" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-body font-semibold text-ink">{m.sender_name}</span>
                  {m.is_host ? <span className="pill pill-brand">Host</span> : null}
                  {m.is_announcement ? <span className="pill pill-warn">Announcement</span> : null}
                  <span className="text-caption text-muted">{fmtDateTime(m.created_at)}</span>
                </div>
                {m.is_deleted ? (
                  <p className="text-body italic text-muted">Message removed</p>
                ) : (
                  <p className="text-body text-ink break-words">{m.body}</p>
                )}
              </div>
              {!m.is_deleted && (chat?.can_moderate || m.is_mine || (m.sender_user_id !== null && m.sender_user_id === user?.id)) ? (
                <div className="flex items-center gap-1 shrink-0">
                  {chat?.can_moderate ? (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={m.is_pinned ? 'Unpin message' : 'Pin message'}
                      onClick={() => void moderate(m.id, m.is_pinned ? 'unpin' : 'pin')}
                      className="control-feedback inline-flex min-h-12 min-w-12 items-center justify-center rounded-lg border border-line bg-white text-ink"
                    >
                      <Pin size={15} aria-hidden />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy}
                    aria-label="Delete message"
                    onClick={() => void moderate(m.id, 'delete')}
                    className="control-feedback inline-flex min-h-12 min-w-12 items-center justify-center rounded-lg border border-line bg-white text-ink"
                  >
                    <Trash2 size={15} aria-hidden />
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={(e) => void handleSend(e)} className="space-y-2">
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor={`op-chat-input-${openPlayId}`}>Message</label>
          <input
            id={`op-chat-input-${openPlayId}`}
            className="input sm:flex-1"
            maxLength={500}
            placeholder="Write a message to players…"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <button type="submit" disabled={busy || !body.trim()} className="btn-primary min-h-12 shrink-0">
            <Send size={16} aria-hidden /> Send
          </button>
        </div>
        {chat?.can_moderate ? (
          <label className="flex min-h-12 cursor-pointer items-center gap-2 text-body font-medium text-ink">
            <input
              type="checkbox"
              checked={announce}
              onChange={(e) => setAnnounce(e.target.checked)}
              className="h-5 w-5 accent-brand-700"
            />
            <Megaphone size={15} aria-hidden />
            Pin as host announcement
          </label>
        ) : null}
      </form>
    </section>
  )
}
