import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, Edit3, Plus, Shuffle, Trophy, XCircle } from 'lucide-react'
import { ShareLinkButton } from '../components/ShareLinkButton'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonCard, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { stagger } from '../lib/motion'
import { openPlayShareUrl } from '../lib/shareLink'
import type {
  Court,
  EventEligibility,
  OpenPlayRegistration,
  OpenPlaySession,
  Role,
  SkillLevel,
  Venue,
} from '../types'
import {
  DEFAULT_WAITLIST_OFFER_MINUTES,
  appHour,
  fmtDateTime,
  fmtDateTimeRange,
  friendlyStatus,
  hourLabel,
  localRangeISO,
  peso,
  timeLeftLabel,
  ymdLocal,
} from '../types'

const LEVELS: Record<SkillLevel, string> = {
  all: 'All levels',
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
}

/** Sessions start on the hour, 6:00 AM to 9:00 PM, and run 1 to 4 hours. */
const START_HOURS = Array.from({ length: 16 }, (_, i) => i + 6)
const DURATIONS = [1, 2, 3, 4]
const OFFER_OPTIONS = [
  { minutes: 30, label: '30 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
  { minutes: 240, label: '4 hours' },
  { minutes: 720, label: '12 hours' },
  { minutes: 1440, label: '24 hours' },
]

function isoToManilaInput(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  const hh = get('hour') === '24' ? '00' : get('hour')
  return `${get('year')}-${get('month')}-${get('day')}T${hh}:${get('minute')}`
}

function manilaInputToIso(val: string): string | null {
  const trimmed = val.trim()
  if (!trimmed) return null
  return `${trimmed}:00+08:00`
}

function regStatusBadge(status: OpenPlayRegistration['status'], pos?: number | null): { label: string; className: string } {
  switch (status) {
    case 'confirmed': return { label: 'Confirmed', className: 'pill-ok' }
    case 'awaiting_confirmation': return { label: 'Payment sent', className: 'pill-brand' }
    case 'holding': return { label: 'Held (15 min)', className: 'pill-warn' }
    case 'offered': return { label: 'Place offered', className: 'pill-brand' }
    case 'waitlisted': return { label: `Waitlist #${pos ?? 1}`, className: 'pill-warn' }
    case 'rejected': return { label: 'Declined', className: 'pill-warn' }
    case 'expired': return { label: 'Expired', className: 'pill-muted' }
    default: return { label: 'Cancelled', className: 'pill-muted' }
  }
}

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

function SessionDetails({ op, hideWaitlist = false }: { op: OpenPlaySession; hideWaitlist?: boolean }) {
  const occupied = op.occupied_seats ?? op.seats_taken ?? 0
  const spotsLeft = Math.max(op.capacity - occupied, 0)
  return (
    <div className="min-w-0 space-y-0.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="min-w-0 text-title font-semibold text-ink">{op.title}</h2>
        {op.is_published === false ? (
          <span className="pill pill-muted">Draft</span>
        ) : null}
        {op.status !== 'open' ? (
          <span className={`pill ${op.status === 'cancelled' ? 'pill-warn' : 'pill-muted'}`}>{friendlyStatus(op.status)}</span>
        ) : null}
        {op.eligibility === 'members_only' ? (
          <span className="pill bg-slate-100 text-ink">Members only</span>
        ) : null}
      </div>
      <p className="text-subtitle text-ink">{fmtDateTimeRange(op.start_at, op.end_at)} (PH)</p>
      <p className="text-body text-muted">
        {op.court?.name ?? 'Open floor'} · {LEVELS[op.skill_level] ?? op.skill_level} · {spotsLeft} of {op.capacity} left
        {!hideWaitlist && (op.waitlist_count ?? 0) > 0 ? ` · ${op.waitlist_count} waiting` : ''}
      </p>
      {op.signup_deadline ? (
        <p className="text-body text-muted">Sign-up deadline: {fmtDateTime(op.signup_deadline)} (PH)</p>
      ) : null}
    </div>
  )
}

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

/**
 * Member open play screen: lists published sessions with counts ONLY (zero other players' names)
 * and links directly to the shareable page for join, hold, QR payment, and waitlist offers.
 */
export function MemberOpenPlay() {
  const { user, activeClub } = useAuth()
  const userId = user?.id
  const [list, setList] = useState<OpenPlaySession[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const latestRequest = useRef(0)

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
      const ops = typeof api.listMemberOpenPlays === 'function'
        ? await api.listMemberOpenPlays(nextVenueId || undefined)
        : await api.listOpenPlays(false, nextVenueId || undefined)
      if (!isLatest()) return
      setList(ops)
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
            const totalFee = Number(op.total_fee ?? Number(op.fee ?? 0) + Number(op.platform_fee_php ?? 0))
            const myReg = op.my_registration
            const clubSlug = op.club_slug ?? activeClub?.slug ?? ''
            const linkTo = clubSlug ? `/clubs/${clubSlug}/open-play/${op.id}` : ''
            const occupied = op.occupied_seats ?? op.seats_taken ?? 0
            const badge = myReg ? regStatusBadge(myReg.status, myReg.waitlist_position) : null
            return (
              <section key={op.id} className="enter-rise card p-4 play-session" style={stagger(index)}>
                <div className="min-w-0">
                  <SessionDetails op={op} />
                  {op.notes ? <p className="text-body text-muted mt-1">{op.notes}</p> : null}
                </div>
                <div className="play-session-side">
                  <p className="text-subtitle font-semibold text-ink">
                    {totalFee > 0 ? peso(totalFee) : 'Free'}
                  </p>
                  {badge ? <span className={`pill ${badge.className}`}>{badge.label}</span> : null}
                  {linkTo ? (
                    <Link to={linkTo} className="btn-primary min-h-12">
                      {myReg && ['holding', 'offered'].includes(myReg.status)
                        ? 'Open payment / offer'
                        : myReg
                          ? 'View status'
                          : occupied >= op.capacity
                            ? 'Join waitlist'
                            : 'Open & join'}
                    </Link>
                  ) : null}
                </div>
              </section>
            )
          })
        )}
        <RelatedPages role="member" />
      </main>
    </AppShell>
  )
}

