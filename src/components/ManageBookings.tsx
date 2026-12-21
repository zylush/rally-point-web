import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, CalendarPlus } from 'lucide-react'
import { bookingManageApi } from '../lib/bookingManageApi'
import type { ManageCourtOption, ManagedBooking, ManageMemberOption } from '../types'
import { MANAGED_STATE_LABEL, fmtDate, fmtDateTime, fmtTime, hourLabel, managedBookingState, peso, ymdLocal } from '../types'

type Notice = { tone: 'ok' | 'error'; text: string } | null
type Editing = { id: string; kind: 'move' | 'cancel' | 'paid' } | null

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function hoursWord(hours: number) {
  return `${hours}\u00a0${hours === 1 ? 'hour' : 'hours'}`
}

function hoursFor(court: ManageCourtOption | undefined) {
  if (!court) return []
  return Array.from({ length: Math.max(0, court.close_hour - court.open_hour) }, (_, i) => court.open_hour + i)
}

/** The Philippine day and hour of a booking's start, for the change form. */
function startParts(iso: string) {
  const d = new Date(iso)
  return { date: ymdLocal(d), hour: (d.getUTCHours() + 8) % 24 }
}

/**
 * Club admins (their club) and the Brinely superadmin (any club) manage bookings: a booking for a
 * customer who called in (unpaid or marked paid), mark paid, change the court or time, and
 * cancel. Every check is in the database; the superadmin's actions are audited there.
 */
