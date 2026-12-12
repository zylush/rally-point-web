import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Clock3, Search, UserPlus } from 'lucide-react'
import { MemberAvatar } from '../components/MemberIdentity'
import { AppHeader, AppShell, CoachToolsLink, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { deskRentalRate } from '../lib/deskRental'
import { initialsOf } from '../lib/memberPass'
import { stagger } from '../lib/motion'
import { isDemoMode } from '../lib/supabase'
import type { CheckIn, CheckInMember, Court, CourtSession, Member, Venue } from '../types'
import { courtTypeLabel, fmtDate, fmtDateTime, fmtTime, peso, ymdLocal } from '../types'

function useStaffVenues(userId?: string) {
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setVenues([])
    setVenueId('')
    setLoading(true)
    setError(null)
    if (!userId) return () => { active = false }
    void api.listVenues(userId, 'staff').then((next) => {
      if (!active) return
      setVenues(next)
      setVenueId(next[0]?.id ?? '')
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : 'Could not load assigned venues')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [userId])

  return { venues, venueId, setVenueId, loading, error }
}

function VenueControl({ venues, venueId, onChange }: { venues: Venue[]; venueId: string; onChange: (id: string) => void }) {
  if (venues.length < 2) return null
  return (
    <div className="card p-3">
      <label className="label" htmlFor="staff-venue">Venue</label>
      <select id="staff-venue" className="input sm:max-w-[400px]" value={venueId} onChange={(event) => onChange(event.target.value)}>
        {venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
      </select>
    </div>
  )
}

/** A `.list-row`: a name, a detail line and a pill or short code on the right. */
function StaffRowShapes({ count, pill }: { count: number; pill: boolean }) {
  return (
    <>
      {Array.from({ length: count }, (_, key) => (
        <div key={key} className="list-row">
          <div className="min-w-0 flex-1">
            <SkeletonLine size="subtitle" className="w-2/5" />
            <SkeletonLine className="w-3/5" />
          </div>
          {pill ? <SkeletonBlock className="h-[23px] w-12 rounded-full!" /> : <SkeletonLine size="caption" className="w-14" />}
        </div>
      ))}
    </>
  )
}

/** The two counts, desk actions and live lists share their layout with the loaded desk. */
function StaffHomeLoading() {
  return (
    <LoadingShapes label="Loading the live floor…">
      <div className="space-y-4" aria-hidden>
        <div className="grid max-w-[480px] grid-cols-2 gap-3">
          <SkeletonBlock className="h-[92px] rounded-2xl!" />
          <SkeletonBlock className="h-[92px] rounded-2xl!" />
        </div>
        <div className="action-grid">
          <SkeletonBlock className="h-[52px] sm:h-[48px] sm:w-[144px]!" />
          <SkeletonBlock className="h-[52px] sm:h-[48px] sm:w-28!" />
          <SkeletonBlock className="h-[52px] sm:h-[48px] sm:w-32!" />
          <SkeletonBlock className="h-[52px] sm:h-[48px] sm:w-32!" />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="card p-4">
            <SkeletonLine size="subtitle" className="mb-1 w-40" />
            <StaffRowShapes count={2} pill />
          </div>
          <div className="card p-4">
            <SkeletonLine size="subtitle" className="mb-1 w-36" />
            <StaffRowShapes count={3} pill={false} />
          </div>
        </div>
      </div>
    </LoadingShapes>
  )
}

/** Shaped like the member list: initials tile, name and code, status pill. */
function StaffMembersLoading() {
  return (
    <LoadingShapes label="Loading members…">
      <div className="card max-w-[860px] px-4 py-1" aria-hidden>
        {Array.from({ length: 6 }, (_, key) => (
          <div key={key} className="list-row min-h-16">
            <SkeletonBlock className="size-9 shrink-0 rounded-xl!" />
            <div className="min-w-0 flex-1 sm:grid sm:grid-cols-2 sm:gap-4">
              <SkeletonLine size="subtitle" className="w-3/5" />
              <SkeletonLine className="w-2/5" />
            </div>
            <div className="sm:w-24"><SkeletonBlock className="h-6 w-16 rounded-full!" /></div>
          </div>
        ))}
      </div>
    </LoadingShapes>
  )
}

/** The current time, renewed every half minute, so a session past its end says so on an open page. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

/**
 * Sessions on court, and those booked but not started, soonest first. Only `playing` means on
 * court: it stays so past its end until the desk ends it. Booked hours that have gone by without
 * anyone starting are left out.
 */
function splitSessions(sessions: CourtSession[], now: number) {
  return {
    playing: sessions.filter((s) => s.status === 'playing'),
    next: sessions
      .filter((s) => s.status === 'scheduled' && new Date(s.end_at).getTime() > now)
      .sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime()),
  }
}

/** A session's state in the desk's words. Times on another day carry their date. */
function sessionWords(session: CourtSession, now: number) {
  const time = (iso: string) => (ymdLocal(new Date(iso)) === ymdLocal(new Date(now)) ? fmtTime(iso) : fmtDateTime(iso))
  if (session.status !== 'playing') {
    const late = new Date(session.start_at).getTime() <= now
    return { pill: 'Not started', tone: 'pill-muted', when: `${late ? 'was due to start' : 'starts'} ${time(session.start_at)}` }
  }
  if (new Date(session.end_at).getTime() <= now) return { pill: 'Time is up', tone: 'pill-warn', when: `was due to end ${time(session.end_at)}` }
  return { pill: 'Live', tone: 'pill-ok', when: `ends ${time(session.end_at)}` }
}

function sessionNames(session: CourtSession) {
  const fallbackPlayers = [
    session.member ? { full_name: session.member.full_name } : null,
    session.guest_name ? { full_name: session.guest_name } : null,
  ].filter((player): player is { full_name: string } => Boolean(player))
  return (session.players?.length ? session.players : fallbackPlayers).map((player) => player.full_name).join(', ') || 'Guest'
}

function SessionFacts({ session, now }: { session: CourtSession; now: number }) {
  return (
    <span className="block min-w-0 flex-1 wrap-anywhere">
      <span className="block text-subtitle font-semibold">{session.court?.name ?? 'Court'}</span>
      <span className="block text-body text-muted">{sessionNames(session)}{'\u00a0'}· {sessionWords(session, now).when}</span>
    </span>
  )
}

function SessionPill({ session, now }: { session: CourtSession; now: number }) {
  const { pill, tone } = sessionWords(session, now)
  return <span className={`pill ${tone} shrink-0`}>{pill}</span>
}

/** Booked sessions nobody has started: when they start, and nothing to extend or end yet. */
function BookedNext({ sessions, now }: { sessions: CourtSession[]; now: number }) {
  if (sessions.length === 0) return null
  return (
    <>
      <h3 id="booked-next" className="mt-4 text-body font-bold text-slate-700">Booked next</h3>
      <ul aria-labelledby="booked-next">
        {sessions.map((s) => (
          <li key={s.id} className="list-row">
            <SessionFacts session={s} now={now} />
            <SessionPill session={s} now={now} />
          </li>
        ))}
      </ul>
    </>
  )
}

const MEMBER_STATUS_PILL: Record<Member['status'], [label: string, tone: string]> = {
  active: ['Active', 'pill-ok'],
  pending: ['Pending', 'pill-warn'],
  expired: ['Expired', 'pill-warn'],
  suspended: ['Suspended', 'pill-warn'],
}

/** One person in a member list: initials, name, code and plan, status. Wide screens line them up in columns. */
export function MemberRowCells({ member }: { member: Member }) {
  const [label, tone] = MEMBER_STATUS_PILL[member.status]
  return (
    <>
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-body font-bold text-slate-700">
        {initialsOf(member.full_name)}
      </span>
      <span className="min-w-0 flex-1 sm:grid sm:grid-cols-2 sm:items-center sm:gap-4">
        <span className="block text-subtitle font-semibold text-ink wrap-anywhere">{member.full_name}</span>
        <span className="block text-body text-muted">
          <span className="tabular-nums">{member.member_code}</span> · <span className="capitalize">{member.membership_type ?? 'Player, no membership'}</span>
        </span>
      </span>
      <span className="flex shrink-0 justify-end sm:w-24 sm:justify-start"><span className={`pill ${tone}`}>{label}</span></span>
    </>
  )
}

/** Registers a visitor and the fee they paid. Staff and admins use the same form. */
export function WalkInForm({ venueId, setMsg }: Pick<DeskTabProps, 'venueId' | 'setMsg'>) {
  const { user } = useAuth()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [purpose, setPurpose] = useState('Day pass')
  const [amount, setAmount] = useState(350)
  // A walk-in records a charge, so a second tap must not send it again.
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!venueId || saving.current) return
    saving.current = true
    setBusy(true)
    try {
      await api.createWalkIn({ full_name: name, phone, purpose, amount, venue_id: venueId, created_by: user?.id })
      setMsg({ text: 'Walk-in registered' })
      setName('')
      setPhone('')
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : 'Failed', error: 'walkin' })
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return (
    <form className="form-panel max-w-[480px] card p-4 space-y-3" onSubmit={submit}>
      <h2 className="flex items-center gap-2 text-subtitle font-bold text-brand-800">
        <UserPlus size={18} aria-hidden /> Walk-in registration
      </h2>
      <div>
        <label className="label" htmlFor="walkin-name">Full name</label>
        <input id="walkin-name" className="input" required value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="walkin-phone">Mobile number (optional)</label>
        <input id="walkin-phone" className="input sm:max-w-[360px]" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="walkin-purpose">Purpose</label>
        <input id="walkin-purpose" className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="walkin-amount">Amount (PHP)</label>
        <input id="walkin-amount" className="input sm:max-w-[180px]" type="number" min={0} value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
      </div>
      <button className="btn-primary max-sm:w-full" type="submit" disabled={!venueId || busy} aria-busy={busy}>{busy ? 'Saving…' : 'Register walk-in'}</button>
    </form>
  )
}