export function OpenPlayManage({
  role,
  platformClubId,
  platformClubSlug,
  embedded = false,
}: {
  role: 'staff' | 'admin'
  platformClubId?: string
  platformClubSlug?: string
  embedded?: boolean
}) {
  const { user, activeClub } = useAuth()
  const [list, setList] = useState<OpenPlaySession[]>([])
  const [courts, setCourts] = useState<Court[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState('')
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [title, setTitle] = useState('Evening Open Play')
  const [courtId, setCourtId] = useState('')
  const [date, setDate] = useState(ymdLocal(new Date()))
  const [startH, setStartH] = useState(18)
  const [hours, setHours] = useState(2)
  const [capacity, setCapacity] = useState(8)
  const [fee, setFee] = useState(250)
  const [platformFee, setPlatformFee] = useState(0)
  const [skill, setSkill] = useState<SkillLevel>('all')
  const [eligibility, setEligibility] = useState<EventEligibility>('everyone')
  const [signupDeadline, setSignupDeadline] = useState('')
  const [waitlistOfferMinutes, setWaitlistOfferMinutes] = useState(DEFAULT_WAITLIST_OFFER_MINUTES)
  const [notes, setNotes] = useState('')
  const [isPublished, setIsPublished] = useState(true)
  const [msg, setMsg] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busyRegId, setBusyRegId] = useState<string | null>(null)
  const [rejectingRegId, setRejectingRegId] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const latestRequest = useRef(0)

  const canManageForm = role === 'admin' || Boolean(platformClubId)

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
          resolvedVenueId ? api.listManageOpenPlays(true, resolvedVenueId) : api.listManageOpenPlays(true),
          resolvedVenueId ? api.listCourts(resolvedVenueId) : api.listCourts(),
        ])
      }
      if (!isLatest()) return
      setVenues(accessibleVenues)
      setList(ops)
      setCourts(c)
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

  function startNew() {
    setEditingId(null)
    setTitle('Evening Open Play')
    setDate(ymdLocal(new Date()))
    setStartH(18)
    setHours(2)
    setCapacity(8)
    setFee(250)
    setPlatformFee(0)
    setSkill('all')
    setEligibility('everyone')
    setSignupDeadline('')
    setWaitlistOfferMinutes(DEFAULT_WAITLIST_OFFER_MINUTES)
    setNotes('')
    setIsPublished(true)
    setShowForm(true)
  }

  function startEdit(op: OpenPlaySession) {
    setEditingId(op.id)
    setTitle(op.title)
    setCourtId(op.court_id ?? '')
    const startDate = new Date(op.start_at)
    const endDate = new Date(op.end_at)
    setDate(ymdLocal(startDate))
    setStartH(appHour(op.start_at))
    const dur = Math.max(1, Math.min(4, Math.round((endDate.getTime() - startDate.getTime()) / 3600000)))
    setHours(dur)
    setCapacity(op.capacity)
    setFee(Number(op.fee ?? 0))
    setPlatformFee(Number(op.platform_fee_php ?? 0))
    setSkill(op.skill_level)
    setEligibility(op.eligibility ?? 'everyone')
    setSignupDeadline(isoToManilaInput(op.signup_deadline))
    setWaitlistOfferMinutes(op.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES)
    setNotes(op.notes ?? '')
    setIsPublished(op.is_published ?? true)
    setShowForm(true)
  }

  async function saveSession(e: FormEvent) {
    e.preventDefault()
    try {
      const { start_at, end_at } = localRangeISO(date, startH, hours)
      const payload = {
        ...(editingId ? { id: editingId } : {}),
        ...(platformClubId ? { club_id: platformClubId } : {}),
        title,
        court_id: courtId || null,
        ...(venueId ? { venue_id: venueId } : {}),
        start_at,
        end_at,
        capacity,
        fee,
        platform_fee_php: platformFee,
        skill_level: skill,
        eligibility,
        signup_deadline: manilaInputToIso(signupDeadline),
        waitlist_offer_minutes: waitlistOfferMinutes,
        notes: notes.trim() || null,
        is_published: isPublished,
        created_by: user?.id,
      }
      if (typeof api.saveOpenPlay === 'function') {
        await api.saveOpenPlay(payload, platformClubSlug ?? activeClub?.slug)
      } else if (platformClubId) {
        await api.platformCreateOpenPlay(platformClubId, payload)
      } else {
        await api.createOpenPlay(payload)
      }
      setMsg(editingId ? 'Open play updated' : isPublished ? 'Open play published' : 'Draft saved')
      setShowForm(false)
      setEditingId(null)
      await reload(true)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed')
    }
    setTimeout(() => setMsg(null), 3000)
  }

  async function decideRegistration(regId: string, decision: 'confirm' | 'reject', reason?: string | null) {
    if (decision === 'reject' && !reason?.trim()) {
      setMsg('Enter a short reason before declining.')
      setTimeout(() => setMsg(null), 3000)
      return
    }
    setBusyRegId(regId)
    try {
      await api.decideOpenPlayRegistration(regId, decision, reason?.trim() || null, platformClubSlug ?? activeClub?.slug)
      setRejectingRegId(null)
      setRejectReason('')
      setMsg(decision === 'confirm' ? 'Payment confirmed' : 'Payment declined — next player offered')
      await reload(true)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not update registration')
    } finally {
      setBusyRegId(null)
      setTimeout(() => setMsg(null), 3000)
    }
  }

  const toggleButton = canManageForm ? (
    <button
      type="button"
      className={showForm ? 'control-feedback play-quiet' : 'btn-primary'}
      onClick={() => (showForm ? setShowForm(false) : startNew())}
    >
      {showForm ? 'Close' : <><Plus size={18} className="shrink-0" aria-hidden /> New session</>}
    </button>
  ) : null

  const body = (
    <>
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-subtitle font-bold text-ink">Open play sessions</h2>
            <p className="text-body text-muted">Publish share links, manage limits, and confirm payments</p>
          </div>
          {toggleButton}
        </div>
      ) : null}
      {venues.length > 1 ? (
        <VenuePicker id="manage-open-play-venue" venues={venues} value={venueId} onChange={setVenueId} />
      ) : null}
      {showForm && canManageForm ? (
        <form className="form-panel card p-4 space-y-3" aria-labelledby="new-open-play-heading" onSubmit={saveSession}>
          <h2 id="new-open-play-heading" className="text-title font-semibold text-ink">
            {editingId ? 'Edit open play session' : 'New open play session'}
          </h2>
          <div>
            <label className="label" htmlFor="open-play-title">Title</label>
            <input id="open-play-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} required />
          </div>
          <div className="play-fields">
            <div className="play-field-date">
              <label className="label" htmlFor="open-play-date">Date (PH)</label>
              <input id="open-play-date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </div>
            <div>
              <label className="label" htmlFor="open-play-start">Start time (PH)</label>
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
                max={64}
                value={capacity}
                onChange={(e) => setCapacity(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="label" htmlFor="open-play-fee">Fee per player (PHP)</label>
              <input
                id="open-play-fee"
                className="input"
                type="number"
                min={0}
                value={fee}
                onChange={(e) => setFee(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="label" htmlFor="open-play-platform-fee">Platform fee (PHP)</label>
              <input
                id="open-play-platform-fee"
                className="input"
                type="number"
                min={0}
                max={10000}
                value={platformFee}
                onChange={(e) => setPlatformFee(Number(e.target.value))}
              />
            </div>
          </div>
          <div className="form-grid">
            <div>
              <label className="label" htmlFor="open-play-court">Court</label>
              <select id="open-play-court" className="input" value={courtId} onChange={(e) => setCourtId(e.target.value)}>
                <option value="">Open floor (no specific court)</option>
                {courts.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="open-play-level">Level</label>
              <select id="open-play-level" className="input" value={skill} onChange={(e) => setSkill(e.target.value as SkillLevel)}>
                {Object.entries(LEVELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="open-play-eligibility">Who may join</label>
              <select
                id="open-play-eligibility"
                className="input"
                value={eligibility}
                onChange={(e) => setEligibility(e.target.value as EventEligibility)}
              >
                <option value="everyone">Anyone (non-members welcome)</option>
                <option value="members_only">Club members only</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="open-play-offer-mins">Waitlist offer time</label>
              <select
                id="open-play-offer-mins"
                className="input"
                value={waitlistOfferMinutes}
                onChange={(e) => setWaitlistOfferMinutes(Number(e.target.value))}
              >
                {OFFER_OPTIONS.map((opt) => (
                  <option key={opt.minutes} value={opt.minutes}>{opt.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="open-play-deadline">Sign-up deadline (PH, optional)</label>
              <input
                id="open-play-deadline"
                type="datetime-local"
                className="input"
                value={signupDeadline}
                onChange={(e) => setSignupDeadline(e.target.value)}
              />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="open-play-notes">Notes (optional)</label>
            <textarea
              id="open-play-notes"
              className="input"
              rows={2}
              maxLength={300}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-3 min-h-12 cursor-pointer">
            <input
              type="checkbox"
              checked={isPublished}
              onChange={(e) => setIsPublished(e.target.checked)}
              className="h-5 w-5 rounded border-field accent-brand-700"
            />
            <span className="text-body font-medium text-ink">Publish shareable link</span>
          </label>
          <button className="btn-primary max-sm:w-full min-h-13" type="submit">
            {editingId ? 'Save changes' : isPublished ? 'Publish session' : 'Save draft'}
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
          const regs = op.registrations ?? []
          const signups = (op.signups ?? []).filter((s) => s.status !== 'cancelled')
          const totalFee = Number(op.fee ?? 0) + Number(op.platform_fee_php ?? 0)
          const slug = op.club_slug ?? platformClubSlug ?? activeClub?.slug ?? ''
          const shareUrl = slug && (op.is_published ?? true) ? openPlayShareUrl(slug, op.id) : null
          return (
            <section key={op.id} className="enter-rise card p-4 space-y-3" style={stagger(index)}>
              <div className="play-session">
                <SessionDetails op={op} />
                <div className="play-session-side">
                  <p className="text-subtitle font-semibold text-ink">
                    {totalFee > 0 ? peso(totalFee) : 'Free'}
                    {(op.platform_fee_php ?? 0) > 0 ? (
                      <span className="block text-body font-normal text-muted">incl. {peso(op.platform_fee_php!)} platform fee</span>
                    ) : null}
                  </p>
                  {canManageForm ? (
                    <button type="button" className="btn-compact gap-1.5 min-h-12" onClick={() => startEdit(op)}>
                      <Edit3 size={15} aria-hidden /> Edit
                    </button>
                  ) : null}
                </div>
              </div>

              {shareUrl ? (
                <ShareLinkButton compact url={shareUrl} title={op.title} text={`Join ${op.title}`} />
              ) : null}

              {regs.length > 0 ? (
                <div className="border-t border-line pt-2 space-y-2">
                  <p className="text-body font-semibold text-ink">
                    Registrations ({regs.filter((r) => !['cancelled', 'expired', 'rejected'].includes(r.status)).length})
                    {(op.pending_payment_count ?? 0) > 0 ? (
                      <span className="ml-2 pill pill-brand">{op.pending_payment_count} to confirm</span>
                    ) : null}
                  </p>
                  <ul className="divide-y divide-line rounded-xl border border-line">
                    {regs.map((r) => {
                      const badge = regStatusBadge(r.status, r.waitlist_position)
                      const canDecide = r.status === 'awaiting_confirmation' || r.status === 'holding'
                      const isRejecting = rejectingRegId === r.id
                      return (
                        <li key={r.id} className="p-2.5 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-body font-semibold text-ink">
                                {r.member_name ?? 'Player'}
                                {r.member_code ? <span className="font-normal text-muted"> ({r.member_code})</span> : null}
                              </p>
                              {r.payment_reference ? (
                                <p className="text-body text-muted">
                                  Ref: <strong className="text-ink tabular-nums">{r.payment_reference}</strong> · {peso(r.fee_amount)}
                                </p>
                              ) : null}
                              {r.status === 'offered' && r.offer_expires_at ? (
                                <p className="text-body text-muted">
                                  Offer ends in {timeLeftLabel(Math.max(0, new Date(r.offer_expires_at).getTime() - Date.now()))}
                                </p>
                              ) : null}
                              {r.decision_reason && r.status === 'rejected' ? (
                                <p className="text-body text-muted">Reason: {r.decision_reason}</p>
                              ) : null}
                            </div>
                            <span className={`pill ${badge.className}`}>{badge.label}</span>
                          </div>
                          {canDecide ? (
                            isRejecting ? (
                              <div className="space-y-2">
                                <label className="label" htmlFor={`op-reject-reason-${r.id}`}>
                                  Reason player will see (required)
                                </label>
                                <input
                                  id={`op-reject-reason-${r.id}`}
                                  type="text"
                                  className="input"
                                  placeholder="e.g. Reference number not found"
                                  maxLength={200}
                                  value={rejectReason}
                                  onChange={(e) => setRejectReason(e.target.value)}
                                />
                                <div className="action-row">
                                  <button
                                    type="button"
                                    disabled={busyRegId === r.id}
                                    className="btn-primary btn-primary-danger"
                                    onClick={() => void decideRegistration(r.id, 'reject', rejectReason)}
                                  >
                                    Decline &amp; free place
                                  </button>
                                  <button type="button" className="btn-secondary" onClick={() => setRejectingRegId(null)}>
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="action-row">
                                <button
                                  type="button"
                                  disabled={busyRegId === r.id}
                                  className="btn-primary min-h-12"
                                  onClick={() => void decideRegistration(r.id, 'confirm')}
                                >
                                  <CheckCircle2 size={16} aria-hidden /> Confirm
                                </button>
                                <button
                                  type="button"
                                  disabled={busyRegId === r.id}
                                  className="btn-secondary min-h-12"
                                  onClick={() => {
                                    setRejectingRegId(r.id)
                                    setRejectReason('')
                                  }}
                                >
                                  <XCircle size={16} aria-hidden /> Reject
                                </button>
                              </div>
                            )
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ) : signups.length > 0 ? (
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
        subtitle="Publish share links & confirm payments"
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
