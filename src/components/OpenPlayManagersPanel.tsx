import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ShieldCheck, Trash2, X } from 'lucide-react'
import { MemberAvatar } from './MemberIdentity'
import { api } from '../lib/api'
import { useModalDialog } from '../lib/useModalDialog'
import type { Member, OpenPlayManager, OpenPlaySession } from '../types'

/**
 * Lets a club admin or superadmin assign up to 5 per-session managers
 * (trusted club members or staff) who can run check-in, walk-ins, chat, Rally,
 * and optionally confirm payments for that single night.
 */
export function OpenPlayManagersModal({
  open,
  session,
  onClose,
}: {
  open: boolean
  session: OpenPlaySession | null
  onClose: () => void
}) {
  const [managers, setManagers] = useState<OpenPlayManager[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [selectedUserId, setSelectedUserId] = useState('')
  const [managerEmail, setManagerEmail] = useState('')
  const [canConfirmPayments, setCanConfirmPayments] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const isPlayerHosted = Boolean(session?.is_player_hosted || (session && !session.club_id))

  const load = useCallback(async () => {
    if (!session) return
    setError(null)
    try {
      const [mgrs, mems] = await Promise.all([
        api.listOpenPlayManagers(session.id),
        !session.is_player_hosted && session.club_id && typeof api.listMembers === 'function'
          ? api.listMembers()
          : Promise.resolve([]),
      ])
      setManagers(mgrs)
      setMembers(mems.filter((m) => Boolean(m.user_id) && m.status !== 'suspended'))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load session managers.')
    }
  }, [session])

  useEffect(() => {
    if (open && session) void load()
  }, [open, session, load])

  useModalDialog(open, {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: onClose,
    lockScroll: true,
  })

  const availableMembers = useMemo(() => {
    const existing = new Set(managers.map((m) => m.user_id))
    return members.filter((m) => m.user_id && !existing.has(m.user_id))
  }, [managers, members])

  if (!open || !session) return null

  async function addManager() {
    if (!session || busy) return
    if (isPlayerHosted ? !managerEmail.trim() : !selectedUserId) return
    setBusy(true)
    setError(null)
    try {
      const next = isPlayerHosted
        ? await api.setPlayerHostedOpenPlayManagerByEmail(session.id, managerEmail.trim(), canConfirmPayments)
        : await api.setOpenPlayManager(session.id, selectedUserId, true, canConfirmPayments)
      setManagers(next)
      setSelectedUserId('')
      setManagerEmail('')
      setCanConfirmPayments(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not assign session manager.')
    } finally {
      setBusy(false)
    }
  }

  async function removeManager(userId: string) {
    if (!session || busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await api.setOpenPlayManager(session.id, userId, false, false)
      setManagers(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove session manager.')
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="op-mgr-modal-title"
        tabIndex={-1}
        className="play-dialog rounded-t-3xl sm:rounded-2xl max-w-lg"
      >
        <div className="play-dialog-head">
          <div>
            <h2 id="op-mgr-modal-title" className="text-title font-bold text-ink flex items-center gap-2">
              <ShieldCheck size={20} className="text-brand-700" aria-hidden />
              Session managers ({managers.length}/5)
            </h2>
            <p className="text-body text-muted">{session.title}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close session managers"
            className="control-feedback inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink"
          >
            <X size={20} aria-hidden />
          </button>
        </div>

        <div className="play-dialog-body space-y-4">
          <p className="text-body text-muted">
            {isPlayerHosted
              ? 'Hand this session to up to 5 registered Brinely players by email. They can check players in, seat walk-ins, moderate chat, and run Rally.'
              : 'Hand this night to up to 5 trusted club members or staff. They can check players in, seat walk-ins, moderate chat, and run Rally — without full club admin access.'}
          </p>

          {error ? <p role="alert" className="notice notice-error text-body font-semibold">{error}</p> : null}

          {managers.length < 5 ? (
            <div className="rounded-2xl border border-line bg-slate-50/70 p-3 space-y-3">
              {isPlayerHosted ? (
                <div>
                  <label className="label" htmlFor="op-mgr-email">Registered player email</label>
                  <input
                    id="op-mgr-email"
                    type="email"
                    className="input min-h-12"
                    value={managerEmail}
                    onChange={(e) => setManagerEmail(e.target.value)}
                    placeholder="cohost@example.com"
                  />
                </div>
              ) : (
                <div>
                  <label className="label" htmlFor="op-mgr-select">Assign club member with account</label>
                  <select
                    id="op-mgr-select"
                    className="input"
                    value={selectedUserId}
                    onChange={(e) => setSelectedUserId(e.target.value)}
                  >
                    <option value="">Choose a player…</option>
                    {availableMembers.map((m) => (
                      <option key={m.user_id!} value={m.user_id!}>
                        {m.full_name} ({m.member_code})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <label className="flex min-h-12 cursor-pointer items-center gap-2.5 text-body font-medium text-ink">
                <input
                  type="checkbox"
                  checked={canConfirmPayments}
                  onChange={(e) => setCanConfirmPayments(e.target.checked)}
                  className="h-5 w-5 accent-brand-700"
                />
                Allow confirming payment proofs for this night
              </label>
              <button
                type="button"
                disabled={busy || (isPlayerHosted ? !managerEmail.trim() : !selectedUserId)}
                onClick={() => void addManager()}
                className="btn-primary w-full min-h-12"
              >
                {busy ? 'Saving…' : 'Assign manager'}
              </button>
            </div>
          ) : (
            <p className="notice text-body text-slate-700">Maximum of 5 session managers reached.</p>
          )}

          {managers.length === 0 ? (
            <p className="text-body text-muted">No session managers assigned yet.</p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {managers.map((m) => (
                <li key={m.user_id} className="flex items-center justify-between gap-3 p-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MemberAvatar name={m.full_name} photoUrl={m.photo_url} size="sm" shape="circle" />
                    <div className="min-w-0">
                      <p className="truncate text-body font-semibold text-ink">{m.nickname || m.full_name}</p>
                      <p className="text-body text-muted">
                        {m.can_confirm_payments ? 'Can confirm payments' : 'Check-in, chat & Rally'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Remove ${m.full_name}`}
                    onClick={() => void removeManager(m.user_id)}
                    className="btn-secondary min-h-12 min-w-12 px-3!"
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