function loadStaffRoster() {
  return api.memberRoster()
}

export function StaffHome() {
  const { user } = useAuth()
  const { venues, venueId, setVenueId, loading: venueLoading, error: venueError } = useStaffVenues(user?.id)
  const [sessions, setSessions] = useState<CourtSession[]>([])
  const [checkins, setCheckins] = useState<CheckIn[]>([])
  const [waiting, setWaiting] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const now = useNow()
  const { playing, next } = splitSessions(sessions, now)
  const timeUp = playing.filter((s) => new Date(s.end_at).getTime() <= now).length

  useEffect(() => {
    let active = true
    setSessions([])
    setCheckins([])
    setWaiting(null)
    setLoadError(null)
    if (!venueId) return () => { active = false }
    setLoading(true)
    void api.paymentsToConfirm(venueId).then((payments) => {
      if (active) setWaiting(payments.length)
    }).catch(() => {
      if (active) setWaiting(null)
    })
    void Promise.all([
      api.playingSessions(venueId),
      api.recentCheckins(venueId),
    ]).then(([s, c]) => {
      if (!active) return
      setSessions(s)
      setCheckins(c.slice(0, 5))
    }).catch((cause: unknown) => {
      if (active) setLoadError(cause instanceof Error ? cause.message : 'Could not load the live floor')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [venueId])

  return (
    <AppShell role="staff">
      <AppHeader title="Staff desk" subtitle="Live floor" right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-4 space-y-4">
        <VenueControl venues={venues} venueId={venueId} onChange={setVenueId} />
        <div className="action-grid">
          <Link to="/staff/bookings" className="btn-primary col-span-2 flex-col">
            Bookings and payments
            {waiting !== null ? (
              <span role="status" className="text-body">
                {waiting} online {waiting === 1 ? 'payment' : 'payments'} waiting
              </span>
            ) : null}
          </Link>
          <Link to="/staff/members" className="btn-secondary last:col-span-2">Members</Link>
          <CoachToolsLink />
        </div>
        {venueError ? (
          <section className="card p-4 text-sm text-red-600" role="alert">{venueError}</section>
        ) : venueLoading ? (
          // The same placeholder stays up while the venue and then its floor load.
          <StaffHomeLoading />
        ) : !venueId ? (
          <section className="card p-4 text-sm text-slate-500">No assigned venue.</section>
        ) : loadError ? (
          <section className="card p-4 text-sm text-red-600" role="alert">{loadError}</section>
        ) : loading ? (
          <StaffHomeLoading />
        ) : (
          <>
            <div className="enter-rise grid max-w-[480px] grid-cols-2 gap-3">
              <div className="flex min-h-[92px] flex-col justify-center rounded-2xl bg-ink p-3 text-white">
                <p className="text-brand-100 text-body font-semibold">Playing now</p>
                <p className="text-heading-2 font-bold">{playing.length}</p>
                {timeUp > 0 ? <p className="text-body text-brand-100">{timeUp} past the end time</p> : null}
              </div>
              <div className="card flex min-h-[92px] flex-col justify-center p-3">
                <p className="text-body font-semibold text-muted">Recent check-ins</p>
                <p className="text-heading-2 font-bold text-slate-900">{checkins.length}</p>
              </div>
            </div>

            <div className="enter-rise action-grid" style={stagger(1)}>
              <Link to="/staff/checkin" className="btn-primary">Check in</Link>
              <Link to="/staff/courts" className="btn-secondary">Court ops</Link>
              <Link to="/staff/leaderboard" className="btn-compact">Leaderboard</Link>
              <Link to="/staff/tournaments" className="btn-compact">Tournaments</Link>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <section className="enter-rise card p-4" style={stagger(2)}>
                <h2 className="font-extrabold mb-1">Currently playing</h2>
                {playing.length === 0 ? (
                  <p className="py-3 text-body text-muted">No one is playing right now.</p>
                ) : (
                  playing.map((s) => (
                    <div key={s.id} className="list-row">
                      <SessionFacts session={s} now={now} />
                      <SessionPill session={s} now={now} />
                    </div>
                  ))
                )}
                <BookedNext sessions={next} now={now} />
              </section>

              <section className="enter-rise card p-4" style={stagger(3)}>
                <h2 className="font-extrabold mb-1">Latest check-ins</h2>
                {checkins.map((c) => (
                  <div key={c.id} className="list-row">
                    <div className="flex-1 wrap-anywhere">
                      <p className="text-subtitle font-semibold">{c.member?.full_name ?? 'Member'}</p>
                      <p className="text-body text-muted">{fmtDateTime(c.checked_in_at)}</p>
                    </div>
                    <span className="text-body font-semibold tabular-nums text-slate-700 wrap-anywhere">{c.member?.member_code}</span>
                  </div>
                ))}
              </section>
            </div>
          </>
        )}
      </main>
    </AppShell>
  )
}

export function StaffMembers() {
  const [members, setMembers] = useState<Member[]>([])
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void loadStaffRoster().then((roster) => {
      if (active) setMembers(roster)
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : 'Could not load members')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return members
    return members.filter(
      (m) =>
        m.full_name.toLowerCase().includes(s) ||
        m.member_code.toLowerCase().includes(s),
    )
  }, [members, q])

  return (
    <AppShell role="staff">
      <AppHeader title="Members" subtitle={`${members.length} total`} right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-4 space-y-3">
        <div className="relative sm:max-w-[420px]">
          <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 z-10 -translate-y-1/2 text-muted" aria-hidden />
          <input
            className="input input-with-icon"
            type="search"
            placeholder="Search name or code…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search members"
          />
        </div>
        {error ? (
          <section className="card p-4 text-sm text-red-600" role="alert">{error}</section>
        ) : loading ? (
          <StaffMembersLoading />
        ) : (
          <section className="enter-rise card max-w-[860px] px-4 py-1">
            {filtered.length === 0 ? <p className="py-3 text-body text-muted">No members found.</p> : null}
            {filtered.slice(0, 50).map((m) => (
              <div key={m.id} className="list-row min-h-16">
                <MemberRowCells member={m} />
              </div>
            ))}
          </section>
        )}
      </main>
      </AppShell>
  )
}

export function StaffCheckIn() {
  const { user } = useAuth()
  const { venues, venueId, setVenueId, loading: venueLoading, error: venueError } = useStaffVenues(user?.id)
  const [members, setMembers] = useState<Member[]>([])
  const [memberId, setMemberId] = useState('')
  const [note, setNote] = useState('')
  const [qr, setQr] = useState('')
  const [tab, setTab] = useState<'list' | 'qr'>('qr')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [last, setLast] = useState<string | null>(null)
  // Who the last scanned pass belongs to: photo, nickname and member status for the desk to check.
  const [lastScanned, setLastScanned] = useState<CheckInMember | null>(null)
  const [rosterError, setRosterError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void loadStaffRoster().then((m) => {
      if (!active) return
      // Nobody is picked for the operator, so nobody is checked in by mistake.
      setMembers(m.filter((x) => x.status === 'active'))
    }).catch((cause: unknown) => {
      if (!active) return
      setMembers([])
      setMemberId('')
      setRosterError(cause instanceof Error ? cause.message : 'Could not load check-in members')
    })
    return () => { active = false }
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!venueId || !memberId || busy) return
    setBusy(true)
    try {
      await api.checkIn(memberId, user?.id, note || undefined, venueId)
      const name = members.find((m) => m.id === memberId)?.full_name
      setMsg('Checked in successfully')
      setLast(name ?? 'Member')
      setLastScanned(null)
      setMemberId('')
      setNote('')
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed')
    } finally {
      setBusy(false)
      setTimeout(() => setMsg(null), 2500)
    }
  }

  async function submitQr(e: FormEvent) {
    e.preventDefault()
    if (!qr.trim() || !venueId) return
    setBusy(true)
    try {
      const r = await api.checkInByQr(qr.trim(), user?.id, venueId)
      setMsg(`Checked in ${r.member.full_name}`)
      setLast(r.member.full_name)
      setLastScanned(r.member)
      setQr('')
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed')
    } finally {
      setBusy(false)
      setTimeout(() => setMsg(null), 2500)
    }
  }

  return (
    <AppShell role="staff">
      <AppHeader title="Check in" right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-4 space-y-3">
        <VenueControl venues={venues} venueId={venueId} onChange={setVenueId} />
        {venueError ? <section className="card p-4 text-sm text-red-600">{venueError}</section> : null}
        {rosterError ? <section className="card p-4 text-sm text-red-600" role="alert">{rosterError}</section> : null}
        {!venueLoading && !venueError && !venueId ? <section className="card p-4 text-sm text-slate-500">No assigned venue.</section> : null}
        <div className="segmented" role="group" aria-label="Check in by">
          <button
            type="button"
            aria-pressed={tab === 'qr'}
            onClick={() => setTab('qr')}
          >
            QR / code
          </button>
          <button
            type="button"
            aria-pressed={tab === 'list'}
            onClick={() => setTab('list')}
          >
            Member list
          </button>
        </div>

        {tab === 'qr' ? (
          <form className="form-panel max-w-[480px] card p-4 space-y-3" onSubmit={submitQr}>
            <div>
              <label className="label" htmlFor="checkin-code">Scan a QR code or type a member ID</label>
              <input
                id="checkin-code"
                className="input font-mono sm:max-w-[420px]"
                value={qr}
                onChange={(e) => setQr(e.target.value)}
                placeholder="RP-1001"
                autoFocus
              />
            </div>
            <p className="text-body text-muted">
              Point the scanner here, or type the ID number from their pass.
            </p>
            <button
              className="btn-primary max-sm:w-full"
              disabled={busy || !venueId || !qr.trim()}
              aria-busy={busy}
            >
              {busy ? 'Checking…' : 'Check in'}
            </button>
          </form>
        ) : (
          <form className="form-panel max-w-[480px] card p-4 space-y-3" onSubmit={submit}>
            <div>
              <label className="label" htmlFor="checkin-member">Member</label>
              <select id="checkin-member" className="input" required value={memberId} onChange={(e) => setMemberId(e.target.value)}>
                <option value="">Choose a member</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.full_name} ({m.member_code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="checkin-note">Note (optional)</label>
              <input id="checkin-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Guest +1, etc." />
            </div>
            <button
              className="btn-primary max-sm:w-full"
              disabled={busy || !venueId || !memberId}
              aria-busy={busy}
            >
              {busy ? 'Saving…' : 'Confirm check-in'}
            </button>
          </form>
        )}

        {lastScanned ? (
          <section className="card p-4 border-brand-200 bg-brand-50" aria-labelledby="last-checkin-title">
            <p id="last-checkin-title" className="text-sm font-bold text-brand-800">Last check-in</p>
            <div className="mt-2 flex items-center gap-3">
              <MemberAvatar name={lastScanned.full_name} photoUrl={lastScanned.photo_url} size="lg" />
              <div className="min-w-0">
                <p className="break-words text-xl font-extrabold text-brand-950">
                  {lastScanned.nickname?.trim() && lastScanned.nickname.trim().toLowerCase() !== lastScanned.full_name.trim().toLowerCase()
                    ? `${lastScanned.full_name} (${lastScanned.nickname.trim()})`
                    : lastScanned.full_name}
                </p>
                <p className="font-mono text-body font-bold text-slate-800">{lastScanned.member_code}</p>
                {lastScanned.is_active_member ? (
                  <p className="mt-1 inline-flex rounded-full bg-emerald-700 px-3 py-1 text-sm font-extrabold text-white">
                    {lastScanned.expiry_date ? `Member until ${fmtDate(lastScanned.expiry_date)}` : 'Member'}
                  </p>
                ) : (
                  <p className="mt-1 inline-flex rounded-full bg-slate-700 px-3 py-1 text-sm font-extrabold text-white">
                    Player — regular rate
                  </p>
                )}
              </div>
            </div>
          </section>
        ) : last ? (
          <section className="card p-4 border-brand-200 bg-brand-50">
            <p className="text-body font-semibold text-brand-800">Last check-in</p>
            <p className="font-extrabold text-lg text-brand-950">{last}</p>
          </section>
        ) : null}
      </main>
      {msg ? <div className="toast">{msg}</div> : null}
    </AppShell>
  )
}

const deskSuccess = {
  extend: 'Extended +1 hour',
  end: 'Session ended',
  add: 'Member added to court',
  rent: 'Court rental started',
}
type DeskAction = keyof typeof deskSuccess

export function StaffCourts() {
  const { user } = useAuth()
  const { venues, venueId, setVenueId, loading: venueLoading, error: venueError } = useStaffVenues(user?.id)
  return (
    <CourtDesk role="staff" venueId={venueId} OtherTabs={StaffDeskTabs}>
      <VenueControl venues={venues} venueId={venueId} onChange={setVenueId} />
      {venueError ? <section className="card p-4 text-sm text-red-600" role="alert">{venueError}</section> : null}
      {!venueLoading && !venueError && !venueId ? <section className="card p-4 text-sm text-slate-500">No assigned venue.</section> : null}
    </CourtDesk>
  )
}

type DeskTab = 'rent' | 'playing' | 'extend' | 'walkin' | 'checkin'
type DeskMessage = { text: string; error?: 'desk' | 'walkin' }
export type DeskTabProps = {
  tab: DeskTab
  venueId: string
  courts: Court[]
  members: Member[]
  setMsg: (message: DeskMessage) => void
}

export function CourtDesk({ role, venueId, OtherTabs, children }: {
  role: 'staff' | 'admin'
  venueId: string
  OtherTabs: React.ComponentType<DeskTabProps>
  children: React.ReactNode
}) {
  const { user } = useAuth()
  const admin = role === 'admin'
  const [courts, setCourts] = useState<Court[]>([])
  const [sessions, setSessions] = useState<CourtSession[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [courtId, setCourtId] = useState('')
  const [memberId, setMemberId] = useState('')
  const [guest, setGuest] = useState('')
  const [hours, setHours] = useState<number | ''>(1)
  const [addSessionId, setAddSessionId] = useState<string | null>(null)
  const [addMemberId, setAddMemberId] = useState('')
  const [msg, setMsg] = useState<DeskMessage | null>(null)
  const pendingRef = useRef(new Map<string, DeskAction>())
  const [pending, setPending] = useState(new Map<string, DeskAction>())
  const refreshRef = useRef<Promise<boolean | undefined> | null>(null)
  const savedActions = useRef(new Set<DeskAction>())
  const [tab, setTab] = useState<DeskTab>('playing')
  const [loadError, setLoadError] = useState<string | null>(null)
  const currentVenueRef = useRef(venueId)
  currentVenueRef.current = venueId
  const requestRef = useRef(0)

  useEffect(() => {
    if (!msg || msg.error === 'desk') return
    const timer = setTimeout(() => setMsg((current) => current === msg ? null : current), 2500)
    return () => clearTimeout(timer)
  }, [msg])

  const reload = useCallback(async (action?: DeskAction) => {
    if (!venueId || currentVenueRef.current !== venueId) return
    const request = ++requestRef.current
    if (action) savedActions.current.add(action)
    else savedActions.current.clear()
    setLoadError(null)
    try {
      const [c, s, m] = await Promise.all([
        api.listCourts(venueId),
        api.playingSessions(venueId),
        role === 'admin' ? api.listMembers() : loadStaffRoster(),
      ])
      if (request !== requestRef.current || currentVenueRef.current !== venueId) return
      setCourts(c)
      setSessions(s)
      setMembers(m)
      setCourtId((current) => c.find((x) => x.id === current)?.id ?? c.find((x) => x.status === 'available')?.id ?? c[0]?.id ?? '')
      return true
    } catch (cause) {
      if (request !== requestRef.current || currentVenueRef.current !== venueId) return
      setCourts([])
      setSessions([])
      setMembers([])
      setCourtId('')
      if (action) {
        const saved = Array.from(savedActions.current, (item) => item === 'extend' ? 'The hour was added' : deskSuccess[item])
        setLoadError(`${saved.join('. ')}. We could not refresh the list.`)
      } else {
        setLoadError(cause instanceof Error ? cause.message : 'Could not load court operations')
      }
      return false
    } finally {
      if (request === requestRef.current) savedActions.current.clear()
    }
  }, [venueId, role])

  useEffect(() => {
    requestRef.current += 1
    setCourts([])
    setSessions([])
    setMembers([])
    setCourtId('')
    setMemberId('')
    setGuest('')
    setAddSessionId(null)
    setLoadError(null)
    if (venueId) void reload()
    return () => { requestRef.current += 1 }
  }, [venueId, reload])

  async function runDeskAction(key: string, action: DeskAction, save: () => Promise<unknown>) {
    if (pendingRef.current.has(key)) return
    pendingRef.current.set(key, action)
    setPending(new Map(pendingRef.current))
    setMsg(null)
    try {
      await save()
      if (currentVenueRef.current !== venueId) return

      // Only the latest reload updates the list when two courts change at once.
      let refresh = reload(action)
      refreshRef.current = refresh
      let loaded = await refresh
      while (refreshRef.current !== refresh) {
        refresh = refreshRef.current
        loaded = await refresh
      }
      if (currentVenueRef.current !== venueId) return
      if (action === 'rent') {
        setMemberId('')
        setGuest('')
        setTab('playing')
      }
      if (action === 'add') setAddSessionId((current) => current === key ? null : current)
      if (loaded) setMsg((current) => current?.error ? current : { text: deskSuccess[action] })
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : 'Could not complete this action.', error: 'desk' })
    } finally {
      pendingRef.current.delete(key)
      setPending(new Map(pendingRef.current))
    }
  }

  const starting = pending.has('rent')
  const court = courts.find((c) => c.id === courtId)
  const member = members.find((m) => m.id === memberId)
  const validHours = hours !== '' && Number.isInteger(hours) && hours >= 1 && hours <= 4
  const price = court && court.status !== 'maintenance' && (!memberId || member) ? deskRentalRate(court, member) : null
  const canRent = !!venueId && !!price && validHours

  function rent(e: FormEvent) {
    e.preventDefault()
    if (!canRent) return
    void runDeskAction('rent', 'rent', () => api.createRental({
      court_id: courtId,
      venue_id: venueId,
      member_id: memberId || undefined,
      guest_name: memberId ? undefined : guest.trim() || undefined,
      hours,
      created_by: user?.id,
    }))
  }

  function extend(sessionId: string) {
    return runDeskAction(sessionId, 'extend', () => api.extendSession(sessionId, 1, user?.id))
  }

  function saveAddedMember(e: FormEvent) {
    e.preventDefault()
    if (!addSessionId || !addMemberId) return
    void runDeskAction(addSessionId, 'add', () => api.addMemberToSession(addSessionId, addMemberId, user?.id))
  }

  function end(sessionId: string) {
    return runDeskAction(sessionId, 'end', () => api.endSession(sessionId))
  }

  const now = useNow()
  const { playing, next } = splitSessions(sessions, now)

  return (
    <AppShell role={role}>
      <AppHeader title={admin ? 'Floor ops' : 'Court ops'} right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-3 space-y-3">
        {children}
        {loadError ? <section className="card p-4 text-sm text-red-600" role="alert">{loadError}</section> : null}
        <div className="text-tabs text-tabs-fill" role="group" aria-label={admin ? 'Floor ops' : 'Court ops'}>
          {(
            [
              ['playing', 'Playing'],
              ['rent', 'Rent'],
              ['extend', 'Extend'],
              ['walkin', 'Walk-in'],
              ...(admin ? [['checkin', 'Check-in'] as const] : []),
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              aria-pressed={tab === k}
              onClick={() => setTab(k)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'playing' ? (
          <section className="card p-4">
            <h2 className="font-extrabold mb-2 flex items-center gap-2">
              <Clock3 size={18} /> {admin ? 'Currently playing' : 'Live court sessions'}
            </h2>
            {loadError ? null : (
              <>
                {playing.length === 0 ? <p className="text-body text-muted">No one is playing right now.</p> : null}
                {playing.map((s) => (
                  <div key={s.id} className="grid gap-3 border-b border-line py-3 last:border-b-0 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
                    <div className="flex min-w-0 items-start justify-between gap-3 lg:items-center">
                      <div className="min-w-0 flex-1">
                        <SessionFacts session={s} now={now} />
                        <p className="text-body font-semibold tabular-nums text-brand-800">{peso(s.amount)}{!isDemoMode ? ' recorded' : ''}</p>
                      </div>
                      <SessionPill session={s} now={now} />
                    </div>
                    <div className="action-row">
                      {addSessionId === s.id ? null : (
                        <button
                          type="button"
                          className="btn-compact"
                          disabled={pending.has(s.id)}
                          onClick={() => {
                            if (pendingRef.current.has(s.id)) return
                            setAddSessionId(s.id)
                            setAddMemberId('')
                          }}
                        >
                          Add member
                        </button>
                      )}
                      <button type="button" className="btn-compact" disabled={pending.has(s.id)}
                        aria-busy={pending.get(s.id) === 'extend'} onClick={() => void extend(s.id)}>
                        {pending.get(s.id) === 'extend' ? 'Extending…' : '+1h'}
                      </button>
                      <button type="button" className="btn-compact btn-compact-danger" disabled={pending.has(s.id)}
                        aria-busy={pending.get(s.id) === 'end'} onClick={() => void end(s.id)}>
                        {pending.get(s.id) === 'end' ? 'Ending…' : 'End'}
                      </button>
                    </div>
                    {addSessionId === s.id ? (
                      <form className="space-y-3 border-t border-line pt-3 lg:col-span-2" onSubmit={saveAddedMember}>
                        <div>
                          <label className="label" htmlFor={`add-member-${s.id}`}>Member</label>
                          <select
                            id={`add-member-${s.id}`}
                            className="input sm:max-w-[400px]"
                            required
                            value={addMemberId}
                            disabled={pending.has(s.id)}
                            onChange={(e) => setAddMemberId(e.target.value)}
                            aria-label="Member"
                          >
                            <option value="">Select a member</option>
                            {members.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.full_name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="action-row">
                          <button type="submit" className="btn-primary max-sm:w-full" disabled={pending.has(s.id)} aria-busy={pending.get(s.id) === 'add'}>
                            {pending.get(s.id) === 'add' ? 'Saving…' : 'Save member'}
                          </button>
                          <button type="button" className="min-h-12 min-w-12 px-3 text-body font-semibold text-brand-800 underline underline-offset-4" disabled={pending.has(s.id)} onClick={() => {
                            setAddSessionId(null)
                            setAddMemberId('')
                          }}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : null}
                  </div>
                ))}
                <BookedNext sessions={next} now={now} />
              </>
            )}
          </section>
        ) : null}

        {tab === 'rent' ? (
          <form className="form-panel max-w-[480px] card p-4 space-y-3" onSubmit={rent}>
            <div>
              <label className="label" htmlFor="rental-court">Court</label>
              <select id="rental-court" className="input" disabled={starting} value={courtId} onChange={(e) => setCourtId(e.target.value)}>
                {courts.map((c) => (
                  <option key={c.id} value={c.id} disabled={c.status === 'maintenance'}>
                    {c.name}{courtTypeLabel(c.court_type) ? ` · ${courtTypeLabel(c.court_type)}` : ''} · {c.status} · {peso(deskRentalRate(c, member).rate)}/h
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="rental-member">Member (optional)</label>
              <select id="rental-member" className="input" disabled={starting} value={memberId} onChange={(e) => {
                setMemberId(e.target.value)
                setGuest('')
              }}>
                <option value="">Walk-in / guest only</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.full_name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="rental-guest">Guest name</label>
              <input id="rental-guest" className="input" disabled={starting} value={guest} placeholder="If no member" onChange={(e) => {
                setGuest(e.target.value)
                setMemberId('')
              }} />
            </div>
            <div>
              <label className="label" htmlFor="rental-hours">Hours</label>
              <input
                id="rental-hours"
                className="input sm:max-w-[120px]"
                type="number"
                min={1}
                max={4}
                required
                disabled={starting}
                value={hours}
                onChange={(e) => setHours(e.target.value === '' ? '' : Number(e.target.value))}
              />
            </div>
            {!validHours ? <p className="text-sm text-red-600" role="alert">Choose 1 to 4 whole hours.</p> : null}
            {canRent && court && price ? (
              <div className="text-sm break-words" aria-live="polite">
                <p>{member?.full_name || guest.trim() || 'Guest'} · {court.name} · {hours} {hours === 1 ? 'hour' : 'hours'}</p>
                <p>{price.memberRate ? 'Member rate' : 'Regular rate'} {peso(price.rate)} per hour</p>
                <p className="font-bold">Total {peso(price.rate * hours)}</p>
              </div>
            ) : null}
            <button className="btn-primary max-sm:w-full" type="submit" disabled={!canRent || starting} aria-busy={starting}>
              {starting ? 'Starting…' : 'Start rental'}
            </button>
          </form>
        ) : null}

        {tab === 'extend' && !loadError ? (
          <section className="card p-4 space-y-2">
            <p className="text-body text-muted">Tap a court to add one hour and its charge.</p>
            {playing.length === 0 ? <p className="text-body text-muted">No one is playing right now.</p> : null}
            {playing.map((s) => (
              <button
                key={s.id}
                type="button"
                className="list-row min-h-[72px] w-full text-left"
                disabled={pending.has(s.id)}
                aria-busy={pending.get(s.id) === 'extend'}
                onClick={() => void extend(s.id)}
              >
                <SessionFacts session={s} now={now} />
                {/* Drawn as a button; the whole row is the one that is pressed. */}
                <span className="btn-compact shrink-0">{pending.get(s.id) === 'extend' ? 'Extending…' : '+1 hour'}</span>
              </button>
            ))}
          </section>
        ) : null}

        <OtherTabs tab={tab} venueId={venueId} courts={courts} members={members} setMsg={setMsg} />
      </main>
      {msg ? (
        <div className="toast" role={msg.error ? 'alert' : 'status'}>
          <p>{msg.text}</p>
          {msg.error === 'desk' ? <button type="button" className="btn-compact mt-2" onClick={() => setMsg(null)}>Dismiss</button> : null}
        </div>
      ) : null}
    </AppShell>
  )
}

const COURT_STATUS: Record<Court['status'], string> = { available: 'Available', occupied: 'Occupied', maintenance: 'Out of service' }

function StaffDeskTabs({ tab, venueId, courts, setMsg }: DeskTabProps) {
  return (
    <>
      {tab === 'walkin' ? <WalkInForm venueId={venueId} setMsg={setMsg} /> : null}

      <section className="card p-4">
        <h2 className="mb-2 text-title font-extrabold">Courts</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(220px,1fr))]">
          {courts.map((c) => (
            <div key={c.id} className="rounded-xl border border-line p-3 text-body text-muted wrap-anywhere">
              <p className="text-subtitle font-semibold text-ink">{c.name}</p>
              {courtTypeLabel(c.court_type) ? <p>{courtTypeLabel(c.court_type)}</p> : null}
              <p>{COURT_STATUS[c.status]}</p>
              <p className="font-semibold tabular-nums text-brand-800">{peso(c.hourly_rate)}/h</p>
            </div>
          ))}
        </div>
      </section>
    </>
  )
}
