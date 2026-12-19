import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Plus, Shuffle, Trophy } from 'lucide-react'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonCard, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { stagger } from '../lib/motion'
import { isDemoMode } from '../lib/supabase'
import type { Court, Member, OpenPlaySession, Role, SkillLevel, Venue } from '../types'
import { fmtDateTimeRange, friendlyStatus, hourLabel, localRangeISO, peso, ymdLocal } from '../types'

const LEVELS: Record<SkillLevel, string> = {
  all: 'All levels',
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
}

/** Sessions start on the hour, 6:00 AM to 9:00 PM, and run 1 to 4 hours. */
const START_HOURS = Array.from({ length: 16 }, (_, i) => i + 6)
const DURATIONS = [1, 2, 3, 4]

/** Session rows as they will look: name, time, court and level, then the fee (and the join button). */
function OpenPlayLoading({ label, rows, withAction = false }: { label: string; rows: number; withAction?: boolean }) {
  return (
    <LoadingShapes label={label}>
      <div className="space-y-3" aria-hidden>
        {Array.from({ length: rows }, (_, key) => (
          <SkeletonCard key={key} className="play-session">
            <div className="min-w-0">
              <SkeletonLine size="title" className="w-3/5" />
              <SkeletonLine size="subtitle" className="w-4/5" />
              <SkeletonLine className="w-2/3" />
            </div>
            <div className="play-session-side">
              <SkeletonLine className="w-20" />
              {withAction ? <SkeletonBlock className="h-[52px] w-36 rounded-[10px]! sm:h-12" /> : null}
            </div>
          </SkeletonCard>
        ))}
      </div>
    </LoadingShapes>
  )
}

/** What a session is: name, date and time, then court, level and how many have joined. */
function SessionDetails({ op }: { op: OpenPlaySession }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="min-w-0 text-title font-semibold text-ink">{op.title}</h2>
        {op.status !== 'open' ? (
          <span className={`pill ${op.status === 'cancelled' ? 'pill-warn' : 'pill-muted'}`}>{friendlyStatus(op.status)}</span>
        ) : null}
      </div>
      <p className="text-subtitle text-ink">{fmtDateTimeRange(op.start_at, op.end_at)}</p>
      <p className="text-body text-muted">
        {op.court?.name ?? 'Open floor'} · {LEVELS[op.skill_level] ?? op.skill_level} · {op.seats_taken ?? 0} of {op.capacity} joined
      </p>
    </div>
  )
}

