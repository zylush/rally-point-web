import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { CheckCircle2, Trash2, UserPlus, X } from 'lucide-react'
import { api } from '../lib/api'
import { useModalDialog } from '../lib/useModalDialog'
import type { DoorPaymentMethod, Member, OpenPlaySession } from '../types'
import { peso } from '../types'

/**
 * Accessible door check-in & walk-in modal for staff, admins, and session managers.
 * Supports toggling check-in on confirmed players, adding member or guest walk-ins
 * (including seating past capacity), recording door payment, and removing no-shows.
 */
export function OpenPlayDoorModal({
  open,
  session,
  clubSlug,
  onClose,
  onUpdated,
}: {
  open: boolean
  session: OpenPlaySession | null
  clubSlug?: string
  onClose: () => void
  onUpdated: () => Promise<void> | void
}) {
  const [members, setMembers] = useState<Member[]>([])
  const [mode, setMode] = useState<'guest' | 'member'>('guest')
  const [memberId, setMemberId] = useState('')
  const [guestName, setGuestName] = useState('')
  const [paymentMethod, setPaymentMethod] = useState<DoorPaymentMethod>('cash')
  const [amount, setAmount] = useState(0)
  const [allowOver, setAllowOver] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  const isPlayerHosted = Boolean(session?.is_player_hosted || (session && !session.club_id))

  useEffect(() => {
    if (!open || !session) return
    setAmount(Number(session.fee ?? 0))
    setGuestName('')
    setMemberId('')
    setMode('guest')
    setAllowOver(false)
    setError(null)
    setNotice(null)
    if (!session.is_player_hosted && session.club_id && typeof api.listMembers === 'function') {
      api.listMembers().then(setMembers).catch(() => setMembers([]))
    } else {
      setMembers([])
    }
  }, [open, session])

  useModalDialog(open, {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: onClose,
    lockScroll: true,
  })

  const confirmedRegs = useMemo(
    () => (session?.registrations ?? []).filter((r) => r.status === 'confirmed'),
    [session],
  )

  if (!open || !session) return null

  const occupied = session.occupied_seats ?? session.seats_taken ?? confirmedRegs.length
  const isFull = occupied >= session.capacity

  async function handleAddWalkIn(e: FormEvent) {
    e.preventDefault()
    if (!session || submitting) return
    setError(null)
    setNotice(null)
    if (mode === 'guest' && !guestName.trim()) {
      setError('Enter the walk-in guest name.')
      return
    }
    if (mode === 'member' && !memberId) {
      setError('Pick a club member.')
      return
    }
    setSubmitting(true)
    try {
      await api.addOpenPlayWalkIn(
        {
          open_play_id: session.id,
          member_id: mode === 'member' ? memberId : null,
          guest_name: mode === 'guest' ? guestName.trim() : null,
          payment_method: paymentMethod,
          amount: paymentMethod === 'comped' ? 0 : amount,
          allow_over_capacity: allowOver,
        },
        clubSlug,
      )
      setGuestName('')
      setMemberId('')
      setNotice('Walk-in added and checked in.')
      await onUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add walk-in.')
    } finally {
      setSubmitting(false)
    }
  }

  async function toggleCheckIn(regId: string, nextChecked: boolean) {
    setBusyId(regId)
    setError(null)
    try {
      await api.toggleOpenPlayCheckIn(regId, nextChecked, clubSlug)
      await onUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update check-in.')
    } finally {
      setBusyId(null)
    }
  }

  async function removePlayer(regId: string) {
    setBusyId(regId)
    setError(null)
    try {
      await api.removeOpenPlayPlayer(regId, 'Removed at door', clubSlug)
      setNotice('Player removed. Any freed spot is offered to the waitlist.')
      await onUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove player.')
    } finally {
      setBusyId(null)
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
        aria-labelledby="door-modal-title"
        tabIndex={-1}
        className="play-dialog rounded-t-3xl sm:rounded-2xl max-w-2xl"
      >
        <div className="play-dialog-head">
          <div>
            <h2 id="door-modal-title" className="text-title font-bold text-ink">
              Door &amp; walk-ins · {session.title}
            </h2>
            <p className="text-body text-muted tabular-nums">
              {occupied} of {session.capacity} filled · {confirmedRegs.filter((r) => Boolean(r.checked_in_at)).length} checked in
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close door panel"
            className="control-feedback inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink"
          >
            <X size={20} aria-hidden />
          </button>
        </div>

        <div className="play-dialog-body space-y-5">
          {notice ? <p role="status" className="notice notice-ok text-body font-semibold">{notice}</p> : null}
          {error ? <p role="alert" className="notice notice-error text-body font-semibold">{error}</p> : null}

          <form onSubmit={(e) => void handleAddWalkIn(e)} className="rounded-2xl border border-line bg-slate-50/70 p-3 space-y-3">
            <h3 className="text-subtitle font-bold text-ink flex items-center gap-2">
              <UserPlus size={18} aria-hidden /> Add walk-in at the door
            </h3>

            {!isPlayerHosted ? (
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="Walk-in type">
                <button
                  type="button"
                  aria-pressed={mode === 'guest'}
                  onClick={() => setMode('guest')}
                  className={`control-feedback min-h-12 rounded-xl border px-3 text-body font-semibold ${mode === 'guest' ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700' : 'border-field bg-white text-ink'}`}
                >
                  Walk-in guest
                </button>
                <button
                  type="button"
                  aria-pressed={mode === 'member'}
                  onClick={() => setMode('member')}
                  className={`control-feedback min-h-12 rounded-xl border px-3 text-body font-semibold ${mode === 'member' ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700' : 'border-field bg-white text-ink'}`}
                >
                  Club member
                </button>
              </div>
            ) : null}

            {mode === 'guest' ? (
              <div>
                <label className="label" htmlFor="walkin-guest-name">Guest name</label>
                <input
                  id="walkin-guest-name"
                  className="input"
                  placeholder="e.g. Marco Reyes"
                  maxLength={80}
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                />
              </div>
            ) : (
              <div>
                <label className="label" htmlFor="walkin-member-id">Club member</label>
                <select
                  id="walkin-member-id"
                  className="input"
                  value={memberId}
                  onChange={(e) => setMemberId(e.target.value)}
                >
                  <option value="">Choose a member…</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.full_name} ({m.member_code})
                    </option>
                  ))}
                </select>
                {members.length === 0 ? (
                  <p className="mt-1.5 text-body text-muted">
                    Member search is available to club staff and admins. Use Walk-in guest to seat players by name.
                  </p>
                ) : null}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="walkin-pay-method">Payment method</label>
                <select
                  id="walkin-pay-method"
                  className="input"
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as DoorPaymentMethod)}
                >
                  <option value="cash">Cash</option>
                  <option value="gcash">GCash</option>
                  <option value="maya">Maya</option>
                  <option value="comped">Comped (Free)</option>
                </select>
              </div>
              {paymentMethod !== 'comped' ? (
                <div>
                  <label className="label" htmlFor="walkin-amount">Amount (PHP)</label>
                  <input
                    id="walkin-amount"
                    type="number"
                    min={0}
                    max={100000}
                    className="input"
                    value={amount}
                    onChange={(e) => setAmount(Number(e.target.value))}
                  />
                </div>
              ) : null}
            </div>

            {isFull ? (
              <label className="flex min-h-12 cursor-pointer items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3 text-body font-semibold text-amber-950">
                <input
                  type="checkbox"
                  checked={allowOver}
                  onChange={(e) => setAllowOver(e.target.checked)}
                  className="h-5 w-5 accent-amber-700"
                />
                Seat past capacity ({occupied}/{session.capacity} already filled)
              </label>
            ) : null}

            <button
              type="submit"
              disabled={submitting}
              className="btn-primary w-full min-h-12"
            >
              {submitting ? 'Adding…' : 'Add & check in walk-in'}
            </button>
          </form>

          <div className="space-y-2">
            <h3 className="text-subtitle font-bold text-ink">Confirmed roster ({confirmedRegs.length})</h3>
            {confirmedRegs.length === 0 ? (
              <p className="text-body text-muted">No confirmed players yet.</p>
            ) : (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {confirmedRegs.map((r) => {
                  const checkedIn = Boolean(r.checked_in_at)
                  const isBusy = busyId === r.id
                  return (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-body font-semibold text-ink">
                          {r.member_name ?? r.guest_name ?? 'Player'}
                          {r.member_code ? <span className="font-normal text-muted"> ({r.member_code})</span> : null}
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {r.is_walk_in ? (
                            <span className="pill bg-slate-100 text-ink">
                              Walk-in{r.door_payment_method ? ` · ${r.door_payment_method}` : ''}{r.fee_amount > 0 ? ` · ${peso(r.fee_amount)}` : ''}
                            </span>
                          ) : null}
                          {r.is_over_capacity ? (
                            <span className="pill pill-warn">Over capacity</span>
                          ) : null}
                          {checkedIn ? (
                            <span className="pill pill-ok">Checked in</span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void toggleCheckIn(r.id, !checkedIn)}
                          className={checkedIn ? 'btn-secondary min-h-12' : 'btn-primary min-h-12'}
                        >
                          <CheckCircle2 size={16} aria-hidden />
                          {checkedIn ? 'Undo' : 'Check in'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-label={`Remove ${r.member_name ?? r.guest_name ?? 'player'}`}
                          onClick={() => void removePlayer(r.id)}
                          className="btn-secondary min-h-12 min-w-12 px-3!"
                        >
                          <Trash2 size={16} aria-hidden />
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
