import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Clock3, Search, UserPlus } from 'lucide-react'
import { MemberAvatar } from '../components/MemberIdentity'
import { AppHeader, AppShell, CoachToolsLink, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { deskRentalRate } from '../lib/deskRental'
import { stagger } from '../lib/motion'
import { isDemoMode } from '../lib/supabase'
import type { CheckIn, CheckInMember, Court, CourtSession, Member, Venue } from '../types'
import { courtTypeLabel, fmtDate, fmtDateTime, fmtTime, peso } from '../types'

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
            <SkeletonLine size="small" className="w-2/5" />
            <SkeletonLine size="caption" className="w-3/5" />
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
          <SkeletonBlock className="h-[100px] rounded-2xl!" />
          <SkeletonBlock className="h-[100px] rounded-2xl!" />
        </div>
        <div className="action-grid">
          <SkeletonBlock className="h-[52px] sm:h-[48px] sm:w-[144px]!" />
          <SkeletonBlock className="h-[52px] sm:h-[48px] sm:w-28!" />
          <SkeletonBlock className="h-[52px] sm:h-[48px] sm:w-48!" />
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
      <div className="card p-2" aria-hidden>
        {Array.from({ length: 6 }, (_, key) => (
          <div key={key} className="list-row px-2">
            <SkeletonBlock className="h-10 w-10 shrink-0 rounded-xl!" />
            <div className="min-w-0 flex-1">
              <SkeletonLine size="small" className="w-3/5" />
              <SkeletonLine size="caption" className="w-2/5" />
            </div>
            <SkeletonBlock className="h-[23px] w-14 rounded-full!" />
          </div>
        ))}
      </div>
    </LoadingShapes>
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

  const playerNames = (session: CourtSession) => {
    const fallbackPlayers = [
      session.member ? { full_name: session.member.full_name } : null,
      session.guest_name ? { full_name: session.guest_name } : null,
    ].filter((player): player is { full_name: string } => Boolean(player))

    const names = (session.players?.length ? session.players : fallbackPlayers).map((p) => p.full_name)
    return names.length ? names.join(', ') : 'Guest'
  }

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
                {waiting === 100 ? '100+' : waiting} online {waiting === 1 ? 'payment' : 'payments'} waiting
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
                <p className="text-heading-2 font-bold">{sessions.filter((s) => s.status === 'playing').length}</p>
              </div>
              <div className="card flex min-h-[92px] flex-col justify-center p-3">
                <p className="text-body font-semibold text-muted">Check-ins</p>
                <p className="text-heading-2 font-bold text-slate-900">{checkins.length}</p>
                <p className="text-status text-slate-500">recent</p>
              </div>
            </div>

            <div className="enter-rise action-grid" style={stagger(1)}>
              <Link to="/staff/checkin" className="btn-primary">Check in</Link>
              <Link to="/staff/courts" className="btn-secondary">Court ops</Link>
              <Link to="/staff/leaderboard" className="btn-compact">Leaderboard &amp; scoring</Link>
              <Link to="/staff/tournaments" className="btn-compact">Tournaments</Link>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <section className="enter-rise card p-4" style={stagger(2)}>
                <h2 className="font-extrabold mb-1">Currently playing</h2>
                {sessions.length === 0 ? (
                  <p className="text-sm text-slate-500 py-3">No active sessions.</p>
                ) : (
                  sessions.map((s) => (
                    <div key={s.id} className="list-row">
                      <div className="flex-1 min-w-0 wrap-anywhere">
                        <p className="font-semibold text-sm">{s.court?.name ?? 'Court'}</p>
                        <p className="text-body text-slate-500">
                          {playerNames(s)} · ends {fmtTime(s.end_at)}
                        </p>
                      </div>
                      <span className="pill pill-ok">Live</span>
                    </div>
                  ))
                )}
              </section>

              <section className="enter-rise card p-4" style={stagger(3)}>
                <h2 className="font-extrabold mb-1">Latest check-ins</h2>
                {checkins.map((c) => (
                  <div key={c.id} className="list-row">
                    <div className="flex-1 wrap-anywhere">
                      <p className="font-semibold text-sm">{c.member?.full_name ?? 'Member'}</p>
                      <p className="text-body text-slate-400">{fmtDateTime(c.checked_in_at)}</p>
                    </div>
                    <span className="text-body font-bold text-slate-400 wrap-anywhere">{c.member?.member_code}</span>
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
        <div className="relative">
                  <Search
                    size={16}
                    className="pointer-events-none absolute left-3.5 top-1/2 z-10 -translate-y-1/2 text-slate-400"
                    aria-hidden
                  />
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
          <section className="enter-rise card p-2">
            {filtered.slice(0, 50).map((m) => (
              <div key={m.id} className="list-row px-2">
                <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center font-bold text-slate-600">
                  {m.full_name
                    .split(' ')
                    .map((p) => p[0])
                    .slice(0, 2)
                    .join('')}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm truncate">{m.full_name}</p>
                  <p className="text-xs text-slate-400">
                    {m.member_code} · <span className="capitalize">{m.membership_type ?? 'Player, no membership'}</span>
                  </p>
                </div>
                <span className={`pill ${m.status === 'active' ? 'pill-ok' : 'pill-warn'}`}>{m.status}</span>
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
      const activeMembers = m.filter((x) => x.status === 'active')
      setMembers(activeMembers)
      setMemberId(activeMembers[0]?.id ?? '')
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
    if (!venueId) return
    setBusy(true)
    try {
      await api.checkIn(memberId, user?.id, note || undefined, venueId)
      const name = members.find((m) => m.id === memberId)?.full_name
      setMsg('Checked in successfully')
      setLast(name ?? 'Member')
      setLastScanned(null)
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
              <label className="label">Scan or paste QR payload / member code</label>
              <input
                className="input font-mono sm:max-w-[420px]"
                value={qr}
                onChange={(e) => setQr(e.target.value)}
                placeholder="RP1|RP-1001|… or RP-1001"
                autoFocus
              />
            </div>
            <p className="text-xs text-slate-500">
              Point a hardware scanner here, or type the member code from their pass.
            </p>
            <button
              className="btn-primary max-sm:w-full"
              disabled={busy || !venueId || !qr.trim()}
              aria-busy={busy}
            >
              {busy ? 'Checking…' : 'Check in via QR'}
            </button>
          </form>
        ) : (
          <form className="form-panel max-w-[480px] card p-4 space-y-3" onSubmit={submit}>
            <div>
              <label className="label">Member</label>
              <select className="input" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.full_name} ({m.member_code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Note (optional)</label>
              <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Guest +1, etc." />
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
            <p className="text-xs font-semibold text-brand-800">Last check-in</p>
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

  const sessionPlayers = (session: CourtSession) => {
    const fallbackPlayers = [
      session.member ? { full_name: session.member.full_name } : null,
      session.guest_name ? { full_name: session.guest_name } : null,
    ].filter(Boolean) as Array<{ full_name: string }>
    return (session.players?.length ? session.players : fallbackPlayers).map((player) => player.full_name)
  }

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
            {loadError ? null : sessions.length === 0 ? (
              <p className="text-sm text-slate-500">No live sessions.</p>
            ) : (
              sessions.map((s) => (
                <div key={s.id} className="list-row flex-wrap items-start">
                  <div className="flex-1 min-w-0 basis-full">
                    <p className="font-bold text-sm">{s.court?.name}</p>
                    <p className="text-body text-slate-500">
                      {sessionPlayers(s).join(', ') || 'Guest'} · until {fmtTime(s.end_at)}
                    </p>
                    <p className="text-body font-semibold text-brand-800 mt-1">{peso(s.amount)}{!isDemoMode ? ' recorded' : ''}</p>
                  </div>
                  <div className="flex w-full flex-wrap gap-2">
                    {addSessionId === s.id ? (
                      <form className="basis-full space-y-2" onSubmit={saveAddedMember}>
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
                          <button type="button" className="btn-secondary" disabled={pending.has(s.id)} onClick={() => {
                            setAddSessionId(null)
                            setAddMemberId('')
                          }}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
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
                </div>
              ))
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
            <p className="text-sm text-slate-500">Tap +1h on a live session to extend and bill.</p>
            {sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                className="list-row w-full text-left"
                disabled={pending.has(s.id)}
                aria-busy={pending.get(s.id) === 'extend'}
                onClick={() => void extend(s.id)}
              >
                <div className="flex-1 wrap-anywhere">
                  <p className="font-semibold text-sm">{s.court?.name}</p>
                  <p className="text-xs text-slate-400">Ends {fmtTime(s.end_at)}</p>
                </div>
                <span className="pill pill-brand">{pending.get(s.id) === 'extend' ? 'Extending…' : '+1 hour'}</span>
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

function StaffDeskTabs({ tab, venueId, courts, setMsg }: DeskTabProps) {
  const { user } = useAuth()
  const [wiName, setWiName] = useState('')
  const [wiPhone, setWiPhone] = useState('')
  const [wiPurpose, setWiPurpose] = useState('Day pass')
  const [wiAmount, setWiAmount] = useState(350)

  async function walkIn(e: FormEvent) {
    e.preventDefault()
    if (!venueId) return
    try {
      await api.createWalkIn({
        full_name: wiName,
        phone: wiPhone,
        purpose: wiPurpose,
        amount: wiAmount,
        venue_id: venueId,
        created_by: user?.id,
      })
      setMsg({ text: 'Walk-in registered' })
      setWiName('')
      setWiPhone('')
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : 'Failed', error: 'walkin' })
    }
  }

  return (
    <>
      {tab === 'walkin' ? (
        <form className="form-panel max-w-[480px] card p-4 space-y-3" onSubmit={walkIn}>
          <div className="flex items-center gap-2 text-brand-800 font-bold">
            <UserPlus size={18} /> Walk-in registration
          </div>
          <div>
            <label className="label">Full name</label>
            <input className="input" required value={wiName} onChange={(e) => setWiName(e.target.value)} />
          </div>
          <div>
            <label className="label">Phone</label>
            <input className="input sm:max-w-[360px]" value={wiPhone} onChange={(e) => setWiPhone(e.target.value)} />
          </div>
          <div>
            <label className="label">Purpose</label>
            <input className="input" value={wiPurpose} onChange={(e) => setWiPurpose(e.target.value)} />
          </div>
          <div>
            <label className="label">Amount (PHP)</label>
            <input
              className="input"
              type="number"
              min={0}
              value={wiAmount}
              onChange={(e) => setWiAmount(Number(e.target.value))}
            />
          </div>
          <button className="btn-primary max-sm:w-full" type="submit" disabled={!venueId}>
            Register walk-in
          </button>
        </form>
      ) : null}

      <section className="card p-4">
        <h2 className="font-extrabold mb-2">Courts</h2>
        <div className="grid grid-cols-2 gap-2">
          {courts.map((c) => (
            <div key={c.id} className="rounded-xl border border-slate-100 p-3">
              <p className="font-bold text-sm">{c.name}</p>
              {courtTypeLabel(c.court_type) ? <p className="text-xs font-semibold text-slate-600 mt-1">{courtTypeLabel(c.court_type)}</p> : null}
              <p className="text-xs text-slate-400 capitalize mt-1">{c.status}</p>
              <p className="text-body font-semibold text-brand-800 mt-1">{peso(c.hourly_rate)}/h</p>
            </div>
          ))}
        </div>
      </section>
    </>
  )
}