/** The choice of venue, above the sessions it changes. */
function VenuePicker({ id, venues, value, onChange }: { id: string; venues: Venue[]; value: string; onChange: (id: string) => void }) {
  return (
    <div>
      <label className="label" htmlFor={id}>Venue</label>
      <select id={id} className="input sm:max-w-[400px]" value={value} onChange={(event) => onChange(event.target.value)}>
        {venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
      </select>
    </div>
  )
}

/** Where else to go from here, kept under the sessions. */
function RelatedPages({ role }: { role: 'member' | 'staff' | 'admin' }) {
  return (
    <nav aria-label="Related pages" className="action-grid pt-2">
      <Link to={`/${role}/leaderboard`} className="btn-compact">
        <Trophy size={18} className="shrink-0" aria-hidden />
        Leaderboard
      </Link>
      <Link to={`/${role}/tournaments`} className="btn-compact">
        <Shuffle size={18} className="shrink-0" aria-hidden />
        Tournaments
      </Link>
    </nav>
  )
}

export function MemberOpenPlay() {
  const { user } = useAuth()
  const userId = user?.id
  const [list, setList] = useState<OpenPlaySession[]>([])
  const [member, setMember] = useState<Member | null>(null)
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState('')
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  // Only the newest reload may change the list, so a slow one for an old venue can't overwrite it.
  const latestRequest = useRef(0)

  // A quiet reload (after joining or leaving) keeps the list on screen, so the cards
  // don't swap back to the placeholder or play their entrance again. Reload never throws:
  // a failure keeps the last list, so it can't replace a join or leave message.
  const reload = useCallback(async (quiet = false) => {
    if (!userId) return
    const request = ++latestRequest.current
    const isLatest = () => request === latestRequest.current
    if (!quiet) setLoading(true)
    try {
      const accessibleVenues = typeof api.listVenues === 'function' ? await api.listVenues(userId, 'member') : []
      if (!isLatest()) return
      setVenues(accessibleVenues)
      const nextVenueId = venueId && accessibleVenues.some((venue) => venue.id === venueId) ? venueId : accessibleVenues[0]?.id ?? ''
      if (nextVenueId !== venueId) setVenueId(nextVenueId)
      const [ops, m] = await Promise.all([
        api.listOpenPlays(false, nextVenueId || undefined),
        api.memberForUser(userId),
      ])
      if (!isLatest()) return
      setList(ops)
      setMember(m)
      setLoadFailed(false)
    } catch {
      if (isLatest()) setLoadFailed(true)
    } finally {
      if (isLatest()) setLoading(false)
    }
  }, [userId, venueId])

  useEffect(() => {
    void reload()
  }, [reload])

  async function join(id: string) {
    if (!user || !member) {
      setMsg('No membership linked')
      return
    }
    setBusyId(id)
    try {
      const r = await api.joinOpenPlay(id, member.id, user.id)
      setMsg(r.signup.status === 'joined' ? 'Joined open play!' : 'Added to waitlist')
      await reload(true)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Failed')
    } finally {
      setBusyId(null)
      setTimeout(() => setMsg(null), 2500)
    }
  }

  async function leave(id: string) {
    if (!member) return
    setBusyId(id)
    try {
      await api.leaveOpenPlay(id, member.id)
      setMsg('Left session')
      await reload(true)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Failed')
    } finally {
      setBusyId(null)
      setTimeout(() => setMsg(null), 2000)
    }
  }

  return (
    <AppShell role="member">
      <AppHeader title="Open play" subtitle="Join a drop-in game — no private court needed" right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-4 space-y-3">
        {venues.length > 1 ? (
          <VenuePicker id="member-open-play-venue" venues={venues} value={venueId} onChange={setVenueId} />
        ) : null}
        {loading ? (
          <OpenPlayLoading label="Loading open play games…" rows={2} withAction />
        ) : list.length === 0 ? (
          <section className="enter-rise card p-4 text-body text-muted">
            {loadFailed ? "Couldn't load open play games. Please try again later." : 'No open play sessions right now.'}
          </section>
        ) : (
          list.map((op, index) => {
            const mine = op.signups?.find((s) => s.member_id === member?.id && s.status !== 'cancelled')
            const seats = op.seats_taken ?? 0
            return (
              <section key={op.id} className="enter-rise card p-4 play-session" style={stagger(index)}>
                <div className="min-w-0">
                  <SessionDetails op={op} />
                  {op.notes ? <p className="text-body text-muted">{op.notes}</p> : null}
                </div>
                <div className="play-session-side">
                  <p className="text-subtitle font-semibold text-ink">
                    {isDemoMode ? (op.fee > 0 ? peso(op.fee) : 'Free') : op.fee > 0 ? `${peso(op.fee)} · recorded charge` : 'No charge recorded'}
                  </p>
                  {mine ? (
                    <div className="flex items-center gap-2">
                      <span className={`pill ${mine.status === 'joined' ? 'pill-ok' : 'pill-warn'}`}>{friendlyStatus(mine.status)}</span>
                      <button
                        type="button"
                        className="btn-compact"
                        disabled={busyId === op.id}
                        aria-busy={busyId === op.id}
                        onClick={() => void leave(op.id)}
                      >
                        Leave
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!member || busyId === op.id || op.status === 'cancelled'}
                      aria-busy={busyId === op.id}
                      onClick={() => void join(op.id)}
                    >
                      {busyId === op.id ? 'Please wait…' : seats >= op.capacity ? 'Join waitlist' : 'Join this game'}
                    </button>
                  )}
                </div>
              </section>
            )
          })
        )}
        <RelatedPages role="member" />
      </main>
      {msg ? <div className="toast">{msg}</div> : null}
    </AppShell>
  )
}

