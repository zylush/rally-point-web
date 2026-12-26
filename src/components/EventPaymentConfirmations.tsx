import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react'
import { PaymentProofPreview } from './PaymentProofPreview'
import { QueueHeader } from './QueueHeader'
import { api } from '../lib/api'
import type { PendingEventPayment } from '../types'
import { CONFIRM_PAYMENT_HOURS, fmtDateTime, peso, timeLeftLabel } from '../types'

const REFRESH_MS = 20000
const REASON_MAX = 200
const QUICK_REASONS = ['No payment with this reference', 'Wrong amount', 'Paid to the wrong account']

function deadlineMs(item: PendingEventPayment): number | null {
  if (!item.confirm_by) return null
  const ms = new Date(item.confirm_by).getTime()
  return Number.isFinite(ms) ? ms : null
}

/**
 * Pending Open Play and Tournament payment references waiting for club staff/admin confirmation.
 */
export function EventPaymentConfirmations({
  venueId,
  onDecided,
}: {
  venueId?: string
  onDecided?: () => void
}) {
  const [rows, setRows] = useState<PendingEventPayment[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string | null>(null)
  const [decision, setDecision] = useState<string | null>(null)
  const mounted = useRef(true)
  const latestLoad = useRef(0)
  const headingRef = useRef<HTMLHeadingElement>(null)

  const load = useCallback(async (manual = false) => {
    const id = ++latestLoad.current
    if (manual) setRefreshing(true)
    try {
      const list = typeof api.listPendingEventPayments === 'function'
        ? await api.listPendingEventPayments(venueId || undefined)
        : []
      if (!mounted.current || id !== latestLoad.current) return
      setRows(list)
      setLoadError(null)
    } catch (e) {
      if (!mounted.current || id !== latestLoad.current) return
      setLoadError(e instanceof Error && e.message ? e.message : 'Could not load event payments.')
    } finally {
      if (mounted.current && id === latestLoad.current) setRefreshing(false)
    }
  }, [venueId])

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
  }, [load])

  async function decideConfirm(item: PendingEventPayment) {
    if (busyId) return
    setBusyId(item.registration_id)
    setDecision(null)
    setRowErrors((curr) => {
      const next = { ...curr }
      delete next[item.registration_id]
      return next
    })
    try {
      if (item.kind === 'open_play') {
        await api.decideOpenPlayRegistration(item.registration_id, 'confirm', null)
      } else {
        await api.decideTournamentRegistration(item.registration_id, 'confirm', null)
      }
      if (!mounted.current) return
      setRows((curr) => curr?.filter((r) => r.registration_id !== item.registration_id) ?? curr)
      setDecision(`Payment confirmed: ${item.member_name} for ${item.event_title}.`)
      onDecided?.()
      void load()
    } catch (e) {
      if (!mounted.current) return
      setRowErrors((curr) => ({
        ...curr,
        [item.registration_id]: e instanceof Error && e.message ? e.message : 'Could not confirm payment.',
      }))
    } finally {
      if (mounted.current) setBusyId(null)
    }
  }

  async function submitReject(event: FormEvent, item: PendingEventPayment) {
    event.preventDefault()
    if (busyId) return
    const text = reason.trim()
    if (!text) {
      setReasonError('Pick a reason or type one, so the player knows what went wrong.')
      return
    }
    if (text.length > REASON_MAX) {
      setReasonError(`Keep the reason to ${REASON_MAX} characters or fewer.`)
      return
    }
    setBusyId(item.registration_id)
    setReasonError(null)
    setDecision(null)
    try {
      if (item.kind === 'open_play') {
        await api.decideOpenPlayRegistration(item.registration_id, 'reject', text)
      } else {
        await api.decideTournamentRegistration(item.registration_id, 'reject', text)
      }
      if (!mounted.current) return
      setRows((curr) => curr?.filter((r) => r.registration_id !== item.registration_id) ?? curr)
      setRejectingId(null)
      setReason('')
      setDecision(`Payment declined for ${item.member_name} (${item.event_title}). The place has been released.`)
      onDecided?.()
      void load()
    } catch (e) {
      if (!mounted.current) return
      setRowErrors((curr) => ({
        ...curr,
        [item.registration_id]: e instanceof Error && e.message ? e.message : 'Could not decline payment.',
      }))
    } finally {
      if (mounted.current) setBusyId(null)
    }
  }

  const list = rows ?? []
  const overdueCount = list.filter((item) => {
    const dl = deadlineMs(item)
    return dl != null && now >= dl
  }).length
  const compact = !list.length

  return (
    <section className={`enter-rise card px-4 ${compact ? 'py-2' : 'py-4'}`} aria-labelledby="event-payments-to-confirm-title">
      <QueueHeader
        id="event-payments-to-confirm-title"
        headingRef={headingRef}
        title="Open play & tournament payments"
        count={rows ? list.length : null}
        failed={loadError != null}
        note={overdueCount > 0 ? ` · ${overdueCount} overdue` : ''}
        loadingLabel="Loading event payments…"
        compact={compact}
        refreshing={refreshing}
        onRefresh={() => void load(true)}
      />

      {list.length > 0 ? (
        <p className="mt-2 max-w-[70ch] text-sm text-slate-600">
          Match the amount and reference number in the club&apos;s payment app. You have up to {CONFIRM_PAYMENT_HOURS} hours to check.
        </p>
      ) : null}

      <div role="status" aria-live="polite">
        {decision ? (
          <p className="my-2 rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm font-semibold text-brand-900">{decision}</p>
        ) : null}
      </div>

      {loadError ? (
        <p role="alert" className="my-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-800">{loadError}</p>
      ) : null}

      {list.length > 0 ? (
        <ul className="mt-3 space-y-3">
          {list.map((item) => {
            const dl = deadlineMs(item)
            const overdue = dl != null && now >= dl
            const isBusy = busyId === item.registration_id
            const rejecting = rejectingId === item.registration_id
            const eventFee = Math.max(0, item.fee_amount - item.platform_fee_php)
            const rowError = rowErrors[item.registration_id]
            return (
              <li
                key={item.registration_id}
                className={`space-y-3 rounded-2xl border-2 p-3 ${overdue ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-white'}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-subtitle font-extrabold text-slate-900">{item.member_name}</p>
                    <p className="text-body text-slate-700">{item.event_title}</p>
                    {item.starts_at ? (
                      <p className="text-body text-slate-600">{fmtDateTime(item.starts_at)}</p>
                    ) : null}
                  </div>
                  <span className="pill bg-slate-100 text-ink">
                    {item.kind === 'open_play' ? 'Open play' : 'Tournament'}
                  </span>
                </div>

                <div className="max-w-[580px] rounded-xl border border-slate-300 bg-white p-3">
                  <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-body font-semibold text-slate-700">Amount to match</dt>
                      <dd className="text-heading-2 font-bold tabular-nums text-slate-900">{peso(item.fee_amount)}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-body font-semibold text-slate-700">Reference number</dt>
                      <dd className="break-all text-heading-2 font-bold tabular-nums text-slate-900">{item.payment_reference ?? 'None given'}</dd>
                    </div>
                  </dl>
                  {item.platform_fee_php > 0 ? (
                    <dl className="mt-2 max-w-[280px] border-t border-slate-200 pt-2 text-body text-slate-700">
                      <div className="flex justify-between gap-3">
                        <dt>Event fee</dt>
                        <dd className="tabular-nums">{peso(eventFee)}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt>Platform fee</dt>
                        <dd className="tabular-nums">{peso(item.platform_fee_php)}</dd>
                      </div>
                    </dl>
                  ) : null}
                  {item.payment_submitted_at ? (
                    <p className="mt-2 text-body text-slate-700">Sent {fmtDateTime(item.payment_submitted_at)}</p>
                  ) : null}
                  {item.payment_proof_path ? (
                    <div className="mt-3">
                      <PaymentProofPreview
                        path={item.payment_proof_path}
                        label={`Receipt from ${item.member_name}`}
                      />
                    </div>
                  ) : null}
                </div>

                {dl != null ? (
                  overdue ? (
                    <p className="flex items-center gap-2 text-body font-extrabold text-red-700">
                      <AlertTriangle size={18} aria-hidden /> Overdue — the player is waiting
                    </p>
                  ) : (
                    <p className="flex items-center gap-2 text-body font-bold text-amber-900">
                      <Clock size={18} aria-hidden /> {timeLeftLabel(dl - now)} left to confirm
                    </p>
                  )
                ) : null}

                {rowError ? <p role="alert" className="text-sm font-semibold text-red-700">{rowError}</p> : null}

                {rejecting ? (
                  <form className="max-w-[580px] space-y-3 rounded-xl border-2 border-red-200 bg-white p-3" onSubmit={(e) => void submitReject(e, item)}>
                    <p className="text-subtitle font-extrabold text-slate-900">Why was it not received?</p>
                    <div className="segmented segmented-stack">
                      {QUICK_REASONS.map((quick) => (
                        <button
                          key={quick}
                          type="button"
                          aria-pressed={reason.trim() === quick}
                          disabled={isBusy}
                          onClick={() => {
                            setReason(quick)
                            setReasonError(null)
                          }}
                        >
                          {quick}
                        </button>
                      ))}
                    </div>
                    <div>
                      <label className="label" htmlFor={`ev-pay-reason-${item.registration_id}`}>Reason the player will see</label>
                      <textarea
                        id={`ev-pay-reason-${item.registration_id}`}
                        rows={2}
                        maxLength={REASON_MAX}
                        className="input"
                        value={reason}
                        disabled={isBusy}
                        onChange={(e) => {
                          setReason(e.target.value)
                          if (reasonError) setReasonError(null)
                        }}
                      />
                      {reasonError ? <p role="alert" className="mt-1 text-sm font-semibold text-red-700">{reasonError}</p> : null}
                    </div>
                    <div className="action-row">
                      <button type="submit" disabled={isBusy} className="btn-primary btn-primary-danger max-sm:w-full">
                        {isBusy ? <><Loader2 className="animate-spin" size={18} aria-hidden /> Saving…</> : 'Mark as not received'}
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
                      onClick={() => void decideConfirm(item)}
                    >
                      {isBusy ? <Loader2 className="animate-spin" size={18} aria-hidden /> : <CheckCircle2 size={18} aria-hidden />}
                      Payment received
                    </button>
                    <button
                      type="button"
                      className="btn-secondary max-sm:w-full"
                      disabled={busyId != null}
                      onClick={() => {
                        setRejectingId(item.registration_id)
                        setReason('')
                        setReasonError(null)
                      }}
                    >
                      <XCircle size={18} aria-hidden />
                      Not received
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
