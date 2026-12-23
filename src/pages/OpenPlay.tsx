import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { CheckCircle2, Plus, Share2, Shuffle, Trash2, Trophy, XCircle } from 'lucide-react'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonCard, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { stagger } from '../lib/motion'
import {
  formatOpenPlayCourts,
  formatOpenPlayLevels,
  normalizeOpenPlayLevels,
  OPEN_PLAY_LEVEL_LABELS,
  OPEN_PLAY_SPECIFIC_LEVELS,
  openPlaySharePath,
} from '../lib/openPlay'
import type {
  Court,
  Member,
  OpenPlayAvailableCourt,
  OpenPlaySession,
  OpenPlaySignup,
  OpenPlaySkillLevel,
  Role,
  Venue,
} from '../types'
import { fmtDateTimeRange, friendlyStatus, hourLabel, localRangeISO, peso, ymdLocal } from '../types'

/** Sessions start on the hour, 6:00 AM to 9:00 PM PH time, and run 1 to 6 hours. */
const START_HOURS = Array.from({ length: 16 }, (_, i) => i + 6)
const DURATIONS = [1, 2, 3, 4, 5, 6]

function signupStatusLabel(s: OpenPlaySignup): string {
  if (s.status === 'waitlist') return 'Waitlist'
  if (s.payment_status === 'awaiting_payment') return 'Awaiting payment'
  if (s.payment_status === 'payment_sent') return 'Checking payment'
  if (s.payment_status === 'confirmed') return 'Confirmed'
  return s.status === 'joined' ? 'Joined' : friendlyStatus(s.status)
}

function signupPillClass(s: OpenPlaySignup): string {
  if (s.status === 'waitlist' || s.payment_status === 'awaiting_payment' || s.payment_status === 'payment_sent') {
    return 'pill-warn'
  }
  return 'pill-ok'
}

/** Session rows as they will look: name, time, courts and levels, then the fee (and the join button). */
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

/** What a session is: name, date and time, then courts, levels and how many have joined. */
function SessionDetails({ op }: { op: OpenPlaySession }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="min-w-0 text-title font-semibold text-ink">{op.title}</h2>
        {op.is_draft ? (
          <span className="pill pill-muted">Draft</span>
        ) : op.status !== 'open' ? (
          <span className={`pill ${op.status === 'cancelled' ? 'pill-warn' : 'pill-muted'}`}>{friendlyStatus(op.status)}</span>
        ) : null}
      </div>
      <p className="text-subtitle text-ink">{fmtDateTimeRange(op.start_at, op.end_at)}</p>
      <p className="text-body text-muted">
        {formatOpenPlayCourts(op)} · {formatOpenPlayLevels(op)} · {op.seats_taken ?? 0} of {op.capacity} joined
      </p>
      {op.notes ? <p className="text-body text-muted mt-1">{op.notes}</p> : null}
    </div>
  )
}