export function OpenPlayManage({
  role,
  platformClubId,
  embedded = false,
}: {
  role: 'staff' | 'admin'
  platformClubId?: string
  embedded?: boolean
}) {
  const { user } = useAuth()
  const [list, setList] = useState<OpenPlaySession[]>([])
  const [courts, setCourts] = useState<Court[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState('')
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [title, setTitle] = useState('Evening Open Play')
  const [courtId, setCourtId] = useState('')
  const [date, setDate] = useState(ymdLocal(new Date()))
  const [startH, setStartH] = useState(18)
  const [hours, setHours] = useState(2)
  const [capacity, setCapacity] = useState(8)
  const [fee, setFee] = useState(250)
  const [skill, setSkill] = useState<SkillLevel>('all')
  const [msg, setMsg] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  // Only the newest reload may change the list, so a slow one for an old venue can't overwrite it.
  const latestRequest = useRef(0)

  // A quiet reload (after publishing) keeps the list on screen instead of the placeholder.
  // Reload never throws: a failure keeps the last list and the success message.
  const reload = useCallback(async (quiet = false) => {
    const request = ++latestRequest.current
    const isLatest = () => request === latestRequest.current
    if (!quiet) setLoading(true)
    try {
      let accessibleVenues: Venue[] = []
      let ops: OpenPlaySession[] = []
      let c: Court[] = []
      let resolvedVenueId = venueId
      if (platformClubId) {
        const opts = await api.platformOpenPlayOptions(platformClubId)
        if (!isLatest()) return
        accessibleVenues = opts.venues
        resolvedVenueId = venueId && accessibleVenues.some((venue) => venue.id === venueId)
          ? venueId
          : accessibleVenues[0]?.id ?? ''
        if (resolvedVenueId !== venueId) setVenueId(resolvedVenueId)
        ops = await api.platformListOpenPlays(platformClubId, true, resolvedVenueId || undefined)
        c = resolvedVenueId ? opts.courts.filter((court) => court.venue_id === resolvedVenueId) : opts.courts
      } else {
        accessibleVenues = typeof api.listVenues === 'function' ? await api.listVenues(user?.id, role) : []
        if (!isLatest()) return
        resolvedVenueId = venueId && accessibleVenues.some((venue) => venue.id === venueId) ? venueId : accessibleVenues[0]?.id ?? ''
        if (resolvedVenueId !== venueId) setVenueId(resolvedVenueId)
        ;[ops, c] = await Promise.all([
          resolvedVenueId ? api.listOpenPlays(true, resolvedVenueId) : api.listOpenPlays(true),
          resolvedVenueId ? api.listCourts(resolvedVenueId) : api.listCourts(),
        ])
      }
      if (!isLatest()) return
      setVenues(accessibleVenues)
      setList(ops)
      setCourts(c)
      // Keep the pick while it is a court of this venue; another venue's court would be refused.
      setCourtId((current) => (c.some((court) => court.id === current) ? current : c[0]?.id ?? ''))
      setLoadFailed(false)
    } catch {
      if (isLatest()) setLoadFailed(true)
    } finally {
      if (isLatest()) setLoading(false)
    }
  }, [platformClubId, role, user?.id, venueId])

  useEffect(() => {
    void reload()
  }, [reload])

  async function create(e: FormEvent) {
    e.preventDefault()
    try {
      // The chosen hour is Philippine time, whatever timezone this device is set to.
      const { start_at, end_at } = localRangeISO(date, startH, hours)
      const payload = {
        title,
        court_id: courtId || undefined,
        ...(venueId ? { venue_id: venueId } : {}),
        start_at,
        end_at,
        capacity,
        fee,
        skill_level: skill,
        created_by: user?.id,
      }
      if (platformClubId) {
        await api.platformCreateOpenPlay(platformClubId, payload)
      } else {
        await api.createOpenPlay(payload)
      }
      setMsg('Open play created')
      setShowForm(false)
      await reload(true)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed')
    }
    setTimeout(() => setMsg(null), 2500)
  }

  const toggleButton = (
    <button
      type="button"
      className={showForm ? 'control-feedback play-quiet' : 'btn-primary'}
      onClick={() => setShowForm((v) => !v)}
    >
      {showForm ? 'Close' : <><Plus size={18} className="shrink-0" aria-hidden /> New session</>}
    </button>
  )

  const body = (
    <>
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-subtitle font-bold text-ink">Open play sessions</h2>
            <p className="text-body text-muted">Create &amp; manage drop-ins</p>
          </div>
          {toggleButton}
        </div>
      ) : null}
      {venues.length > 1 ? (
        <VenuePicker id="manage-open-play-venue" venues={venues} value={venueId} onChange={setVenueId} />
      ) : null}
      {showForm ? (
        <form className="form-panel card p-4 space-y-3" aria-labelledby="new-open-play-heading" onSubmit={create}>
          <h2 id="new-open-play-heading" className="text-title font-semibold text-ink">New open play session</h2>
          <div>
            <label className="label" htmlFor="open-play-title">Title</label>
            <input id="open-play-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} required />
          </div>
          <div className="play-fields">
            <div className="play-field-date">
              <label className="label" htmlFor="open-play-date">Date</label>
              <input id="open-play-date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </div>
            <div>
              <label className="label" htmlFor="open-play-start">Start time</label>
              <select id="open-play-start" className="input" value={startH} onChange={(e) => setStartH(Number(e.target.value))}>
                {START_HOURS.map((hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="open-play-duration">Duration</label>
              <select id="open-play-duration" className="input" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                {DURATIONS.map((count) => <option key={count} value={count}>{count === 1 ? '1 hour' : `${count} hours`}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="open-play-limit">Player limit</label>
              <input
                id="open-play-limit"
                className="input"
                type="number"
                min={2}
                max={40}
                value={capacity}
                onChange={(e) => setCapacity(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="label" htmlFor="open-play-fee">Fee per player (Php)</label>
              <input
                id="open-play-fee"
                className="input"
                type="number"
                min={0}
                value={fee}
                onChange={(e) => setFee(Number(e.target.value))}
              />
            </div>
          </div>
          <div className="form-grid">
            <div>
              <label className="label" htmlFor="open-play-court">Court</label>
              <select id="open-play-court" className="input" value={courtId} onChange={(e) => setCourtId(e.target.value)}>
                {courts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="open-play-level">Level</label>
              <select id="open-play-level" className="input" value={skill} onChange={(e) => setSkill(e.target.value as SkillLevel)}>
                {Object.entries(LEVELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
          </div>
          <button className="btn-primary max-sm:w-full" type="submit">
            Publish session
          </button>
        </form>
      ) : null}

      {loading ? (
        <OpenPlayLoading label="Loading open play sessions…" rows={3} />
      ) : list.length === 0 ? (
        <section className="enter-rise card p-4 text-body text-muted">
          {loadFailed ? "Couldn't load open play sessions. Please try again later." : 'No open play sessions yet.'}
        </section>
      ) : (
        list.map((op, index) => {
          const signups = (op.signups ?? []).filter((s) => s.status !== 'cancelled')
          return (
            <section key={op.id} className="enter-rise card p-4" style={stagger(index)}>
              <div className="play-session">
                <SessionDetails op={op} />
                <div className="play-session-side">
                  <p className="text-subtitle font-semibold text-ink">
                    {isDemoMode ? (op.fee > 0 ? peso(op.fee) : 'Free') : op.fee > 0 ? `${peso(op.fee)} recorded` : 'No charge recorded'}
                  </p>
                </div>
              </div>
              {signups.length > 0 ? (
                <ul className="mt-2 grid gap-x-4 gap-y-1 border-t border-line pt-2 sm:grid-cols-2 lg:grid-cols-3">
                  {signups.map((s) => (
                    <li key={s.id} className="text-body text-ink">
                      {s.member?.full_name ?? s.member_id}{' '}
                      <span className="text-muted">· {s.status === 'joined' ? 'Joined' : friendlyStatus(s.status)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          )
        })
      )}
      {!embedded ? <RelatedPages role={role} /> : null}
      {msg ? <div className="toast">{msg}</div> : null}
    </>
  )

  if (embedded) {
    return <div className="space-y-3">{body}</div>
  }

  return (
    <AppShell role={role as Role}>
      <AppHeader
        title="Open play"
        subtitle="Create & manage drop-ins"
        right={toggleButton}
      />
      <main className="safe-bottom px-4 pt-4 space-y-3">
        {body}
      </main>
    </AppShell>
  )
}

export function StaffOpenPlay() {
  return <OpenPlayManage role="staff" />
}

export function AdminOpenPlay() {
  return <OpenPlayManage role="admin" />
}