export function ManageBookings({ clubId, mode, reloadKey }: {
  clubId: string
  mode: 'admin' | 'platform'
  /** Change it to load the list again, for example after a payment was confirmed above it. */
  reloadKey?: number
}) {
  const [courts, setCourts] = useState<ManageCourtOption[]>([])
  const [rows, setRows] = useState<ManagedBooking[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [from, setFrom] = useState(() => ymdLocal(new Date()))
  const [notice, setNotice] = useState<Notice>(null)
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Editing>(null)
  // Why the open question or form on a row could not be saved. It stays beside its buttons.
  const [rowError, setRowError] = useState<string | null>(null)
  // "Keep booking" or "Not yet" closes the question, so focus goes back to the button that opened it.
  const returnTo = useRef<string | null>(null)
  const busyRef = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)

  const load = useCallback(async () => {
    try {
      const [options, list] = await Promise.all([bookingManageApi.options(clubId), bookingManageApi.bookings(clubId, null, from, 7)])
      setCourts(options)
      setRows(list)
      setLoadFailed(false)
    } catch (error) {
      setRows([])
      setLoadFailed(true)
      setNotice({ tone: 'error', text: errorText(error, 'Could not load bookings.') })
    }
  }, [clubId, from])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  useEffect(() => {
    if (editing || !returnTo.current) return
    document.getElementById(returnTo.current)?.focus()
    returnTo.current = null
  }, [editing])

  function openRow(next: Editing) {
    setRowError(null)
    setEditing(next)
  }

  function keepRow(openerId: string) {
    returnTo.current = openerId
    setEditing(null)
  }

  async function run(action: () => Promise<unknown>, success: string, onRow = false) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setNotice(null)
    setRowError(null)
    try {
      await action()
      setNotice({ tone: 'ok', text: success })
      setEditing(null)
      setCreating(false)
      // The row's buttons go with the saved change: the result is announced under this heading.
      if (onRow) heading.current?.focus()
      await load()
    } catch (error) {
      const text = errorText(error, 'Could not save that. Try again.')
      if (onRow) setRowError(text)
      else setNotice({ tone: 'error', text })
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const now = Date.now()
  const active = (rows ?? []).filter((b) => b.status === 'pending_payment' || b.status === 'confirmed')
  const manyVenues = new Set(courts.map((c) => c.venue_id)).size > 1
  const overdue = active.filter((b) => managedBookingState(b, now) === 'overdue').length

  return (
    <section className="enter-rise card space-y-3 p-4" aria-labelledby="manage-bookings-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 ref={heading} id="manage-bookings-title" tabIndex={-1} className="text-title font-extrabold outline-none">Manage bookings</h2>
          <p className="text-sm text-slate-600">
            {mode === 'platform'
              ? 'As the Brinely superadmin. Every change is written to the platform audit log.'
              : 'Book for customers who call in, mark bookings paid, change or cancel them.'}
          </p>
        </div>
        <button type="button" className="btn-primary inline-flex items-center gap-2" onClick={() => setCreating((v) => !v)} aria-expanded={creating}>
          <CalendarPlus size={18} aria-hidden /> New phone booking
        </button>
      </div>

      {notice ? (
        <p role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`rounded-xl p-3 text-sm font-semibold ${notice.tone === 'error' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'}`}>
          {notice.text}
        </p>
      ) : null}

      {creating ? (
        <NewBookingForm
          clubId={clubId}
          courts={courts}
          busy={busy}
          onCancel={() => setCreating(false)}
          onSubmit={(input, paid) => run(() => bookingManageApi.create(input), paid ? 'Booked and marked paid.' : 'Booked. It shows as not paid until you mark it paid.')}
        />
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label" htmlFor="manage-from">Week from</label>
          <input id="manage-from" type="date" className="input" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </div>
        {manyVenues ? <p className="flex items-center text-sm text-slate-600 sm:min-h-12">All club venues, 7 days</p> : null}
        {overdue > 0 ? (
          <p className="inline-flex items-center gap-1 text-sm font-bold text-red-700">
            <AlertTriangle size={16} aria-hidden /> {overdue} payment{overdue === 1 ? '' : 's'} overdue for the club
          </p>
        ) : null}
      </div>

      {rows == null ? (
        <p className="text-sm text-slate-500">Loading bookings…</p>
      ) : rows.length === 0 ? (
        loadFailed ? (
          <button type="button" className="btn-secondary" onClick={() => { setNotice(null); setRows(null); void load() }}>Try again</button>
        ) : <p className="text-sm text-slate-500">No bookings this week.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((b) => {
            const state = managedBookingState(b, now)
            const open = b.status === 'pending_payment' || b.status === 'confirmed'
            const cancelling = editing?.id === b.id && editing.kind === 'cancel'
            const canPay = b.status === 'pending_payment' && state !== 'lapsed'
            const marking = canPay && editing?.id === b.id && editing.kind === 'paid'
            const canMove = open && !b.checked_in && state !== 'player_paying' && state !== 'lapsed'
            return (
              <li key={b.id} className={`rounded-2xl border-2 p-3 ${state === 'overdue' ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-white'}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-subtitle font-semibold wrap-anywhere">{b.member_name ?? 'Member'} · {b.court_name}</p>
                    <p className="text-body text-muted">
                      {b.venue_name} · {fmtDateTime(b.start_at)} – {fmtTime(b.end_at)} · {hoursWord(b.hours)}
                    </p>
                    <p className={`text-body wrap-anywhere font-semibold ${state === 'overdue' ? 'text-red-700' : 'text-slate-700'}`}>
                      {MANAGED_STATE_LABEL[state] ?? state}
                      {b.payment_reference ? ` · Ref ${b.payment_reference}` : ''}
                    </p>
                  </div>
                  <p className="text-subtitle font-bold tabular-nums whitespace-nowrap">{peso(b.amount)}</p>
                </div>
                {open && !cancelling && !marking ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {canPay ? (
                      <button type="button" id={`paid-open-${b.id}`} className="btn-compact" disabled={busy}
                        onClick={() => openRow({ id: b.id, kind: 'paid' })}>
                        Mark as paid
                      </button>
                    ) : null}
                    {canMove ? (
                      <button type="button" className="btn-compact" disabled={busy}
                        onClick={() => openRow(editing?.id === b.id && editing.kind === 'move' ? null : { id: b.id, kind: 'move' })}>
                        Change
                      </button>
                    ) : null}
                    {!b.checked_in ? (
                      <button type="button" id={`cancel-open-${b.id}`} className="btn-compact btn-compact-danger" disabled={busy}
                        onClick={() => openRow({ id: b.id, kind: 'cancel' })}>
                        Cancel booking
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {editing?.id === b.id && editing.kind === 'move' ? (
                  <MoveForm booking={b} courts={courts} busy={busy}
                    onSubmit={(courtId, date, hour) => run(() => bookingManageApi.move(b.id, courtId, date, hour), 'Booking changed. The player was told.', true)} error={rowError} />
                ) : null}
                {open && cancelling ? (
                  <CancelForm booking={b} busy={busy}
                    error={rowError} onKeep={() => keepRow(`cancel-open-${b.id}`)}
                    onSubmit={(reason) => run(() => bookingManageApi.cancel(b.id, reason), 'Booking cancelled. The player was told.', true)} />
                ) : null}
                {marking ? (
                  <MarkPaidQuestion booking={b} busy={busy} error={rowError} onNotYet={() => keepRow(`paid-open-${b.id}`)}
                    onYes={() => run(() => bookingManageApi.markPaid(b.id), 'Marked paid. The booking is confirmed.', true)} />
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function NewBookingForm({ clubId, courts, busy, onSubmit, onCancel }: {
  clubId: string
  courts: ManageCourtOption[]
  busy: boolean
  onSubmit: (input: Parameters<typeof bookingManageApi.create>[0], paid: boolean) => void
  onCancel: () => void
}) {
  const bookable = useMemo(() => courts.filter((c) => c.court_status !== 'maintenance'), [courts])
  const [query, setQuery] = useState('')
  const [members, setMembers] = useState<ManageMemberOption[] | null>(null)
  const [memberId, setMemberId] = useState('')
  const [searchError, setSearchError] = useState<string | null>(null)
  const [courtId, setCourtId] = useState('')
  const [date, setDate] = useState(() => ymdLocal(new Date()))
  const [startHour, setStartHour] = useState<number | ''>('')
  const [hours, setHours] = useState(1)
  const [paid, setPaid] = useState(false)
  const [note, setNote] = useState('')
  const court = bookable.find((c) => c.court_id === courtId) ?? bookable[0]
  const startHours = hoursFor(court)
  const member = members?.find((m) => m.member_id === memberId)
  const endHour = startHour === '' ? null : startHour + hours
  const tooLate = court != null && endHour != null && endHour > court.close_hour
  const latestSearch = useRef(0)

  async function search(event: FormEvent) {
    event.preventDefault()
    const id = ++latestSearch.current
    setSearchError(null)
    // A new search is a new customer: the desk picks again, even from a single result.
    setMembers(null)
    setMemberId('')
    try {
      const found = await bookingManageApi.findMembers(clubId, query)
      if (id === latestSearch.current) setMembers(found)
    } catch (error) {
      if (id === latestSearch.current) setSearchError(errorText(error, 'Could not search members.'))
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!court || !member || startHour === '' || tooLate) return
    onSubmit({ club_id: clubId, court_id: court.court_id, member_id: member.member_id, date, start_hour: startHour, hours, mark_paid: paid, note: note.trim() || null }, paid)
  }

  return (
    <div className="form-panel space-y-3 rounded-2xl border-2 border-brand-200 bg-brand-50/40 p-3">
      <form onSubmit={search} className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 max-w-[360px] flex-auto basis-60">
          <label className="label" htmlFor="manage-member-search">Member (name or code)</label>
          <input id="manage-member-search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={60} />
        </div>
        <button type="submit" className="btn-secondary max-sm:w-full">Find</button>
      </form>
      {searchError ? <p role="alert" className="text-sm text-red-700">{searchError}</p> : null}
      {members ? (
        members.length === 0 ? (
          <p className="text-sm text-slate-600">No member found. Add the customer as a member first, then book.</p>
        ) : (
          <div>
            <label className="label" htmlFor="manage-member">Book for</label>
            <select id="manage-member" className="input" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
              <option value="">Choose a member</option>
              {members.map((m) => (
                <option key={m.member_id} value={m.member_id}>{m.full_name} · {m.member_code}{m.status === 'suspended' ? ' (on hold)' : ''}</option>
              ))}
            </select>
          </div>
        )
      ) : null}
      <form onSubmit={submit} className="space-y-3">
        <div className="form-grid">
          <div>
            <label className="label" htmlFor="manage-court">Court</label>
            <select id="manage-court" className="input" value={court?.court_id ?? ''} onChange={(e) => { setCourtId(e.target.value); setStartHour('') }}>
              {bookable.map((c) => <option key={c.court_id} value={c.court_id}>{c.venue_name} · {c.court_name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="manage-date">Date</label>
            <input id="manage-date" type="date" className="input" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="manage-start">Start</label>
            <select id="manage-start" className="input sm:max-w-[190px]" value={startHour} onChange={(e) => setStartHour(e.target.value === '' ? '' : Number(e.target.value))}>
              <option value="">Pick a time</option>
              {startHours.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="manage-hours">Hours</label>
            <select id="manage-hours" className="input sm:max-w-[120px]" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6].map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
          </div>
        </div>
        <label className="flex min-h-[48px] items-center gap-2 text-subtitle font-semibold">
          <input type="checkbox" className="size-5 shrink-0" checked={paid} onChange={(e) => setPaid(e.target.checked)} /> The customer already paid the club
        </label>
        <div>
          <label className="label" htmlFor="manage-note">Note (optional)</label>
          <input id="manage-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="For example: paid cash at the desk" />
        </div>
        {tooLate && court ? (
          <p role="alert" className="text-sm font-semibold text-red-700">{court.venue_name} closes at {hourLabel(court.close_hour)}. Pick fewer hours or an earlier start.</p>
        ) : court && member && startHour !== '' && endHour != null ? (
          <div role="group" aria-label="Check before you book" aria-live="polite" className="rounded-xl border border-slate-300 bg-white p-3 text-body text-slate-700">
            <p className="text-subtitle font-bold text-slate-900">{member.full_name} · {member.member_code}</p>
            <p>{court.venue_name} · {court.court_name}</p>
            <p>{fmtDate(`${date}T00:00:00+08:00`)} · {hourLabel(startHour)} – {hourLabel(endHour)} · {hoursWord(hours)}</p>
            <p className="mt-1">Total <span className="text-subtitle font-bold tabular-nums text-slate-900">{peso(court.hourly_rate * hours)}</span></p>
            {court.member_rate != null && court.member_rate !== court.hourly_rate ? (
              <p>{peso(court.member_rate * hours)} with an active membership. The right rate is applied when you book.</p>
            ) : null}
            <p className="mt-1 font-semibold text-slate-900">{paid ? 'Will be recorded as paid' : 'Will show as not paid yet'}</p>
          </div>
        ) : (
          <p className="text-body text-slate-600">Find and choose the member, then pick a start time.</p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn-primary max-sm:w-full" disabled={busy || !member || startHour === '' || !court || tooLate}>
            {paid ? 'Book and mark paid' : 'Book (not paid yet)'}
          </button>
          <button type="button" className="btn-secondary" onClick={onCancel}>Close</button>
        </div>
      </form>
    </div>
  )
}

function MoveForm({ booking, courts, busy, error, onSubmit }: {
  booking: ManagedBooking
  courts: ManageCourtOption[]
  busy: boolean
  error: string | null
  onSubmit: (courtId: string, date: string, startHour: number) => void
}) {
  const parts = startParts(booking.start_at)
  const bookable = courts.filter((c) => c.court_status !== 'maintenance')
  const [courtId, setCourtId] = useState(booking.court_id)
  const [date, setDate] = useState(parts.date)
  const [hour, setHour] = useState(parts.hour)
  const court = bookable.find((c) => c.court_id === courtId)
  return (
    <form className="form-panel mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); onSubmit(courtId, date, hour) }}>
      <div className="form-grid">
        <div>
          <label className="label" htmlFor={`move-court-${booking.id}`}>Court</label>
          <select id={`move-court-${booking.id}`} className="input" value={courtId} onChange={(e) => setCourtId(e.target.value)}>
            {bookable.map((c) => <option key={c.court_id} value={c.court_id}>{c.venue_name} · {c.court_name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`move-date-${booking.id}`}>Date</label>
          <input id={`move-date-${booking.id}`} type="date" className="input" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor={`move-start-${booking.id}`}>Start</label>
          <select id={`move-start-${booking.id}`} className="input" value={hour} onChange={(e) => setHour(Number(e.target.value))}>
            {hoursFor(court).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
        </div>
      </div>
      <p className="text-body text-slate-600">Same length ({hoursWord(booking.hours)}) and price. The player is told.</p>
      {error ? <p role="alert" className="text-body font-semibold text-red-700">{error}</p> : null}
      <button type="submit" className="btn-primary max-sm:w-full" disabled={busy || !court}>Save change</button>
    </form>
  )
}

/** The player, court and time a question is about, so the desk can see it is the right booking. */
function BookingFacts({ booking }: { booking: ManagedBooking }) {
  return (
    <>
      <p className="mt-1 text-subtitle font-semibold text-slate-900 wrap-anywhere">{booking.member_name ?? 'Member'}</p>
      <p className="text-body text-slate-700">{booking.venue_name} · {booking.court_name}</p>
      <p className="text-body text-slate-700">{fmtDateTime(booking.start_at)} – {fmtTime(booking.end_at)} · {hoursWord(booking.hours)}</p>
    </>
  )
}

/** Marking paid books the hours and records the booking's whole amount as a charge (club_manage_mark_paid). */
function MarkPaidQuestion({ booking, busy, error, onNotYet, onYes }: {
  booking: ManagedBooking
  busy: boolean
  error: string | null
  onNotYet: () => void
  onYes: () => void
}) {
  const title = useRef<HTMLHeadingElement>(null)
  const id = `paid-${booking.id}`

  // Focus the question, not a button, so a held Enter key cannot answer it.
  useEffect(() => {
    title.current?.focus()
  }, [])

  return (
    <div role="group" aria-labelledby={`${id}-title`} className="mt-3 max-w-[580px] space-y-3 rounded-xl border-2 border-brand-200 bg-white p-3">
      <div>
        <h3 ref={title} id={`${id}-title`} tabIndex={-1} className="text-subtitle font-extrabold text-slate-900 outline-none">Mark this booking as paid?</h3>
        <BookingFacts booking={booking} />
      </div>
      <dl className="text-body text-slate-700">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt>Amount to record</dt>
          <dd className="text-heading-3 font-bold tabular-nums text-slate-900">{peso(booking.amount)}</dd>
          {booking.service_fee > 0 ? <dd>includes {peso(booking.service_fee)} service fee</dd> : null}
        </div>
        {booking.payment_reference ? (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <dt>Reference number</dt>
            <dd className="text-subtitle font-semibold tabular-nums text-slate-900 wrap-anywhere">{booking.payment_reference}</dd>
          </div>
        ) : null}
      </dl>
      <p className="text-body text-slate-700">Only say yes once the club has the money. The booking is confirmed and the player is told.</p>
      {error ? <p role="alert" className="text-body font-semibold text-red-700">{error}</p> : null}
      <div className="action-row">
        <button type="button" className="btn-primary max-sm:w-full" disabled={busy} aria-busy={busy} onClick={onYes}>{busy ? 'Saving…' : 'Yes, mark as paid'}</button>
        <button type="button" className="btn-secondary max-sm:w-full" disabled={busy} onClick={onNotYet}>Not yet</button>
      </div>
    </div>
  )
}

function CancelForm({ booking, busy, error, onKeep, onSubmit }: {
  booking: ManagedBooking
  busy: boolean
  error: string | null
  onKeep: () => void
  onSubmit: (reason: string) => void
}) {
  const [reason, setReason] = useState('')
  const reasonField = useRef<HTMLInputElement>(null)
  const ok = reason.trim().length >= 3
  const id = `cancel-${booking.id}`

  useEffect(() => {
    reasonField.current?.focus()
  }, [])

  return (
    <form
      aria-labelledby={`${id}-title`}
      className="mt-3 max-w-[580px] space-y-3 rounded-xl border-2 border-red-200 bg-white p-3"
      onSubmit={(e) => { e.preventDefault(); if (ok && !busy) onSubmit(reason.trim()) }}
    >
      <div>
        <h3 id={`${id}-title`} className="text-subtitle font-extrabold text-slate-900">Cancel this booking?</h3>
        <BookingFacts booking={booking} />
      </div>
      <p id={`${id}-money`} className="text-body text-slate-700">
        The court time opens up again and the player is told. Cancelling does not send a refund: the app cannot return money.
      </p>
      <div>
        <label className="label" htmlFor={`${id}-reason`}>Reason (the player sees it)</label>
        <input ref={reasonField} id={`${id}-reason`} className="input" value={reason} disabled={busy} required minLength={3} maxLength={200}
          aria-describedby={`${id}-money`} onChange={(e) => setReason(e.target.value)} />
      </div>
      {error ? <p role="alert" className="text-body font-semibold text-red-700">{error}</p> : null}
      <div className="action-row">
        <button type="button" className="btn-secondary max-sm:w-full" disabled={busy} onClick={onKeep}>Keep booking</button>
        <button type="submit" className="btn-primary btn-primary-danger max-sm:w-full" disabled={busy || !ok} aria-busy={busy}>Cancel booking</button>
      </div>
    </form>
  )
}
