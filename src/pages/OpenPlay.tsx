import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, Copy, DoorOpen, Edit3, MessageSquare, Play, Plus, Repeat, ShieldCheck, Shuffle, Trash2, Trophy, XCircle } from 'lucide-react'
import { CourtSelectionControl } from '../components/CourtSelectionControl'
import { OpenPlayChatPanel } from '../components/OpenPlayChatPanel'
import { OpenPlayDoorModal } from '../components/OpenPlayDoorModal'
import { OpenPlayManagersModal } from '../components/OpenPlayManagersPanel'
import { PaymentProofPreview } from '../components/PaymentProofPreview'
import { ShareLinkButton } from '../components/ShareLinkButton'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonCard, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { stagger } from '../lib/motion'
import { openPlayShareUrl } from '../lib/shareLink'
import { formatOpenPlayCourts, openPlayCourtIds } from '../lib/openPlay'
import type { OpenPlayAvailableCourt } from '../types'
import type {
  Court,
  EventEligibility,
  OpenPlayRegistration,
  OpenPlaySession,
  OpenPlaySkillLevelOption,
  Role,
  Venue,
} from '../types'
import {
  DEFAULT_WAITLIST_OFFER_MINUTES,
  OPEN_PLAY_SKILL_OPTIONS,
  appHour,
  fmtDateTime,
  fmtDateTimeRange,
  formatOpenPlaySkillLevels,
  friendlyStatus,
  hourLabel,
  legacySkillLevelFromSelections,
  localRangeISO,
  peso,
  resolveOpenPlaySkillLevels,
  timeLeftLabel,
  ymdLocal,
} from '../types'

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
        {op.venue_approval_status === 'pending' ? (
          <span className="pill pill-warn">Pending club approval</span>
        ) : op.venue_approval_status === 'declined' ? (
          <span className="pill pill-warn">Venue declined</span>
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
        {formatOpenPlayCourts(op)} · {formatOpenPlaySkillLevels(op)} · {spotsLeft} of {op.capacity} left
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
  const [managed, setManaged] = useState<OpenPlaySession[]>([])
  const [doorSessionId, setDoorSessionId] = useState<string | null>(null)
  const [chatOpenId, setChatOpenId] = useState<string | null>(null)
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
      const hosting = typeof api.listMyManagedOpenPlays === 'function'
        ? await api.listMyManagedOpenPlays().catch(() => [])
        : []
      const ownHosted = typeof api.listMyHostedOpenPlays === 'function'
        ? await api.listMyHostedOpenPlays().catch(() => [])
        : []
      const mergedMap = new Map<string, OpenPlaySession>()
      for (const item of [...ownHosted, ...hosting]) mergedMap.set(item.id, item)
      if (!isLatest()) return
      setList(ops)
      setManaged(Array.from(mergedMap.values()).sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at)))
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

  const activeDoorSession = doorSessionId ? managed.find((item) => item.id === doorSessionId) ?? null : null

  return (
    <AppShell role="member">
      <AppHeader title="Open play" subtitle="Join a drop-in game — no private court needed" right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-4 space-y-3">
        <div className="flex flex-wrap justify-end">
          <Link to="/host/open-play/new" className="btn-primary min-h-12">
            <Plus size={16} aria-hidden /> Host open play
          </Link>
        </div>
        {managed.length > 0 ? (
          <section className="space-y-2" aria-labelledby="hosting-sessions-heading">
            <h2 id="hosting-sessions-heading" className="text-subtitle font-bold text-ink px-1">
              Sessions you&apos;re hosting
            </h2>
            {managed.map((op) => (
              <div key={op.id} className="card p-4 space-y-3">
                <SessionDetails op={op} />
                <div className="flex flex-wrap gap-2">
                  <Link
                    to={op.is_player_hosted || !op.club_slug ? `/open-play/${op.id}` : `/clubs/${op.club_slug}/open-play/${op.id}`}
                    className="btn-secondary min-h-12"
                  >
                    Open page
                  </Link>
                  {op.is_player_hosted && op.host_user_id === userId ? (
                    <Link to={`/host/open-play/${op.id}/edit`} className="btn-secondary min-h-12">
                      <Edit3 size={16} aria-hidden /> Edit
                    </Link>
                  ) : null}
                  <button type="button" className="btn-secondary min-h-12" onClick={() => setDoorSessionId(op.id)}>
                    <DoorOpen size={16} aria-hidden /> Door &amp; walk-ins
                  </button>
                  <button
                    type="button"
                    className="btn-secondary min-h-12"
                    onClick={() => setChatOpenId((curr) => (curr === op.id ? null : op.id))}
                  >
                    <MessageSquare size={16} aria-hidden /> Chat
                  </button>
                  <Link to={`/open-play/${op.id}/rally`} className="btn-primary min-h-12">
                    <Play size={16} aria-hidden /> Run Rally
                  </Link>
                </div>
                {chatOpenId === op.id ? <OpenPlayChatPanel openPlayId={op.id} /> : null}
              </div>
            ))}
          </section>
        ) : null}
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
      <OpenPlayDoorModal
        open={activeDoorSession !== null}
        session={activeDoorSession}
        clubSlug={activeDoorSession?.club_slug ?? activeClub?.slug}
        onClose={() => setDoorSessionId(null)}
        onUpdated={() => reload(true)}
      />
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
  const [venueRequests, setVenueRequests] = useState<OpenPlaySession[]>([])
  const [busyVenueReqId, setBusyVenueReqId] = useState<string | null>(null)
  const [decliningVenueReqId, setDecliningVenueReqId] = useState<string | null>(null)
  const [declineVenueReason, setDeclineVenueReason] = useState('')
  const [courts, setCourts] = useState<Court[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState('')
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [title, setTitle] = useState('Evening Open Play')
  /** Multi-court selection (PR #100). Empty means open floor, like the old single-court "Open floor" option. */
  const [selectedCourtIds, setSelectedCourtIds] = useState<string[]>([])
  const [availableCourts, setAvailableCourts] = useState<OpenPlayAvailableCourt[] | null>(null)
  const [loadingCourts, setLoadingCourts] = useState(false)
  const [date, setDate] = useState(ymdLocal(new Date()))
  const [startH, setStartH] = useState(18)
  const [hours, setHours] = useState(2)
  const [capacity, setCapacity] = useState(8)
  const [fee, setFee] = useState(250)
  const [platformFee, setPlatformFee] = useState(0)
  const [skillLevels, setSkillLevels] = useState<OpenPlaySkillLevelOption[]>([])
  const [skillLevelOther, setSkillLevelOther] = useState('')
  const [skillError, setSkillError] = useState<string | null>(null)
  const [eligibility, setEligibility] = useState<EventEligibility>('everyone')
  const [signupDeadline, setSignupDeadline] = useState('')
  const [waitlistOfferMinutes, setWaitlistOfferMinutes] = useState(DEFAULT_WAITLIST_OFFER_MINUTES)
  const [notes, setNotes] = useState('')
  const [isPublished, setIsPublished] = useState(true)
  const [repeatWeekly, setRepeatWeekly] = useState(false)
  const [repeatWeeks, setRepeatWeeks] = useState(4)
  const [doorSessionId, setDoorSessionId] = useState<string | null>(null)
  const [managersSessionId, setManagersSessionId] = useState<string | null>(null)
  const [chatOpenId, setChatOpenId] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busyRegId, setBusyRegId] = useState<string | null>(null)
  const [rejectingRegId, setRejectingRegId] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [cancellingSeriesOpId, setCancellingSeriesOpId] = useState<string | null>(null)
  const [busySeriesId, setBusySeriesId] = useState<string | null>(null)
  const [cancellingOpId, setCancellingOpId] = useState<string | null>(null)
  const [deletingOpId, setDeletingOpId] = useState<string | null>(null)
  const [busyOpId, setBusyOpId] = useState<string | null>(null)
  const [listTab, setListTab] = useState<'upcoming' | 'past'>('upcoming')
  const [tabPicked, setTabPicked] = useState(false)
  const [visibleLimit, setVisibleLimit] = useState(10)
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
      const nextVenueRequests = canManageForm && typeof api.listClubHostedVenueRequests === 'function'
        ? await api.listClubHostedVenueRequests(resolvedVenueId || undefined, platformClubId).catch(() => [])
        : []
      if (!isLatest()) return
      setVenues(accessibleVenues)
      setList(ops)
      setVenueRequests(nextVenueRequests)
      setCourts(c)
      setSelectedCourtIds((current) => (current.length > 0 ? current : c[0]?.id ? [c[0].id] : []))
      setLoadFailed(false)
    } catch {
      if (isLatest()) setLoadFailed(true)
    } finally {
      if (isLatest()) setLoading(false)
    }
  }, [canManageForm, platformClubId, role, user?.id, venueId])

  useEffect(() => {
    void reload()
  }, [reload])

  // Multi-court picker: which courts are free for the chosen location and PH time range.
  const formVenueId = venueId || venues[0]?.id || courts[0]?.venue_id || ''
  useEffect(() => {
    if (!showForm || !canManageForm || !formVenueId) {
      setAvailableCourts(null)
      return
    }
    const { start_at, end_at } = localRangeISO(date, startH, hours)
    let active = true
    setLoadingCourts(true)
    Promise.resolve(
      typeof api.openPlayAvailableCourts === 'function'
        ? api.openPlayAvailableCourts(formVenueId, start_at, end_at, platformClubId, editingId ?? undefined)
        : null,
    )
      .catch(() => null)
      .then((rows) => {
        if (!active) return
        setAvailableCourts(rows)
        setLoadingCourts(false)
      })
    return () => { active = false }
  }, [showForm, canManageForm, formVenueId, date, startH, hours, platformClubId, editingId])

  const courtChoices: OpenPlayAvailableCourt[] = (() => {
    const base = availableCourts
      ?? courts
        .filter((c) => !formVenueId || !c.venue_id || c.venue_id === formVenueId)
        .map((c) => ({ ...c, is_available: c.status !== 'maintenance' }))
    // Courts already reserved by the session being edited stay selectable.
    return base.map((c) => (editingId && selectedCourtIds.includes(c.id) ? { ...c, is_available: true } : c))
  })()

  function toggleSkillLevel(opt: OpenPlaySkillLevelOption) {
    setSkillError(null)
    setSkillLevels((current) =>
      current.includes(opt) ? current.filter((item) => item !== opt) : [...current, opt],
    )
  }

  function startNew() {
    setEditingId(null)
    setTitle('Evening Open Play')
    setDate(ymdLocal(new Date()))
    setStartH(18)
    setHours(2)
    setCapacity(8)
    setFee(250)
    setPlatformFee(0)
    setSkillLevels([])
    setSkillLevelOther('')
    setSkillError(null)
    setEligibility('everyone')
    setSignupDeadline('')
    setWaitlistOfferMinutes(DEFAULT_WAITLIST_OFFER_MINUTES)
    setNotes('')
    setIsPublished(true)
    setRepeatWeekly(false)
    setRepeatWeeks(4)
    setShowForm(true)
  }

  function copyLastSession() {
    const latest = list
      .slice()
      .sort((a, b) => +new Date(b.start_at) - +new Date(a.start_at))[0]
    if (!latest) {
      startNew()
      return
    }
    const nextStart = new Date(new Date(latest.start_at).getTime() + 7 * 86400000)
    const nextEnd = new Date(new Date(latest.end_at).getTime() + 7 * 86400000)
    setEditingId(null)
    setTitle(latest.title)
    setSelectedCourtIds(openPlayCourtIds(latest))
    setDate(ymdLocal(nextStart))
    setStartH(appHour(nextStart.toISOString()))
    setHours(Math.max(1, Math.min(4, Math.round((nextEnd.getTime() - nextStart.getTime()) / 3600000))))
    setCapacity(latest.capacity)
    setFee(Number(latest.fee ?? 0))
    setPlatformFee(Number(latest.platform_fee_php ?? 0))
    setSkillLevels(resolveOpenPlaySkillLevels(latest))
    setSkillLevelOther(latest.skill_level_other ?? '')
    setSkillError(null)
    setEligibility(latest.eligibility ?? 'everyone')
    setSignupDeadline('')
    setWaitlistOfferMinutes(latest.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES)
    setNotes(latest.notes ?? '')
    setIsPublished(latest.is_published ?? true)
    setRepeatWeekly(false)
    setRepeatWeeks(4)
    setShowForm(true)
  }

  function startEdit(op: OpenPlaySession) {
    setEditingId(op.id)
    setTitle(op.title)
    setSelectedCourtIds(openPlayCourtIds(op))
    const startDate = new Date(op.start_at)
    const endDate = new Date(op.end_at)
    setDate(ymdLocal(startDate))
    setStartH(appHour(op.start_at))
    const dur = Math.max(1, Math.min(4, Math.round((endDate.getTime() - startDate.getTime()) / 3600000)))
    setHours(dur)
    setCapacity(op.capacity)
    setFee(Number(op.fee ?? 0))
    setPlatformFee(Number(op.platform_fee_php ?? 0))
    setSkillLevels(resolveOpenPlaySkillLevels(op))
    setSkillLevelOther(op.skill_level_other ?? '')
    setSkillError(null)
    setEligibility(op.eligibility ?? 'everyone')
    setSignupDeadline(isoToManilaInput(op.signup_deadline))
    setWaitlistOfferMinutes(op.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES)
    setNotes(op.notes ?? '')
    setIsPublished(op.is_published ?? true)
    setShowForm(true)
  }

  async function saveSession(e: FormEvent) {
    e.preventDefault()
    const otherTrimmed = skillLevelOther.trim()
    if (skillLevels.includes('other') && !otherTrimmed) {
      setSkillError('Please specify the other skill level.')
      return
    }
    setSkillError(null)
    try {
      const { start_at, end_at } = localRangeISO(date, startH, hours)
      const payload = {
        ...(editingId ? { id: editingId } : {}),
        ...(platformClubId ? { club_id: platformClubId } : {}),
        title,
        court_id: selectedCourtIds[0] ?? null,
        court_ids: selectedCourtIds,
        ...(venueId ? { venue_id: venueId } : {}),
        start_at,
        end_at,
        capacity,
        fee,
        platform_fee_php: platformFee,
        skill_level: legacySkillLevelFromSelections(skillLevels),
        skill_levels: skillLevels,
        skill_level_other: skillLevels.includes('other') ? otherTrimmed : null,
        eligibility,
        signup_deadline: manilaInputToIso(signupDeadline),
        waitlist_offer_minutes: waitlistOfferMinutes,
        notes: notes.trim() || null,
        is_published: isPublished,
        created_by: user?.id,
      }
      if (!editingId && repeatWeekly && typeof api.createOpenPlaySeries === 'function') {
        const res = await api.createOpenPlaySeries(
          { ...payload, repeat_weeks: repeatWeeks },
          platformClubSlug ?? activeClub?.slug,
        )
        setMsg(`Created ${res.created_count} weekly open play sessions`)
      } else if (typeof api.saveOpenPlay === 'function') {
        await api.saveOpenPlay(payload, platformClubSlug ?? activeClub?.slug)
        setMsg(editingId ? 'Open play updated' : isPublished ? 'Open play published' : 'Draft saved')
      } else if (platformClubId) {
        await api.platformCreateOpenPlay(platformClubId, payload)
        setMsg(editingId ? 'Open play updated' : isPublished ? 'Open play published' : 'Draft saved')
      } else {
        await api.createOpenPlay(payload)
        setMsg(editingId ? 'Open play updated' : isPublished ? 'Open play published' : 'Draft saved')
      }
      setShowForm(false)
      setEditingId(null)
      setRepeatWeekly(false)
      await reload(true)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed')
    }
    setTimeout(() => setMsg(null), 3000)
  }

  async function markRefunded(registrationId: string) {
    setBusyRegId(registrationId)
    try {
      await api.markOpenPlayRefunded(registrationId, platformClubSlug ?? activeClub?.slug)
      setMsg('Marked as refunded')
      await reload(true)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not mark the refund')
    } finally {
      setBusyRegId(null)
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

  async function cancelFutureInSeries(op: OpenPlaySession) {
    if (!op.series_id) return
    setBusySeriesId(op.series_id)
    try {
      const res = await api.cancelOpenPlaySeries(op.series_id, op.start_at, platformClubSlug ?? activeClub?.slug)
      setCancellingSeriesOpId(null)
      setMsg(`Cancelled ${res.cancelled_count} upcoming ${res.cancelled_count === 1 ? 'session' : 'sessions'} in series`)
      await reload(true)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not cancel future sessions')
    } finally {
      setBusySeriesId(null)
      setTimeout(() => setMsg(null), 3000)
    }
  }

  async function cancelSession(op: OpenPlaySession) {
    setBusyOpId(op.id)
    try {
      await api.cancelOpenPlay(op.id, platformClubSlug ?? activeClub?.slug)
      setCancellingOpId(null)
      setMsg('Open play session cancelled')
      await reload(true)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not cancel session')
    } finally {
      setBusyOpId(null)
      setTimeout(() => setMsg(null), 3000)
    }
  }

  async function deleteSession(op: OpenPlaySession) {
    setBusyOpId(op.id)
    try {
      await api.deleteOpenPlay(op.id, platformClubSlug ?? activeClub?.slug)
      setDeletingOpId(null)
      setMsg('Open play session deleted')
      await reload(true)
    } catch (err) {
      setDeletingOpId(null)
      setMsg(err instanceof Error ? err.message : 'Could not delete session')
    } finally {
      setBusyOpId(null)
      setTimeout(() => setMsg(null), 4000)
    }
  }

  async function decideVenueRequest(openPlayId: string, decision: 'approve' | 'decline', applyToSeries = false) {
    setBusyVenueReqId(openPlayId)
    try {
      await api.decideClubHostedVenueRequest(
        openPlayId,
        decision,
        decision === 'decline' ? (declineVenueReason.trim() || 'Declined by the club') : null,
        applyToSeries,
        platformClubSlug ?? activeClub?.slug,
      )
      setDecliningVenueReqId(null)
      setDeclineVenueReason('')
      setMsg(decision === 'approve' ? 'Venue request approved' : 'Venue request declined')
      await reload(true)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not update venue request')
    } finally {
      setBusyVenueReqId(null)
      setTimeout(() => setMsg(null), 4000)
    }
  }

  const primaryToggleButton = canManageForm ? (
    <button
      type="button"
      className={showForm ? 'control-feedback play-quiet' : 'btn-primary'}
      onClick={() => (showForm ? setShowForm(false) : startNew())}
    >
      {showForm ? 'Close' : <><Plus size={18} className="shrink-0" aria-hidden /> New session</>}
    </button>
  ) : null

  const copyLastButton = canManageForm && !showForm && list.length > 0 ? (
    <button type="button" className="btn-secondary min-h-12" onClick={copyLastSession}>
      <Copy size={16} className="shrink-0" aria-hidden /> Copy last
    </button>
  ) : null

  const toggleButton = canManageForm ? (
    <div className="flex flex-wrap items-center gap-2">
      {copyLastButton}
      {primaryToggleButton}
    </div>
  ) : null

  const activeDoorSession = doorSessionId ? list.find((item) => item.id === doorSessionId) ?? null : null
  const activeManagersSession = managersSessionId ? list.find((item) => item.id === managersSessionId) ?? null : null

  const nowMs = Date.now()
  const upcomingList = list
    .filter((op) => op.status !== 'cancelled' && new Date(op.end_at).getTime() >= nowMs)
    .slice()
    .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at))
  const archiveList = list
    .filter((op) => op.status === 'cancelled' || new Date(op.end_at).getTime() < nowMs)
    .slice()
    .sort((a, b) => +new Date(b.start_at) - +new Date(a.start_at))
  const effectiveTab = !tabPicked && upcomingList.length === 0 && archiveList.length > 0 ? 'past' : listTab
  const activeList = effectiveTab === 'upcoming' ? upcomingList : archiveList
  const visibleSessions = activeList.slice(0, visibleLimit)
  const remainingCount = Math.max(activeList.length - visibleSessions.length, 0)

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
      {venues.length > 1 || (!embedded && copyLastButton) ? (
        <div className="flex flex-wrap items-end justify-between gap-2">
          {venues.length > 1 ? (
            <VenuePicker
              id="manage-open-play-venue"
              venues={venues}
              value={venueId}
              onChange={(next) => {
                setVenueId(next)
                setVisibleLimit(10)
              }}
            />
          ) : <div />}
          {!embedded ? copyLastButton : null}
        </div>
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
            <div className="sm:col-span-2">
              <CourtSelectionControl
                mode="reservation"
                label="Courts"
                countLabel="Number of courts"
                courts={courtChoices.map((court) => ({
                  id: court.id,
                  name: court.name,
                  unavailable: !court.is_available && !selectedCourtIds.includes(court.id),
                  unavailableLabel: 'booked',
                }))}
                selectedCourtIds={selectedCourtIds}
                courtCount={selectedCourtIds.length}
                loading={loadingCourts}
                onChange={({ selectedCourtIds: nextIds }) => setSelectedCourtIds(nextIds)}
              />
            </div>
            <fieldset className="sm:col-span-2 space-y-2">
              <legend className="label">Level (select one or more)</legend>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  aria-pressed={skillLevels.length === 0}
                  onClick={() => {
                    setSkillLevels([])
                    setSkillError(null)
                  }}
                  className={`min-h-12 rounded-lg border px-4 text-body font-medium transition-colors ${
                    skillLevels.length === 0
                      ? 'border-brand-700 bg-brand-700 text-white'
                      : 'border-line bg-white text-ink hover:bg-slate-50'
                  }`}
                >
                  All levels
                </button>
                {OPEN_PLAY_SKILL_OPTIONS.map((opt) => {
                  const selected = skillLevels.includes(opt.value)
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleSkillLevel(opt.value)}
                      className={`min-h-12 rounded-lg border px-4 text-body font-medium transition-colors ${
                        selected
                          ? 'border-brand-700 bg-brand-700 text-white'
                          : 'border-line bg-white text-ink hover:bg-slate-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
              {skillLevels.includes('other') ? (
                <div className="pt-1">
                  <label className="label" htmlFor="open-play-level-other">Specify other level</label>
                  <input
                    id="open-play-level-other"
                    className="input"
                    maxLength={60}
                    placeholder="e.g. DUPR 3.25+, Ladies only"
                    value={skillLevelOther}
                    onChange={(e) => {
                      setSkillLevelOther(e.target.value)
                      if (skillError) setSkillError(null)
                    }}
                    required
                  />
                </div>
              ) : null}
              {skillError ? (
                <p className="text-body font-medium text-red-700" role="alert">{skillError}</p>
              ) : null}
            </fieldset>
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
          {!editingId ? (
            <div className="rounded-xl border border-line bg-slate-50/70 p-3 space-y-2">
              <label className="flex items-center gap-3 min-h-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={repeatWeekly}
                  onChange={(e) => setRepeatWeekly(e.target.checked)}
                  className="h-5 w-5 rounded border-field accent-brand-700"
                />
                <span className="flex items-center gap-1.5 text-body font-medium text-ink">
                  <Repeat size={16} aria-hidden /> Repeat weekly
                </span>
              </label>
              {repeatWeekly ? (
                <div className="max-w-48">
                  <label className="label" htmlFor="open-play-repeat-weeks">Number of weeks (2–26)</label>
                  <input
                    id="open-play-repeat-weeks"
                    type="number"
                    min={2}
                    max={26}
                    className="input"
                    value={repeatWeeks}
                    onChange={(e) => setRepeatWeeks(Number(e.target.value))}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          <button className="btn-primary max-sm:w-full min-h-13" type="submit">
            {editingId ? 'Save changes' : repeatWeekly ? `Publish ${repeatWeeks} weekly sessions` : isPublished ? 'Publish session' : 'Save draft'}
          </button>
        </form>
      ) : null}

      {canManageForm && venueRequests.length > 0 ? (
        <section className="card p-4 space-y-3" aria-labelledby="venue-requests-heading">
          <div>
            <h2 id="venue-requests-heading" className="text-subtitle font-bold text-ink">
              Community venue requests ({venueRequests.filter((r) => r.venue_approval_status === 'pending').length} pending)
            </h2>
            <p className="text-body text-muted">
              Approving lets players see and join a community-hosted event at your venue. It does not reserve a court.
            </p>
          </div>
          <ul className="space-y-3">
            {venueRequests.map((req) => {
              const isPending = req.venue_approval_status === 'pending'
              const isBusy = busyVenueReqId === req.id
              return (
                <li key={req.id} className="rounded-xl border border-line bg-slate-50/70 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-body font-bold text-ink">{req.title}</p>
                        <span className={`pill ${isPending ? 'pill-warn' : 'pill-muted'}`}>
                          {isPending ? 'Pending' : 'Declined'}
                        </span>
                      </div>
                      <p className="text-caption text-muted">
                        Host: {req.host_display_name ?? 'Player'} · {req.venue_name ?? 'Venue'}
                      </p>
                      <p className="text-caption text-ink">
                        {fmtDateTimeRange(req.start_at, req.end_at)} (PH) · {req.capacity} players ·{' '}
                        {Number(req.fee ?? 0) > 0 ? peso(Number(req.fee)) : 'Free'}
                      </p>
                      {req.venue_approval_reason ? (
                        <p className="text-caption text-muted">Reason: {req.venue_approval_reason}</p>
                      ) : null}
                    </div>
                    <Link to={`/open-play/${req.id}`} className="btn-secondary min-h-12">
                      View event
                    </Link>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void decideVenueRequest(req.id, 'approve', false)}
                      className="btn-primary min-h-12"
                    >
                      <CheckCircle2 size={16} aria-hidden /> Approve venue
                    </button>
                    {req.series_id && isPending ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void decideVenueRequest(req.id, 'approve', true)}
                        className="btn-secondary min-h-12"
                      >
                        Approve all in series
                      </button>
                    ) : null}
                    {isPending ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setDecliningVenueReqId((curr) => (curr === req.id ? null : req.id))}
                        className="btn-compact btn-compact-danger min-h-12"
                      >
                        <XCircle size={16} aria-hidden /> Decline
                      </button>
                    ) : null}
                  </div>
                  {decliningVenueReqId === req.id ? (
                    <div className="space-y-2 pt-1">
                      <input
                        className="input min-h-12"
                        aria-label="Reason for declining venue request"
                        placeholder="Optional reason for declining (e.g. court not booked)"
                        value={declineVenueReason}
                        onChange={(e) => setDeclineVenueReason(e.target.value)}
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void decideVenueRequest(req.id, 'decline', false)}
                          className="btn-compact btn-compact-danger min-h-12"
                        >
                          Confirm decline
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDecliningVenueReqId(null)
                            setDeclineVenueReason('')
                          }}
                          className="btn-secondary min-h-12"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      {loading ? (
        <OpenPlayLoading label="Loading open play sessions…" rows={3} />
      ) : list.length === 0 ? (
        <section className="enter-rise card p-4 text-body text-muted">
          {loadFailed ? "Couldn't load open play sessions. Please try again later." : 'No open play sessions yet.'}
        </section>
      ) : (
        <>
          <div className="segmented" role="tablist" aria-label="Filter open play sessions">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'upcoming'}
              onClick={() => {
                setTabPicked(true)
                setListTab('upcoming')
                setVisibleLimit(10)
              }}
            >
              Upcoming ({upcomingList.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'past'}
              onClick={() => {
                setTabPicked(true)
                setListTab('past')
                setVisibleLimit(10)
              }}
            >
              Past &amp; cancelled ({archiveList.length})
            </button>
          </div>
          {activeList.length === 0 ? (
            <section className="enter-rise card p-4 text-body text-muted">
              {effectiveTab === 'upcoming'
                ? 'No upcoming open play sessions right now.'
                : 'No past or cancelled sessions yet.'}
            </section>
          ) : null}
          {visibleSessions.map((op, index) => {
          const regs = op.registrations ?? []
          const signups = (op.signups ?? []).filter((s) => s.status !== 'cancelled')
          const canDeleteThis = canManageForm && regs.length === 0 && (op.signups ?? []).length === 0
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

              <div className="flex flex-wrap items-center gap-2">
                {shareUrl ? (
                  <ShareLinkButton compact url={shareUrl} title={op.title} text={`Join ${op.title}`} />
                ) : null}
                {op.series_id ? (
                  <>
                    <span className="pill bg-slate-100 text-ink">Weekly series</span>
                    {canManageForm && op.status !== 'cancelled' ? (
                      cancellingSeriesOpId === op.id ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busySeriesId === op.series_id}
                            className="btn-compact btn-compact-danger min-h-12"
                            onClick={() => void cancelFutureInSeries(op)}
                          >
                            Confirm cancel future
                          </button>
                          <button
                            type="button"
                            disabled={busySeriesId === op.series_id}
                            className="btn-compact min-h-12"
                            onClick={() => setCancellingSeriesOpId(null)}
                          >
                            Keep
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="btn-compact btn-compact-danger min-h-12"
                          onClick={() => setCancellingSeriesOpId(op.id)}
                        >
                          Cancel future in series
                        </button>
                      )
                    ) : null}
                  </>
                ) : null}
                <button type="button" className="btn-compact min-h-12 gap-1.5" onClick={() => setDoorSessionId(op.id)}>
                  <DoorOpen size={15} aria-hidden /> Door &amp; walk-ins
                </button>
                {canManageForm ? (
                  <button type="button" className="btn-compact min-h-12 gap-1.5" onClick={() => setManagersSessionId(op.id)}>
                    <ShieldCheck size={15} aria-hidden /> Managers
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn-compact min-h-12 gap-1.5"
                  onClick={() => setChatOpenId((curr) => (curr === op.id ? null : op.id))}
                >
                  <MessageSquare size={15} aria-hidden /> Chat
                </button>
                <Link to={`/open-play/${op.id}/rally`} className="btn-primary min-h-12 gap-1.5">
                  <Play size={15} aria-hidden /> Run Rally
                </Link>
                {canManageForm && (op.status === 'open' || op.status === 'full') && new Date(op.end_at).getTime() > nowMs ? (
                  cancellingOpId === op.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyOpId === op.id}
                        className="btn-compact btn-compact-danger min-h-12"
                        onClick={() => void cancelSession(op)}
                      >
                        Confirm cancel
                      </button>
                      <button
                        type="button"
                        disabled={busyOpId === op.id}
                        className="btn-compact min-h-12"
                        onClick={() => setCancellingOpId(null)}
                      >
                        Keep
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn-compact btn-compact-danger min-h-12"
                      onClick={() => {
                        setDeletingOpId(null)
                        setCancellingOpId(op.id)
                      }}
                    >
                      Cancel session
                    </button>
                  )
                ) : null}
                {canDeleteThis ? (
                  deletingOpId === op.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyOpId === op.id}
                        className="btn-compact btn-compact-danger min-h-12"
                        onClick={() => void deleteSession(op)}
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        disabled={busyOpId === op.id}
                        className="btn-compact min-h-12"
                        onClick={() => setDeletingOpId(null)}
                      >
                        Keep
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn-compact btn-compact-danger min-h-12 gap-1.5"
                      onClick={() => {
                        setCancellingOpId(null)
                        setDeletingOpId(op.id)
                      }}
                    >
                      <Trash2 size={15} aria-hidden /> Delete
                    </button>
                  )
                ) : null}
              </div>
              {chatOpenId === op.id ? <OpenPlayChatPanel openPlayId={op.id} /> : null}

              {regs.length > 0 ? (
                <div className="border-t border-line pt-2 space-y-2">
                  <p className="text-body font-semibold text-ink">
                    Registrations ({regs.filter((r) => !['cancelled', 'expired', 'rejected'].includes(r.status)).length})
                    {(op.pending_payment_count ?? 0) > 0 ? (
                      <span className="ml-2 pill pill-brand">{op.pending_payment_count} to confirm</span>
                    ) : null}
                    {(op.manual_refund_count ?? 0) > 0 ? (
                      <span className="ml-2 pill pill-warn">{op.manual_refund_count} manual {op.manual_refund_count === 1 ? 'refund' : 'refunds'} due</span>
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
                              {r.payment_proof_path ? (
                                <div className="pt-1">
                                  <PaymentProofPreview
                                    path={r.payment_proof_path}
                                    label={`Receipt from ${r.member_name ?? 'Player'}`}
                                  />
                                </div>
                              ) : null}
                              {r.status === 'offered' && r.offer_expires_at ? (
                                <p className="text-body text-muted">
                                  Offer ends in {timeLeftLabel(Math.max(0, new Date(r.offer_expires_at).getTime() - Date.now()))}
                                </p>
                              ) : null}
                              {r.decision_reason && r.status === 'rejected' ? (
                                <p className="text-body text-muted">Reason: {r.decision_reason}</p>
                              ) : null}
                              {r.refund_status === 'manual_refund_required' ? (
                                <p className="text-body font-semibold text-amber-800">Manual refund required</p>
                              ) : r.refund_status === 'refunded' ? (
                                <p className="text-body text-muted">Refunded manually</p>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={`pill ${badge.className}`}>{badge.label}</span>
                              {canManageForm && r.refund_status === 'manual_refund_required' ? (
                                <button
                                  type="button"
                                  className="btn-compact min-h-12"
                                  disabled={busyRegId === r.id}
                                  onClick={() => void markRefunded(r.id)}
                                >
                                  Mark refunded
                                </button>
                              ) : null}
                            </div>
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
        })}
          {remainingCount > 0 ? (
            <button
              type="button"
              className="btn-secondary min-h-12 w-full"
              onClick={() => setVisibleLimit((prev) => prev + 10)}
            >
              Show more sessions ({remainingCount} remaining)
            </button>
          ) : null}
        </>
      )}
      {!embedded ? <RelatedPages role={role} /> : null}
      <OpenPlayDoorModal
        open={activeDoorSession !== null}
        session={activeDoorSession}
        clubSlug={platformClubSlug ?? activeClub?.slug}
        onClose={() => setDoorSessionId(null)}
        onUpdated={() => reload(true)}
      />
      <OpenPlayManagersModal
        open={activeManagersSession !== null}
        session={activeManagersSession}
        onClose={() => setManagersSessionId(null)}
      />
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
        right={primaryToggleButton}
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
