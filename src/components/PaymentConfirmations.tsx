import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react'
import { QueueHeader } from './QueueHeader'
import { api } from '../lib/api'
import { byPaymentDeadline, paymentDeadline } from '../lib/paymentDeadline'
import type { Booking } from '../types'
import { bookingFeeBreakdown, formatBookingAddonLabel, CONFIRM_PAYMENT_HOURS, fmtDate, fmtDateTime, fmtTime, peso, timeLeftLabel } from '../types'

/** How often the list asks for new payments while it is open. */
const REFRESH_MS = 20000

/** The longest reason the player is sent when a payment was not received. */
const REASON_MAX = 200

const QUICK_REASONS = ['No payment with this reference', 'Wrong amount', 'Paid to the wrong account']

const SAVE_FAILED = 'Could not save that. Check your connection and try again.'

function timeLeftWords(ms: number) {
  const left = timeLeftLabel(ms)
  return `${left.charAt(0).toUpperCase()}${left.slice(1)} left to confirm`
}

function describe(booking: Booking) {
  return `${booking.member?.full_name ?? 'Player'}, ${booking.court?.name ?? 'Court'} at ${fmtTime(booking.start_at)}`
}

/** A message as a sentence that ends with a full stop. */
function sentence(text: string) {
  return /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`
}

/**
 * Online payments players say they sent, for staff and admins to check against the club's
 * own payment account. "Payment received" books the hours; "Not received" releases them and
 * tells the player why. A request past its time stays held and shows as overdue. With nothing
 * waiting the section is one row, and it opens by itself when a payment arrives.
 */
export function PaymentConfirmations({ venueId, onDecided }: { venueId?: string; onDecided?: (booking: Booking) => void }) {
  const [rows, setRows] = useState<Booking[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string | null>(null)
  const [decision, setDecision] = useState<string | null>(null)
  // A request that could not be saved and has since left the list (say, another staff member decided it).
  const [goneNotice, setGoneNotice] = useState<string | null>(null)
  const latestLoad = useRef(0)
  const mounted = useRef(true)
  const heading = useRef<HTMLHeadingElement>(null)
  const reasonField = useRef<HTMLTextAreaElement>(null)
  const firstQuickReason = useRef<HTMLButtonElement>(null)

  /** Loads the list; gives it back when it was shown, or null when it failed or a newer load won. */
  async function load(manual = false): Promise<Booking[] | null> {
    const id = ++latestLoad.current
    if (manual) setRefreshing(true)
    try {
      const list = await api.paymentsToConfirm(venueId || undefined)
      if (!mounted.current || id !== latestLoad.current) return null
      setRows(list)
      setLoadError(null)
      return list
    } catch (e) {
      if (!mounted.current || id !== latestLoad.current) return null
      setLoadError(
        e instanceof Error && e.message
          ? `Could not load payments to confirm. ${e.message}`
          : 'Could not load payments to confirm. Check your connection and tap Refresh.',
      )
      return null
    } finally {
      if (mounted.current && id === latestLoad.current) setRefreshing(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    void load()
    const poll = window.setInterval(() => void load(), REFRESH_MS)
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => {
      mounted.current = false
      window.clearInterval(poll)
      window.clearInterval(tick)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueId])

  // Opening "Not received" moves focus to its first quick reason.
  useEffect(() => {
    if (rejectingId) firstQuickReason.current?.focus()
  }, [rejectingId])

  function clearRowError(bookingId: string) {
    setRowErrors((current) => {
      if (!(bookingId in current)) return current
      const next = { ...current }
      delete next[bookingId]
      return next
    })
  }

  /**
   * A request is leaving the list. If focus was on it (or already lost), it goes to the list
   * heading, so keyboard and screen reader users are not dropped at the top of the page.
   * Call this while the row is still on screen.
   */
  function keepFocusAsRowLeaves(bookingId: string) {
    const row = document.getElementById(`payment-${bookingId}-title`)?.closest('li')
    const active = document.activeElement
    if (!active || active === document.body || !active.isConnected || row?.contains(active)) heading.current?.focus()
  }

  async function decide(booking: Booking, save: () => Promise<Booking>, done: string) {
    setBusyId(booking.id)
    setDecision(null)
    setGoneNotice(null)
    clearRowError(booking.id)
    try {
      const saved = await save()
      if (!mounted.current) return
      keepFocusAsRowLeaves(booking.id)
      setRows((current) => current?.filter((row) => row.id !== booking.id) ?? current)
      setRejectingId((current) => (current === booking.id ? null : current))
      setDecision(done)
      onDecided?.(saved)
      void load()
    } catch (e) {
      if (!mounted.current) return
      const message = e instanceof Error && e.message ? e.message : SAVE_FAILED
      setRowErrors((current) => ({ ...current, [booking.id]: message }))
      // Another staff member may have decided it already: fetch the list now, not at the next
      // check. If the request has gone, say so above the list, since its row (and error) goes too.
      void load().then((fresh) => {
        if (!fresh || fresh.some((row) => row.id === booking.id)) return
        keepFocusAsRowLeaves(booking.id)
        clearRowError(booking.id)
        setRejectingId((current) => (current === booking.id ? null : current))
        setGoneNotice(`${describe(booking)}: ${sentence(message)} It is no longer waiting, so it has left the list.`)
      })
    } finally {
      if (mounted.current) setBusyId(null)
    }
  }

  function confirmReceived(booking: Booking) {
    void decide(
      booking,
      () => api.confirmBookingPayment(booking.id),
      `Payment received: ${describe(booking)}. The hours now show as Booked and the player has been told.`,
    )
  }

  function openReject(booking: Booking) {
    setRejectingId(booking.id)
    setReason('')
    setReasonError(null)
    clearRowError(booking.id)
  }

  function submitReject(event: FormEvent, booking: Booking) {
    event.preventDefault()
    if (busyId) return
    const text = reason.trim()
    const problem = !text
      ? 'Pick a reason or type one, so the player knows what went wrong.'
      : text.length > REASON_MAX
        ? `Keep the reason to ${REASON_MAX} letters or fewer.`
        : null
    setReasonError(problem)
    if (problem) {
      reasonField.current?.focus()
      return
    }
    void decide(
      booking,
      () => api.rejectBookingPayment(booking.id, text),
      `Marked as not received: ${describe(booking)}. The hours are free again and the player has been told why.`,
    )
  }

  const list = rows ? [...rows].sort(byPaymentDeadline) : null
  const overdueCount = list?.filter((b) => {
    const deadline = paymentDeadline(b)
    return deadline != null && now >= deadline
  }).length ?? 0
  const compact = !list?.length

  return (
    <section className={`enter-rise card px-4 ${compact ? 'py-2' : 'py-4'}`} aria-labelledby="payments-to-confirm-title">
      <QueueHeader
        id="payments-to-confirm-title"
        title="Payments to confirm"
        headingRef={heading}
        count={list ? list.length : null}
        failed={loadError != null}
        note={overdueCount > 0 ? ` · ${overdueCount} overdue` : ''}
        loadingLabel="Loading payments to confirm…"
        compact={compact}
        refreshing={refreshing}
        onRefresh={() => void load(true)}
      />
      {list?.length ? (
        <p className="mt-2 max-w-[70ch] text-sm text-slate-600">
          Find each payment in the club&apos;s payment app and check that both figures match before you choose.
          You have up to {CONFIRM_PAYMENT_HOURS} hours, never past the booking&apos;s start. An unanswered payment stays here as overdue.
        </p>
      ) : null}

      <div role="status" aria-live="polite">
        {decision ? (
          <p className="my-2 rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm font-semibold text-brand-900">{decision}</p>
        ) : null}
      </div>

      {goneNotice ? (
        <p role="alert" className="my-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-semibold text-amber-950">{goneNotice}</p>
      ) : null}

      {loadError ? (
        <p role="alert" className="my-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-800">{loadError}</p>
      ) : null}

      {list?.length ? (
        <ul className="mt-3 space-y-3">
          {list.map((b) => {
            const deadline = paymentDeadline(b)
            const overdue = deadline != null && now >= deadline
            const titleId = `payment-${b.id}-title`
            const reasonId = `payment-${b.id}-reason`
            const isBusy = busyId === b.id
            const rejecting = rejectingId === b.id
            const rowError = rowErrors[b.id]
            const fees = bookingFeeBreakdown(b)
            return (
              <li
                key={b.id}
                aria-labelledby={titleId}
                className={`space-y-3 rounded-2xl border-2 p-3 ${overdue ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-white'}`}
              >
                <div>
                  <h3 id={titleId} className="text-subtitle font-extrabold text-slate-900">{b.member?.full_name ?? 'Player'}</h3>
                  <p className="text-body text-slate-700">{b.court?.name ?? 'Court'} · {fmtDate(b.start_at)}</p>
                  <p className="text-body text-slate-700">
                    {fmtTime(b.start_at)} – {fmtTime(b.end_at)} · {b.hours} {b.hours === 1 ? 'hour' : 'hours'}
                  </p>
                </div>

                {/* The two things to find in the club's payment app. The player sends the court fee plus the service fee. */}
                <div className="max-w-[580px] rounded-xl border border-slate-300 bg-white p-3">
                  <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-body font-semibold text-slate-700">Amount to match</dt>
                      <dd className="text-heading-2 font-bold tabular-nums text-slate-900">{peso(fees.total)}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-body font-semibold text-slate-700">Reference number</dt>
                      <dd className="break-all text-heading-2 font-bold tabular-nums text-slate-900">{b.payment_reference ?? 'None given'}</dd>
                    </div>
                  </dl>
                  {fees.serviceFee > 0 || fees.addons.length > 0 ? (
                    <dl className="mt-3 max-w-[340px] space-y-1 border-t border-slate-200 pt-2 text-body text-slate-700">
                      <div className="flex justify-between gap-3">
                        <dt>Court fee</dt>
                        <dd className="tabular-nums">{peso(fees.courtFee)}</dd>
                      </div>
                      {fees.addons.map((item, idx) => (
                        <div key={item.id ?? `${item.addon_id ?? item.name}-${idx}`} className="flex justify-between gap-3">
                          <dt>{formatBookingAddonLabel(item)}</dt>
                          <dd className="tabular-nums">{peso(item.line_total)}</dd>
                        </div>
                      ))}
                      {fees.serviceFee > 0 ? (
                        <div className="flex justify-between gap-3">
                          <dt>Platform fee</dt>
                          <dd className="tabular-nums">{peso(fees.serviceFee)}</dd>
                        </div>
                      ) : null}
                    </dl>
                  ) : null}
                  {b.payment_submitted_at ? (
                    <p className="mt-2 text-body text-slate-700">Player sent this {fmtDateTime(b.payment_submitted_at)}</p>
                  ) : null}
                </div>

                {deadline != null ? (
                  overdue ? (
                    <p className="flex items-center gap-2 text-body font-extrabold text-red-700">
                      <AlertTriangle size={18} aria-hidden /> Overdue — the player is waiting
                    </p>
                  ) : (
                    <p className="flex items-center gap-2 text-body font-bold text-amber-900">
                      <Clock size={18} aria-hidden /> {timeLeftWords(deadline - now)}
                    </p>
                  )
                ) : null}

                {rowError ? <p role="alert" className="text-sm font-semibold text-red-700">{rowError}</p> : null}

                {rejecting ? (
                  <form
                    className="max-w-[580px] space-y-3 rounded-xl border-2 border-red-200 bg-white p-3"
                    noValidate
                    onSubmit={(event) => submitReject(event, b)}
                    aria-label={`Not received: ${b.member?.full_name ?? 'Player'}`}
                  >
                    <fieldset className="space-y-2">
                      <legend className="text-subtitle font-extrabold text-slate-900">Why was it not received?</legend>
                      <div className="segmented segmented-stack">
                        {QUICK_REASONS.map((quick, index) => {
                          const picked = reason.trim() === quick
                          return (
                            <button
                              key={quick}
                              ref={index === 0 ? firstQuickReason : undefined}
                              type="button"
                              aria-pressed={picked}
                              disabled={isBusy}
                              onClick={() => {
                                setReason(quick)
                                setReasonError(null)
                              }}
                            >
                              {quick}
                            </button>
                          )
                        })}
                      </div>
                    </fieldset>
                    <div>
                      <label className="label" htmlFor={reasonId}>Reason the player will see</label>
                      <textarea
                        ref={reasonField}
                        id={reasonId}
                        rows={3}
                        maxLength={REASON_MAX}
                        className="input"
                        value={reason}
                        disabled={isBusy}
                        onChange={(event) => {
                          setReason(event.target.value)
                          if (reasonError) setReasonError(null)
                        }}
                        aria-invalid={reasonError ? true : undefined}
                        aria-describedby={reasonError ? `${reasonId}-count ${reasonId}-error` : `${reasonId}-count`}
                      />
                      <p id={`${reasonId}-count`} className="mt-1 text-sm text-slate-600">
                        {reason.trim().length} of {REASON_MAX} letters
                      </p>
                      {reasonError ? (
                        <p id={`${reasonId}-error`} className="mt-1 text-sm font-semibold text-red-700">{reasonError}</p>
                      ) : null}
                    </div>
                    <div className="action-row">
                      <button
                        type="submit"
                        disabled={isBusy}
                        aria-busy={isBusy}
                        className="btn-primary btn-primary-danger max-sm:w-full"
                      >
                        {isBusy ? (
                          <>
                            <Loader2 className="animate-spin" size={18} aria-hidden /> Saving…
                          </>
                        ) : (
                          'Mark as not received'
                        )}
                      </button>
                      <button type="button" className="btn-secondary" disabled={isBusy} onClick={() => setRejectingId(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="action-row">
                    <button
                      type="button"
                      className="btn-primary max-sm:w-full"
                      disabled={busyId != null}
                      aria-busy={isBusy}
                      onClick={() => confirmReceived(b)}
                    >
                      {isBusy ? (
                        <>
                          <Loader2 className="animate-spin" size={18} aria-hidden /> Saving…
                        </>
                      ) : (
                        <>
                          <CheckCircle2 size={18} aria-hidden /> Payment received
                        </>
                      )}
                    </button>
                    <button type="button" className="btn-secondary max-sm:w-full" disabled={busyId != null} onClick={() => openReject(b)}>
                      <XCircle size={18} aria-hidden /> Not received
                    </button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