/** The choice of venue, above the sessions it changes. */
function VenuePicker({ id, venues, value, onChange }: { id: string; venues: Venue[]; value: string; onChange: (id: string) => void }) {
  return (
    <div>
      <label className="label" htmlFor={id}>Location</label>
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
  const navigate = useNavigate()
  const userId = user?.id
  const [list, setList] = useState<OpenPlaySession[]>([])
  const [member, setMember] = useState<Member | null>(null)
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState('')
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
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
      const [ops, m] = await Promise.all([
        api.listOpenPlays(false, nextVenueId || undefined),
        api.memberForUser(userId),
      ])
      if (!isLatest()) return
      setList(ops.filter((op) => !op.is_draft))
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
                </div>
                <div className="play-session-side">
                  <p className="text-subtitle font-semibold text-ink">
                    {op.fee > 0 ? peso(op.fee) : 'Free'}
                  </p>
                  {mine ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`pill ${signupPillClass(mine)}`}>{signupStatusLabel(mine)}</span>
                      <Link to={`/member/open/${op.id}`} className="btn-compact">
                        {mine.payment_status === 'awaiting_payment' ? 'Pay now' : 'Details'}
                      </Link>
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
                      onClick={() => navigate(`/member/open/${op.id}`)}
                    >
                      {seats >= op.capacity ? 'Join waitlist' : 'Join game'}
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
  const canManage = role === 'admin' || Boolean(platformClubId)

  const [list, setList] = useState<OpenPlaySession[]>([])
  const [courts, setCourts] = useState<Court[]>([])
  const [availableCourts, setAvailableCourts] = useState<OpenPlayAvailableCourt[]>([])
  const [loadingCourts, setLoadingCourts] = useState(false)
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState('')
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)

  // Form fields
  const [title, setTitle] = useState('Evening Open Play')
  const [date, setDate] = useState(ymdLocal(new Date()))
  const [startH, setStartH] = useState(18)
  const [hours, setHours] = useState(2)
  const [courtCount, setCourtCount] = useState(1)
  const [selectedCourtIds, setSelectedCourtIds] = useState<string[]>([])
  const [capacity, setCapacity] = useState(8)
  const [fee, setFee] = useState(250)
  const [notes, setNotes] = useState('')
  const [allLevels, setAllLevels] = useState(true)
  const [selectedLevels, setSelectedLevels] = useState<OpenPlaySkillLevel[]>([])
  const [otherLevelText, setOtherLevelText] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // Action states
  const [busyId, setBusyId] = useState<string | null>(null)
  const [cancellingId, setCancellingId] = useState<string | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [rejectingSignupId, setRejectingSignupId] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const latestRequest = useRef(0)

  const showToast = useCallback((text: string) => {
    setMsg(text)
    setTimeout(() => setMsg((current) => (current === text ? null : current)), 3500)
  }, [])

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
        resolvedVenueId = venueId && accessibleVenues.some((venue) => venue.id === venueId)
          ? venueId
          : accessibleVenues[0]?.id ?? ''
        if (resolvedVenueId !== venueId) setVenueId(resolvedVenueId)
        const [loadedOps, loadedCourts] = await Promise.all([
          api.listOpenPlays(true, resolvedVenueId || undefined),
          api.listCourts(resolvedVenueId || undefined),
        ])
        ops = loadedOps
        c = loadedCourts
      }
      if (!isLatest()) return
      setVenues(accessibleVenues)
      setList(ops)
      setCourts(c)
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

  // Load free courts whenever the form is open and location/date/startH/hours change
  useEffect(() => {
    if (!showForm || !canManage) return
    const targetVenue = venueId || venues[0]?.id || ''
    const { start_at, end_at } = localRangeISO(date, startH, hours)
    let active = true
    setLoadingCourts(true)

    const fallbackCourts = () =>
      courts
        .filter((c) => !targetVenue || !c.venue_id || c.venue_id === targetVenue)
        .map((c) => ({ ...c, is_available: c.status !== 'maintenance' }))

    const loader = typeof api.openPlayAvailableCourts === 'function' && targetVenue
      ? api.openPlayAvailableCourts(targetVenue, start_at, end_at, platformClubId).catch(fallbackCourts)
      : Promise.resolve(fallbackCourts())

    loader.then((rows) => {
      if (!active) return
      setAvailableCourts(rows)
      const freeIds = rows.filter((c) => c.is_available).map((c) => c.id)
      const nextCount = freeIds.length === 0 ? 0 : Math.min(Math.max(1, courtCount), freeIds.length)
      setCourtCount(nextCount || 1)
      setSelectedCourtIds((prev) => {
        const stillFree = prev.filter((id) => freeIds.includes(id))
        if (stillFree.length === nextCount) return stillFree
        if (stillFree.length > nextCount) return stillFree.slice(0, nextCount)
        const missing = freeIds.filter((id) => !stillFree.includes(id)).slice(0, nextCount - stillFree.length)
        return [...stillFree, ...missing]
      })
      setLoadingCourts(false)
    })

    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showForm, canManage, venueId, venues, date, startH, hours, courts, platformClubId])

  const freeCourts = availableCourts.filter((c) => c.is_available)
  const unavailableCount = availableCourts.length - freeCourts.length

  function handleCourtCountChange(next: number) {
    setCourtCount(next)
    const freeIds = freeCourts.map((c) => c.id)
    setSelectedCourtIds((prev) => {
      const valid = prev.filter((id) => freeIds.includes(id))
      if (valid.length >= next) return valid.slice(0, next)
      const fill = freeIds.filter((id) => !valid.includes(id)).slice(0, next - valid.length)
      return [...valid, ...fill]
    })
  }

  function toggleCourt(courtId: string) {
    setSelectedCourtIds((prev) => {
      if (prev.includes(courtId)) return prev.filter((id) => id !== courtId)
      if (prev.length >= courtCount) {
        return [...prev.slice(1), courtId]
      }
      return [...prev, courtId]
    })
  }

  function toggleLevel(level: OpenPlaySkillLevel) {
    setAllLevels(false)
    setSelectedLevels((prev) => (prev.includes(level) ? prev.filter((l) => l !== level) : [...prev, level]))
  }

  async function submitSession(asDraft: boolean, event?: FormEvent) {
    event?.preventDefault()
    setFormError(null)

    if (freeCourts.length === 0) {
      setFormError('No free courts are available for that location and time.')
      return
    }
    if (selectedCourtIds.length !== courtCount) {
      setFormError(`Select ${courtCount} ${courtCount === 1 ? 'court' : 'courts'} from the free courts list.`)
      return
    }

    let levelData
    try {
      levelData = normalizeOpenPlayLevels(
        allLevels ? ['all'] : selectedLevels,
        otherLevelText,
        'all',
      )
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Check skill levels.')
      return
    }

    const { start_at, end_at } = localRangeISO(date, startH, hours)
    const payload = {
      title: title.trim() || 'Open Play',
      court_id: selectedCourtIds[0],
      court_ids: selectedCourtIds,
      venue_id: venueId || venues[0]?.id || undefined,
      start_at,
      end_at,
      capacity,
      fee,
      skill_level: levelData.skill_level,
      skill_levels: levelData.skill_levels,
      skill_level_other: levelData.skill_level_other,
      notes: notes.trim() || undefined,
      is_draft: asDraft,
      created_by: user?.id,
    }

    setSubmitting(true)
    try {
      if (platformClubId) {
        await api.platformCreateOpenPlay(platformClubId, payload)
      } else {
        await api.createOpenPlay(payload)
      }
      setShowForm(false)
      setNotes('')
      setFormError(null)
      showToast(asDraft ? 'Saved as draft' : 'Open play session published')
      await reload(true)
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Failed to save session')
    } finally {
      setSubmitting(false)
    }
  }

  async function handlePublishDraft(op: OpenPlaySession) {
    setBusyId(op.id)
    try {
      await api.publishOpenPlay(op.id, platformClubId)
      showToast('Session published and courts reserved')
      await reload(true)
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not publish draft')
    } finally {
      setBusyId(null)
    }
  }

  async function handleDeleteDraft(op: OpenPlaySession) {
    setBusyId(op.id)
    try {
      await api.deleteOpenPlayDraft(op.id, platformClubId)
      showToast('Draft deleted')
      await reload(true)
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not delete draft')
    } finally {
      setBusyId(null)
    }
  }

  async function handleCancelSession(op: OpenPlaySession) {
    setBusyId(op.id)
    try {
      await api.cancelOpenPlay(op.id, cancelReason, platformClubId)
      setCancellingId(null)
      setCancelReason('')
      showToast('Session cancelled and courts freed')
      await reload(true)
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not cancel session')
    } finally {
      setBusyId(null)
    }
  }

  async function handleConfirmPayment(signupId: string) {
    setBusyId(signupId)
    try {
      await api.confirmOpenPlayPayment(signupId, platformClubId)
      showToast('Payment confirmed')
      await reload(true)
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not confirm payment')
    } finally {
      setBusyId(null)
    }
  }

  async function handleRejectPayment(signupId: string) {
    if (!rejectReason.trim()) {
      showToast('Enter a reason for rejecting this payment')
      return
    }
    setBusyId(signupId)
    try {
      await api.rejectOpenPlayPayment(signupId, rejectReason.trim(), platformClubId)
      setRejectingSignupId(null)
      setRejectReason('')
      showToast('Payment rejected and spot released')
      await reload(true)
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not reject payment')
    } finally {
      setBusyId(null)
    }
  }

  async function handleMarkRefunded(signupId: string) {
    setBusyId(signupId)
    try {
      await api.markOpenPlayRefunded(signupId, platformClubId)
      showToast('Manual refund marked completed')
      await reload(true)
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not mark refund completed')
    } finally {
      setBusyId(null)
    }
  }

  async function copyShareLink(op: OpenPlaySession) {
    const url = `${window.location.origin}${openPlaySharePath(op)}`
    try {
      await navigator.clipboard.writeText(url)
      showToast('Share link copied')
    } catch {
      showToast(url)
    }
  }

  const toggleButton = canManage ? (
    <button type="button" className="btn-primary text-sm" onClick={() => setShowForm((s) => !s)}>
      <Plus size={16} />
      {showForm ? 'Close' : 'New session'}
    </button>
  ) : null

  const body = (
    <>
      {embedded ? (
        <div className="flex flex-wrap items-end justify-between gap-3">
          {venues.length > 1 ? (
            <VenuePicker id="manage-open-play-venue" venues={venues} value={venueId} onChange={setVenueId} />
          ) : <div />}
          {toggleButton}
        </div>
      ) : venues.length > 1 ? (
        <VenuePicker id="manage-open-play-venue" venues={venues} value={venueId} onChange={setVenueId} />
      ) : null}

      {!canManage ? (
        <p role="note" className="notice text-body">
          Only club admins can create, publish, or cancel open play sessions. You can view sessions and confirm player payments below.
        </p>
      ) : null}

      {canManage && showForm ? (
        <form onSubmit={(e) => void submitSession(false, e)} className="card p-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="op-title">Title</label>
              <input id="op-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} required />
            </div>
            <div>
              <label className="label" htmlFor="op-date">Date (PH time)</label>
              <input id="op-date" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} required />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="label" htmlFor="op-start">Start time (PH)</label>
              <select id="op-start" className="input" value={startH} onChange={(e) => setStartH(Number(e.target.value))}>
                {START_HOURS.map((h) => (
                  <option key={h} value={h}>{hourLabel(h)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="op-hours">Length</label>
              <select id="op-hours" className="input" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                {DURATIONS.map((h) => (
                  <option key={h} value={h}>{h} {h === 1 ? 'hour' : 'hours'}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="op-cap">Player limit</label>
              <input id="op-cap" type="number" min={2} max={64} className="input" value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} />
            </div>
            <div>
              <label className="label" htmlFor="op-fee">Fee per player (PHP)</label>
              <input id="op-fee" type="number" min={0} step={50} className="input" value={fee} onChange={(e) => setFee(Number(e.target.value))} />
            </div>
          </div>

          {/* Multi-court selection: how many courts, then which free courts */}
          <fieldset className="space-y-2 rounded-[10px] border border-line p-3">
            <legend className="px-1 text-subtitle font-semibold text-ink">Courts</legend>
            {loadingCourts ? (
              <p className="text-body text-muted">Checking free courts…</p>
            ) : freeCourts.length === 0 ? (
              <p className="text-body text-red-700">No free courts available at this time. Pick another time or location.</p>
            ) : (
              <>
                <div className="sm:max-w-xs">
                  <label className="label" htmlFor="op-court-count">How many courts?</label>
                  <select
                    id="op-court-count"
                    className="input"
                    value={courtCount}
                    onChange={(e) => handleCourtCountChange(Number(e.target.value))}
                  >
                    {Array.from({ length: freeCourts.length }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>{n} {n === 1 ? 'court' : 'courts'}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <p className="label">Choose {courtCount} free {courtCount === 1 ? 'court' : 'courts'}</p>
                  <div className="flex flex-wrap gap-2">
                    {freeCourts.map((court) => {
                      const checked = selectedCourtIds.includes(court.id)
                      return (
                        <label
                          key={court.id}
                          className={`inline-flex cursor-pointer items-center gap-2 rounded-[10px] border px-3 py-2 text-body ${checked ? 'border-brand-600 bg-brand-50 font-semibold text-brand-900' : 'border-line bg-white text-ink'}`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCourt(court.id)}
                          />
                          <span>{court.name}</span>
                        </label>
                      )
                    })}
                  </div>
                  {unavailableCount > 0 ? (
                    <p className="text-caption text-muted mt-1">
                      {unavailableCount} other {unavailableCount === 1 ? 'court is' : 'courts are'} already booked or out of service at this time and hidden.
                    </p>
                  ) : null}
                </div>
              </>
            )}
          </fieldset>

          {/* Skill levels (descriptive only) */}
          <fieldset className="space-y-2 rounded-[10px] border border-line p-3">
            <legend className="px-1 text-subtitle font-semibold text-ink">Skill levels</legend>
            <p className="text-caption text-muted">Levels describe the game only — any player can join.</p>
            <div className="flex flex-wrap gap-2">
              <label className={`inline-flex cursor-pointer items-center gap-2 rounded-[10px] border px-3 py-2 text-body ${allLevels ? 'border-brand-600 bg-brand-50 font-semibold text-brand-900' : 'border-line bg-white text-ink'}`}>
                <input
                  type="checkbox"
                  checked={allLevels}
                  onChange={(e) => {
                    setAllLevels(e.target.checked)
                    if (e.target.checked) setSelectedLevels([])
                  }}
                />
                <span>All levels</span>
              </label>
              {OPEN_PLAY_SPECIFIC_LEVELS.map((lvl) => {
                const checked = !allLevels && selectedLevels.includes(lvl)
                return (
                  <label
                    key={lvl}
                    className={`inline-flex cursor-pointer items-center gap-2 rounded-[10px] border px-3 py-2 text-body ${checked ? 'border-brand-600 bg-brand-50 font-semibold text-brand-900' : 'border-line bg-white text-ink'}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleLevel(lvl)}
                    />
                    <span>{OPEN_PLAY_LEVEL_LABELS[lvl]}</span>
                  </label>
                )
              })}
            </div>
            {!allLevels && selectedLevels.includes('other') ? (
              <div>
                <label className="label" htmlFor="op-level-other">Describe &ldquo;Other&rdquo; level</label>
                <input
                  id="op-level-other"
                  className="input"
                  value={otherLevelText}
                  onChange={(e) => setOtherLevelText(e.target.value)}
                  placeholder="e.g. 3.5+ DUPR, Seniors 50+"
                  required
                />
              </div>
            ) : null}
          </fieldset>

          <div>
            <label className="label" htmlFor="op-notes">Notes (optional)</label>
            <textarea
              id="op-notes"
              className="input min-h-[72px]"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Bring your own paddle, balls provided…"
              maxLength={300}
            />
          </div>

          {formError ? <p role="alert" className="text-body text-red-700">{formError}</p> : null}

          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-primary" disabled={submitting || freeCourts.length === 0}>
              {submitting ? 'Saving…' : 'Publish session'}
            </button>
            <button
              type="button"
              className="btn-compact"
              disabled={submitting || freeCourts.length === 0}
              onClick={() => void submitSession(true)}
            >
              Save as draft
            </button>
          </div>
        </form>
      ) : null}

      {loading ? (
        <OpenPlayLoading label="Loading open play sessions…" rows={2} />
      ) : list.length === 0 ? (
        <section className="enter-rise card p-4 text-body text-muted">
          {loadFailed ? "Couldn't load open play sessions. Please try again later." : 'No open play sessions yet.'}
        </section>
      ) : (
        list.map((op, index) => {
          const activeSignups = (op.signups ?? []).filter((s) => s.status !== 'cancelled')
          const pendingPayments = activeSignups.filter((s) => s.status === 'joined' && s.payment_status === 'payment_sent')
          const flaggedRefunds = (op.signups ?? []).filter((s) => s.refund_status === 'manual_refund_required')
          const hasPaidEntries = (op.signups ?? []).some(
            (s) => s.status !== 'cancelled' && (s.payment_status === 'payment_sent' || s.payment_status === 'confirmed'),
          )

          return (
            <section key={op.id} className="enter-rise card p-4 space-y-3" style={stagger(index)}>
              <div className="play-session">
                <SessionDetails op={op} />
                <div className="play-session-side">
                  <p className="text-subtitle font-semibold text-ink">
                    {op.fee > 0 ? peso(op.fee) : 'Free'}
                  </p>
                  <div className="flex flex-wrap justify-end gap-2">
                    {!op.is_draft && op.status !== 'cancelled' ? (
                      <button
                        type="button"
                        className="btn-compact inline-flex items-center gap-1"
                        onClick={() => void copyShareLink(op)}
                      >
                        <Share2 size={15} aria-hidden />
                        Copy share link
                      </button>
                    ) : null}
                    {canManage && op.is_draft ? (
                      <>
                        <button
                          type="button"
                          className="btn-primary text-sm"
                          disabled={busyId === op.id}
                          onClick={() => void handlePublishDraft(op)}
                        >
                          Publish
                        </button>
                        <button
                          type="button"
                          className="btn-compact inline-flex items-center gap-1"
                          disabled={busyId === op.id}
                          onClick={() => void handleDeleteDraft(op)}
                        >
                          <Trash2 size={15} aria-hidden />
                          Delete draft
                        </button>
                      </>
                    ) : null}
                    {canManage && !op.is_draft && (op.status === 'open' || op.status === 'full') ? (
                      <button
                        type="button"
                        className="btn-compact text-red-700"
                        disabled={busyId === op.id}
                        onClick={() => {
                          setCancellingId(cancellingId === op.id ? null : op.id)
                          setCancelReason('')
                        }}
                      >
                        Cancel session
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>

              {canManage && cancellingId === op.id ? (
                <div className="rounded-[10px] border border-red-200 bg-red-50/50 p-3 space-y-2">
                  <p className="text-body font-semibold text-ink">
                    Cancel &ldquo;{op.title}&rdquo;?
                  </p>
                  <p className="text-body text-muted">
                    This frees all reserved courts and notifies players.
                    {hasPaidEntries ? ' Sent or confirmed payments will be flagged for manual refund.' : ''}
                  </p>
                  <div>
                    <label className="label" htmlFor={`cancel-reason-${op.id}`}>Reason (optional)</label>
                    <input
                      id={`cancel-reason-${op.id}`}
                      className="input"
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      placeholder="e.g. Heavy rain, court maintenance"
                      maxLength={300}
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-primary bg-red-700!"
                      disabled={busyId === op.id}
                      onClick={() => void handleCancelSession(op)}
                    >
                      Confirm cancellation
                    </button>
                    <button type="button" className="btn-compact" onClick={() => setCancellingId(null)}>
                      Keep session
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Pending payments to confirm (staff, admin, superadmin) */}
              {pendingPayments.length > 0 ? (
                <div className="rounded-[10px] border border-amber-200 bg-amber-50/60 p-3 space-y-2">
                  <p className="text-subtitle font-semibold text-ink">
                    Payments to confirm ({pendingPayments.length})
                  </p>
                  <ul className="space-y-2">
                    {pendingPayments.map((s) => (
                      <li key={s.id} className="rounded-[8px] border border-line bg-white p-2.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-body">
                            <span className="font-semibold text-ink">{s.member?.full_name ?? s.member_id}</span>
                            <span className="text-muted"> · {peso(s.fee_amount ?? op.fee)} · Ref </span>
                            <span className="font-mono font-medium text-ink">{s.payment_reference ?? '—'}</span>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className="btn-primary text-sm inline-flex items-center gap-1"
                              disabled={busyId === s.id}
                              onClick={() => void handleConfirmPayment(s.id)}
                            >
                              <CheckCircle2 size={15} aria-hidden />
                              Payment received
                            </button>
                            <button
                              type="button"
                              className="btn-compact text-sm inline-flex items-center gap-1"
                              disabled={busyId === s.id}
                              onClick={() => {
                                setRejectingSignupId(rejectingSignupId === s.id ? null : s.id)
                                setRejectReason('')
                              }}
                            >
                              <XCircle size={15} aria-hidden />
                              Not received
                            </button>
                          </div>
                        </div>
                        {rejectingSignupId === s.id ? (
                          <div className="flex flex-wrap items-end gap-2 pt-1">
                            <div className="flex-1 min-w-[200px]">
                              <label className="label" htmlFor={`reject-reason-${s.id}`}>Reason sent to player</label>
                              <input
                                id={`reject-reason-${s.id}`}
                                className="input"
                                value={rejectReason}
                                onChange={(e) => setRejectReason(e.target.value)}
                                placeholder="e.g. No payment with this reference"
                                maxLength={200}
                              />
                            </div>
                            <button
                              type="button"
                              className="btn-compact text-red-700"
                              disabled={busyId === s.id}
                              onClick={() => void handleRejectPayment(s.id)}
                            >
                              Send rejection
                            </button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* Flagged manual refunds (cancelled or left paid entries) */}
              {flaggedRefunds.length > 0 ? (
                <div className="rounded-[10px] border border-red-200 bg-red-50/50 p-3 space-y-2">
                  <p className="text-subtitle font-semibold text-red-800">
                    Manual refund required ({flaggedRefunds.length})
                  </p>
                  <ul className="space-y-1.5">
                    {flaggedRefunds.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 text-body">
                        <span>
                          <strong>{s.member?.full_name ?? s.member_id}</strong> · {peso(s.fee_amount ?? op.fee)}
                          {s.payment_reference ? ` · Ref ${s.payment_reference}` : ''}
                        </span>
                        {canManage ? (
                          <button
                            type="button"
                            className="btn-compact text-sm"
                            disabled={busyId === s.id}
                            onClick={() => void handleMarkRefunded(s.id)}
                          >
                            Mark refunded
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {activeSignups.length > 0 ? (
                <ul className="mt-2 grid gap-x-4 gap-y-1 border-t border-line pt-2 sm:grid-cols-2 lg:grid-cols-3">
                  {activeSignups.map((s) => (
                    <li key={s.id} className="text-body text-ink">
                      {s.member?.full_name ?? s.member_id}{' '}
                      <span className="text-muted">· {signupStatusLabel(s)}</span>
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
        subtitle={canManage ? 'Create & manage drop-ins' : 'View drop-ins & confirm payments'}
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
