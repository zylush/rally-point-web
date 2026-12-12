import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { AlertTriangle, CalendarPlus } from 'lucide-react'
import { bookingManageApi } from '../lib/bookingManageApi'
import type { ManageCourtOption, ManagedBooking, ManageMemberOption } from '../types'
import { MANAGED_STATE_LABEL, fmtDateTime, fmtTime, managedBookingState, peso, ymdLocal } from '../types'

type Notice = { tone: 'ok' | 'error'; text: string } | null
type Editing = { id: string; kind: 'move' | 'cancel' } | null

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function hourLabel(hour: number) {
  const h = hour % 12 === 0 ? 12 : hour % 12
  return `${h}:00 ${hour < 12 || hour === 24 ? 'AM' : 'PM'}`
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
export function ManageBookings({ clubId, mode }: { clubId: string; mode: 'admin' | 'platform' }) {
  const [courts, setCourts] = useState<ManageCourtOption[]>([])
  const [rows, setRows] = useState<ManagedBooking[] | null>(null)
  const [from, setFrom] = useState(() => ymdLocal(new Date()))
  const [notice, setNotice] = useState<Notice>(null)
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Editing>(null)

  const load = useCallback(async () => {
    try {
      const [options, list] = await Promise.all([bookingManageApi.options(clubId), bookingManageApi.bookings(clubId, null, from, 7)])
      setCourts(options)
      setRows(list)
    } catch (error) {
      setRows([])
      setNotice({ tone: 'error', text: errorText(error, 'Could not load bookings.') })
    }
  }, [clubId, from])

  useEffect(() => {
    void load()
  }, [load])

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true)
    setNotice(null)
    try {
      await action()
      setNotice({ tone: 'ok', text: success })
      setEditing(null)
      setCreating(false)
      await load()
    } catch (error) {
      setNotice({ tone: 'error', text: errorText(error, 'Could not save that. Try again.') })
    } finally {
      setBusy(false)
    }
  }

  const now = Date.now()
  const active = (rows ?? []).filter((b) => b.status === 'pending_payment' || b.status === 'confirmed')
  const overdue = active.filter((b) => managedBookingState(b, now) === 'overdue').length

  return (
    <section className="enter-rise card space-y-3 p-4" aria-labelledby="manage-bookings-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="manage-bookings-title" className="text-lg font-extrabold">Manage bookings</h2>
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
        {overdue > 0 ? (
          <p className="inline-flex items-center gap-1 text-sm font-bold text-red-700">
            <AlertTriangle size={16} aria-hidden /> {overdue} payment{overdue === 1 ? '' : 's'} overdue for the club
          </p>
        ) : null}
      </div>

      {rows == null ? (
        <p className="text-sm text-slate-500">Loading bookings…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-500">No bookings this week.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((b) => {
            const state = managedBookingState(b, now)
            const open = b.status === 'pending_payment' || b.status === 'confirmed'
            const canPay = b.status === 'pending_payment' && state !== 'lapsed'
            const canMove = open && !b.checked_in && state !== 'player_paying' && state !== 'lapsed'
            return (
              <li key={b.id} className={`rounded-2xl border-2 p-3 ${state === 'overdue' ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-white'}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">{b.court_name} · {b.member_name ?? 'Member'}</p>
                    <p className="text-body text-slate-500">
                      {b.venue_name} · {fmtDateTime(b.start_at)} – {fmtTime(b.end_at)} · {b.hours}h
                    </p>
                    <p className={`text-body wrap-anywhere font-semibold ${state === 'overdue' ? 'text-red-700' : 'text-slate-700'}`}>
                      {MANAGED_STATE_LABEL[state] ?? state}
                      {b.payment_reference ? ` · Ref ${b.payment_reference}` : ''}
                    </p>
                  </div>
                  <p className="text-sm font-bold whitespace-nowrap">{peso(b.amount)}</p>
                </div>
                {open ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {canPay ? (
                      <button type="button" className="btn-compact" disabled={busy}
                        onClick={() => void run(() => bookingManageApi.markPaid(b.id), 'Marked paid. The booking is confirmed.')}>
                        Mark as paid
                      </button>
                    ) : null}
                    {canMove ? (
                      <button type="button" className="btn-compact" disabled={busy}
                        onClick={() => setEditing(editing?.id === b.id && editing.kind === 'move' ? null : { id: b.id, kind: 'move' })}>
                        Change
                      </button>
                    ) : null}
                    {!b.checked_in ? (
                      <button type="button" className="btn-compact" disabled={busy}
                        onClick={() => setEditing(editing?.id === b.id && editing.kind === 'cancel' ? null : { id: b.id, kind: 'cancel' })}>
                        Cancel booking
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {editing?.id === b.id && editing.kind === 'move' ? (
                  <MoveForm booking={b} courts={courts} busy={busy}
                    onSubmit={(courtId, date, hour) => run(() => bookingManageApi.move(b.id, courtId, date, hour), 'Booking changed. The player was told.')} />
                ) : null}
                {editing?.id === b.id && editing.kind === 'cancel' ? (
                  <CancelForm busy={busy}
                    onSubmit={(reason) => run(() => bookingManageApi.cancel(b.id, reason), 'Booking cancelled. The player was told.')} />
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
  const [paid, setPaid] = useState(true)
  const [note, setNote] = useState('')
  const court = bookable.find((c) => c.court_id === courtId) ?? bookable[0]
  const startHours = hoursFor(court)

  async function search(event: FormEvent) {
    event.preventDefault()
    setSearchError(null)
    try {
      const found = await bookingManageApi.findMembers(clubId, query)
      setMembers(found)
      setMemberId(found[0]?.member_id ?? '')
    } catch (error) {
      setMembers(null)
      setSearchError(errorText(error, 'Could not search members.'))
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!court || !memberId || startHour === '') return
    onSubmit({ club_id: clubId, court_id: court.court_id, member_id: memberId, date, start_hour: startHour, hours, mark_paid: paid, note: note.trim() || null }, paid)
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
          <input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} /> Mark as paid (the customer already paid)
        </label>
        <div>
          <label className="label" htmlFor="manage-note">Note (optional)</label>
          <input id="manage-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="For example: paid cash at the desk" />
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn-primary max-sm:w-full" disabled={busy || !memberId || startHour === '' || !court}>
            {paid ? 'Book and mark paid' : 'Book (not paid yet)'}
          </button>
          <button type="button" className="btn-secondary" onClick={onCancel}>Close</button>
        </div>
      </form>
    </div>
  )
}

function MoveForm({ booking, courts, busy, onSubmit }: {
  booking: ManagedBooking
  courts: ManageCourtOption[]
  busy: boolean
  onSubmit: (courtId: string, date: string, startHour: number) => void
}) {
  const parts = startParts(booking.start_at)
  const bookable = courts.filter((c) => c.court_status !== 'maintenance')
  const [courtId, setCourtId] = useState(booking.court_id)
  const [date, setDate] = useState(parts.date)
  const [hour, setHour] = useState(parts.hour)
  const court = bookable.find((c) => c.court_id === courtId)
  return (
    <form className="mt-3 grid gap-2 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); onSubmit(courtId, date, hour) }}>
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
      <div className="flex items-end">
        <button type="submit" className="btn-primary max-sm:w-full" disabled={busy || !court}>Save change</button>
      </div>
      <p className="text-xs text-slate-500 sm:col-span-4">Same length ({booking.hours}h) and price. The player is told.</p>
    </form>
  )
}

function CancelForm({ busy, onSubmit }: { busy: boolean; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState('')
  const ok = reason.trim().length >= 3
  return (
    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (ok) onSubmit(reason.trim()) }}>
      <div className="min-w-0 flex-1">
        <label className="label" htmlFor="cancel-reason">Reason (the player sees it)</label>
        <input id="cancel-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
      </div>
      <button type="submit" className="btn-primary max-sm:w-full" disabled={busy || !ok}>Cancel this booking</button>
    </form>
  )
}
