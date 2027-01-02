import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Check,
  ChevronLeft,
  Plus,
  ShieldCheck,
  Trophy,
} from 'lucide-react'
import { BackButton } from '../components/BackButton'
import { CreateTournamentModal } from '../components/CreateTournamentModal'
import { LiveScorekeeperModal } from '../components/LiveScorekeeperModal'
import { PublicFrame } from '../components/PublicFrame'
import { ShareLinkButton } from '../components/ShareLinkButton'
import { AppHeader, AppShell, LoadingBlock, SignOutButton, Toast } from '../components/Shell'
import { SkeletonCard, SkeletonLine } from '../components/Skeleton'
import { TournamentAdminControls } from '../components/TournamentAdminControls'
import {
  StaffRegistrationQueueCard,
  TournamentRegistrationBanner,
} from '../components/TournamentRegistrationPanel'
import {
  isQueueLikeFormat,
  isStructuredTeamFormat,
  myRegistrationStatusClass,
  myRegistrationStatusLabel,
  TOURNAMENT_FORMAT_LABEL,
} from '../lib/tournamentFormats'
import {
  ScoreTournamentMatchModal,
  TournamentEventListCard,
  TournamentListCard,
  TournamentLiveView,
} from '../components/TournamentView'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { setPlatformScopeClubId } from '../lib/clubContext'
import { useClubLiveRefresh } from '../lib/livePulse'
import { tournamentShareUrl } from '../lib/shareLink'
import { DEFAULT_CLUB_SLUG } from '../lib/tenant'
import { fmtDateTime } from '../types'
import type {
  Court,
  CreateTournamentEventInput,
  CreateTournamentInput,
  Member,
  MyTournamentRegistration,
  PublicClub,
  PublicTournamentEventSummary,
  PublicTournamentFilter,
  PublicTournamentSummary,
  ScoreTournamentMatchInput,
  TournamentCategorySummary,
  TournamentDetail,
  TournamentEventDetail,
  TournamentEventSummary,
  TournamentFormat,
  TournamentMatch,
  TournamentMatchFormat,
  TournamentRegistration,
  TournamentScorerStaff,
  TournamentStatus,
  TournamentSummary,
  TournamentTeamMode,
  PlatformClub,
} from '../types'

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message : fallback
}

function eventStatusBadge(status: TournamentStatus): { label: string; className: string } {
  if (status === 'live') return { label: 'Live', className: 'pill-ok' }
  if (status === 'setup') return { label: 'Setup', className: 'pill-brand' }
  if (status === 'completed') return { label: 'Finished', className: 'bg-slate-200 text-slate-800' }
  return { label: 'Cancelled', className: 'pill-warn' }
}

function TournamentsListLoading() {
  return (
    <div className="space-y-3" aria-label="Loading tournaments…">
      {[0, 1].map((key) => (
        <SkeletonCard key={key}>
          <SkeletonLine size="title" className="w-2/3" />
          <SkeletonLine className="w-1/2" />
          <SkeletonLine className="w-3/5" />
        </SkeletonCard>
      ))}
    </div>
  )
}

const PUBLIC_FILTERS: { value: PublicTournamentFilter, label: string }[] = [
  { value: null, label: 'All' },
  { value: 'live', label: 'Live now' },
  { value: 'setup', label: 'Coming up' },
  { value: 'completed', label: 'Finished' },
]

const PUBLIC_SECTIONS: { status: TournamentSummary['status'], heading: string }[] = [
  { status: 'live', heading: 'Live now' },
  { status: 'setup', heading: 'Coming up' },
  { status: 'completed', heading: 'Finished' },
]

/** Tournaments from every club, each card naming the club it is played at. Open to visitors. */
export function PublicTournamentsPage() {
  const [filter, setFilter] = useState<PublicTournamentFilter>(null)
  const [cityFilter, setCityFilter] = useState('')
  const [formatFilter, setFormatFilter] = useState('')
  const [priceFilter, setPriceFilter] = useState('')
  const [tournaments, setTournaments] = useState<PublicTournamentSummary[]>([])
  const [events, setEvents] = useState<PublicTournamentEventSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const latestRequest = useRef(0)

  const load = useCallback(async (quiet = false) => {
    const req = ++latestRequest.current
    if (!quiet) setLoading(true)
    setError(null)
    try {
      const [rows, eventRows] = await Promise.all([
        typeof api.listPublicTournaments === 'function' ? api.listPublicTournaments(filter, 60) : Promise.resolve([]),
        typeof api.listPublicTournamentEvents === 'function' ? api.listPublicTournamentEvents(filter, 30) : Promise.resolve([]),
      ])
      if (req !== latestRequest.current) return
      setTournaments(rows ?? [])
      setEvents(eventRows ?? [])
    } catch (cause) {
      if (req === latestRequest.current) setError(errorMessage(cause, 'Could not load tournaments.'))
    } finally {
      if (req === latestRequest.current) setLoading(false)
    }
  }, [filter])

  useEffect(() => {
    void load(false)
  }, [load])

  const clubSlugs = useMemo(
    () => [...new Set([...tournaments.map((t) => t.club.slug), ...events.map((e) => e.club.slug)])].sort(),
    [tournaments, events],
  )
  useClubLiveRefresh(['public-tournaments', ...clubSlugs], () => {
    void load(true)
  }, 30000)

  const cities = useMemo(() => {
    const set = new Set<string>()
    for (const t of tournaments) if (t.club.city) set.add(t.club.city)
    for (const e of events) if (e.club.city) set.add(e.club.city)
    return [...set].sort()
  }, [tournaments, events])

  const eventIds = useMemo(() => new Set(events.map((e) => e.id)), [events])
  const standaloneTournaments = useMemo(
    () => tournaments.filter((t) => {
      if (t.event_id && eventIds.has(t.event_id)) return false
      if (cityFilter && (t.club.city ?? '').toLowerCase() !== cityFilter.toLowerCase()) return false
      if (formatFilter && t.format !== formatFilter) return false
      const fee = Number(t.entry_fee_php ?? 0) + Number(t.platform_fee_php ?? 0)
      if (priceFilter === 'free' && fee > 0) return false
      if (priceFilter && priceFilter !== 'free' && fee > Number(priceFilter)) return false
      return true
    }),
    [tournaments, eventIds, cityFilter, formatFilter, priceFilter],
  )
  const filteredEvents = useMemo(
    () => events.filter((e) => !cityFilter || (e.club.city ?? '').toLowerCase() === cityFilter.toLowerCase()),
    [events, cityFilter],
  )

  const sections = PUBLIC_SECTIONS
    .map((section) => ({
      ...section,
      events: formatFilter || priceFilter ? [] : filteredEvents.filter((e) => e.status === section.status),
      rows: standaloneTournaments.filter((t) => t.status === section.status),
    }))
    .filter((section) => section.events.length > 0 || section.rows.length > 0)
  const emptyText = filter === 'live'
    ? 'No tournament is being played right now.'
    : filter === 'setup'
      ? 'No tournament is coming up yet.'
      : filter === 'completed'
        ? 'No tournament has finished yet.'
        : 'No club has listed a tournament yet.'

  return (
    <PublicFrame title="Tournaments" subtitle="Brackets and queue mixers at every club">
      <div className="space-y-4">
        <div role="group" aria-label="Show tournaments" className="segmented">
          {PUBLIC_FILTERS.map((option) => (
            <button
              key={option.label}
              type="button"
              aria-pressed={filter === option.value}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <select aria-label="Filter tournaments by city" className="input" value={cityFilter} onChange={(e) => setCityFilter(e.target.value)}>
            <option value="">All cities</option>
            {cities.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select aria-label="Filter tournaments by format" className="input" value={formatFilter} onChange={(e) => setFormatFilter(e.target.value)}>
            <option value="">All formats</option>
            {Object.entries(TOURNAMENT_FORMAT_LABEL).map(([val, label]) => (
              <option key={val} value={val}>{label}</option>
            ))}
          </select>
          <select aria-label="Filter tournaments by entry fee" className="input" value={priceFilter} onChange={(e) => setPriceFilter(e.target.value)}>
            <option value="">Any entry fee</option>
            <option value="free">Free only</option>
            <option value="300">Up to ₱300</option>
            <option value="500">Up to ₱500</option>
            <option value="1000">Up to ₱1,000</option>
          </select>
        </div>

        {loading && tournaments.length === 0 && events.length === 0 ? (
          <TournamentsListLoading />
        ) : error ? (
          <section role="alert" className="notice notice-error space-y-3">
            <p className="text-subtitle font-semibold">{error}</p>
            <button type="button" onClick={() => void load(false)} className="btn-secondary">
              Try again
            </button>
          </section>
        ) : sections.length === 0 ? (
          <section className="card p-4 text-center space-y-3">
            <p className="text-subtitle font-semibold text-ink">{emptyText}</p>
            <p className="text-body text-muted">Clubs add their tournaments here. You can also look up a club and its courts.</p>
            <Link to="/clubs" className="btn-secondary">See all clubs</Link>
          </section>
        ) : (
          sections.map((section) => (
            <section key={section.status} aria-labelledby={`tournaments-${section.status}`} className="space-y-3">
              <h2 id={`tournaments-${section.status}`} className="text-heading-3 font-semibold text-ink">
                {section.heading}
              </h2>
              {section.events.map((ev) => (
                <TournamentEventListCard
                  key={ev.id}
                  event={ev}
                  club={ev.club}
                  to={`/clubs/${ev.club.slug}/events/${ev.id}`}
                />
              ))}
              {section.rows.map((t) => (
                <TournamentListCard
                  key={t.id}
                  tournament={t}
                  club={t.club}
                  to={`/clubs/${t.club.slug}/tournaments/${t.id}`}
                />
              ))}
            </section>
          ))
        )}
      </div>
    </PublicFrame>
  )
}

export function PublicClubTournamentsPage() {
  const { slug = '' } = useParams()
  const [club, setClub] = useState<PublicClub | null | undefined>(undefined)
  const [tournaments, setTournaments] = useState<TournamentSummary[]>([])
  const [events, setEvents] = useState<TournamentEventSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const latestRequest = useRef(0)

  const load = useCallback(async (quiet = false) => {
    if (!slug) return
    const req = ++latestRequest.current
    if (!quiet) setLoading(true)
    setError(null)
    try {
      const foundClub = typeof api.publicClub === 'function' ? await api.publicClub(slug) : null
      if (req !== latestRequest.current) return
      setClub(foundClub)
      if (!foundClub) {
        setTournaments([])
        setEvents([])
        return
      }
      const [rows, eventRows] = await Promise.all([
        typeof api.listPublicClubTournaments === 'function'
          ? api.listPublicClubTournaments(slug, 20)
          : Promise.resolve([]),
        typeof api.listPublicClubTournamentEvents === 'function'
          ? api.listPublicClubTournamentEvents(slug, 20)
          : Promise.resolve([]),
      ])
      if (req !== latestRequest.current) return
      setTournaments(rows ?? [])
      setEvents(eventRows ?? [])
    } catch (cause) {
      if (req === latestRequest.current) {
        setError(errorMessage(cause, 'Could not load club tournaments.'))
      }
    } finally {
      if (req === latestRequest.current) setLoading(false)
    }
  }, [slug])

  useEffect(() => {
    void load(false)
  }, [load])

  useClubLiveRefresh([club?.id, slug], () => {
    void load(true)
  }, 15000)

  const eventIds = useMemo(() => new Set(events.map((e) => e.id)), [events])
  const standaloneTournaments = useMemo(
    () => tournaments.filter((t) => !t.event_id || !eventIds.has(t.event_id)),
    [tournaments, eventIds],
  )

  const back = (
    <Link to={`/clubs/${slug}`} className="text-link -ml-1 inline-flex min-h-12 items-center gap-1 text-subtitle">
      <ChevronLeft size={18} aria-hidden /> Back to club
    </Link>
  )

  if (club === null) {
    return (
      <PublicFrame
        title="Tournaments not available"
        back={<Link to="/clubs" className="text-link -ml-1 inline-flex min-h-12 items-center gap-1 text-subtitle"><ChevronLeft size={18} aria-hidden /> All clubs</Link>}
      >
        <p className="text-subtitle text-muted">Check the link, or pick another club from the list.</p>
        <Link to="/clubs" className="btn-secondary">See all clubs</Link>
      </PublicFrame>
    )
  }

  return (
    <PublicFrame
      title={club ? `${club.name} tournaments` : 'Club tournaments'}
      subtitle="Live brackets, events, and queue mixers"
      back={back}
    >
      <div className="space-y-4">
        <Link
          to={`/clubs/${slug}/leaderboard`}
          className="btn-compact"
        >
          <Trophy size={18} aria-hidden />
          Club leaderboard
        </Link>

        {loading && tournaments.length === 0 && events.length === 0 ? (
          <TournamentsListLoading />
        ) : error ? (
          <section role="alert" className="notice notice-error space-y-3">
            <p className="text-subtitle font-semibold">{error}</p>
            <button type="button" onClick={() => void load(false)} className="btn-secondary">
              Try again
            </button>
          </section>
        ) : events.length === 0 && standaloneTournaments.length === 0 ? (
          <section className="card p-4 text-center space-y-2">
            <p className="text-subtitle font-semibold text-ink">No tournaments listed yet</p>
            <p className="text-body text-muted">
              Upcoming brackets and queue mixers appear here once created by the club.
            </p>
          </section>
        ) : (
          <div className="space-y-3">
            {events.map((ev) => (
              <TournamentEventListCard
                key={ev.id}
                event={ev}
                to={`/clubs/${slug}/events/${ev.id}`}
              />
            ))}
            {standaloneTournaments.map((t) => (
              <TournamentListCard
                key={t.id}
                tournament={t}
                to={`/clubs/${slug}/tournaments/${t.id}`}
              />
            ))}
          </div>
        )}
      </div>
    </PublicFrame>
  )
}

export function PublicTournamentDetailPage() {
  const { slug = '', tournamentId = '' } = useParams()
  const { user } = useAuth()
  const [club, setClub] = useState<PublicClub | null | undefined>(undefined)
  const [detail, setDetail] = useState<TournamentDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const latestRequest = useRef(0)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const load = useCallback(async (quiet = false) => {
    if (!slug || !tournamentId) return
    const req = ++latestRequest.current
    if (!quiet) setLoading(true)
    setError(null)
    try {
      const foundClub = typeof api.publicClub === 'function' ? await api.publicClub(slug) : null
      if (req !== latestRequest.current) return
      setClub(foundClub)
      if (!foundClub) {
        setDetail(null)
        return
      }
      const next = typeof api.publicTournament === 'function'
        ? await api.publicTournament(slug, tournamentId)
        : null
      if (req !== latestRequest.current) return
      setDetail(next)
    } catch (cause) {
      if (req === latestRequest.current) {
        setError(errorMessage(cause, 'Could not load tournament.'))
      }
    } finally {
      if (req === latestRequest.current) setLoading(false)
    }
  }, [slug, tournamentId])

  useEffect(() => {
    void load(false)
  }, [load, user?.id])

  useClubLiveRefresh([club?.id, slug], () => {
    void load(true)
  }, 12000)

  const back = (
    <Link to={`/clubs/${slug}/tournaments`} className="text-link -ml-1 inline-flex min-h-12 items-center gap-1 text-subtitle">
      <ChevronLeft size={18} aria-hidden /> All tournaments
    </Link>
  )

  return (
    <PublicFrame
      title={detail?.tournament.title ?? (club ? `${club.name} tournament` : 'Tournament')}
      subtitle={club ? `${club.name} · Live updates` : undefined}
      back={back}
    >
      <div className="space-y-4">
        {detail?.event ? (
          <Link
            to={`/clubs/${slug}/events/${detail.event.id}`}
            className="card flex items-center justify-between gap-2 p-3 text-body font-semibold text-brand-800"
          >
            <span>Part of {detail.event.title} · View all divisions</span>
          </Link>
        ) : null}
        {detail && detail.tournament.is_published !== false ? (
          <ShareLinkButton
            compact
            url={tournamentShareUrl(slug, detail.tournament.id)}
            title={detail.tournament.title}
            text={`Join ${detail.tournament.title} at ${club?.name ?? 'our club'}`}
          />
        ) : null}
        {detail ? (
          <TournamentRegistrationBanner
            detail={detail}
            clubSlug={slug}
            user={user}
            isPublicView
            onUpdated={() => load(true)}
            onToast={setToast}
          />
        ) : null}
        <TournamentLiveView
          detail={detail}
          loading={loading}
          error={error}
          onRetry={() => void load(false)}
        />
      </div>
      <Toast message={toast} />
    </PublicFrame>
  )
}

export function ClubTournamentsListScreen({
  role,
  platformClubId,
  platformClubSlug,
  platformClubName,
  embedded = false,
}: {
  role: 'member' | 'staff' | 'admin'
  platformClubId?: string
  platformClubSlug?: string
  platformClubName?: string
  embedded?: boolean
}) {
  const { activeClub } = useAuth()
  const nav = useNavigate()
  const [tournaments, setTournaments] = useState<TournamentSummary[]>([])
  const [events, setEvents] = useState<TournamentEventSummary[]>([])
  const [myRegistrations, setMyRegistrations] = useState<MyTournamentRegistration[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const latestRequest = useRef(0)

  if (platformClubId) setPlatformScopeClubId(platformClubId)

  useEffect(() => {
    if (!platformClubId) return
    setPlatformScopeClubId(platformClubId)
    return () => {
      setPlatformScopeClubId(null)
    }
  }, [platformClubId])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const load = useCallback(async (quiet = false) => {
    const req = ++latestRequest.current
    if (!quiet) setLoading(true)
    setError(null)
    try {
      if (platformClubId) setPlatformScopeClubId(platformClubId)
      const [rows, eventRows, myRegs] = await Promise.all([
        typeof api.listClubTournaments === 'function' ? api.listClubTournaments(50) : Promise.resolve([]),
        typeof api.listClubTournamentEvents === 'function' ? api.listClubTournamentEvents(50) : Promise.resolve([]),
        !platformClubId && role === 'member' && typeof api.myTournamentRegistrations === 'function'
          ? api.myTournamentRegistrations()
          : Promise.resolve([] as MyTournamentRegistration[]),
      ])
      if (req !== latestRequest.current) return
      setTournaments(rows)
      setEvents(eventRows)
      setMyRegistrations(myRegs)
    } catch (cause) {
      if (req === latestRequest.current) {
        setError(errorMessage(cause, 'Could not load club tournaments.'))
      }
    } finally {
      if (req === latestRequest.current) setLoading(false)
    }
  }, [platformClubId, role])

  useEffect(() => {
    void load(false)
  }, [load])

  useClubLiveRefresh([activeClub?.club_id, activeClub?.slug, platformClubId, platformClubSlug], () => {
    void load(true)
  }, 15000)

  const clubSlug = platformClubSlug ?? activeClub?.slug ?? DEFAULT_CLUB_SLUG
  const routePrefix = platformClubId ? '/superadmin' : `/${role}`
  const clubQuery = platformClubId ? `?club=${encodeURIComponent(platformClubId)}` : ''
  const eventIds = useMemo(() => new Set(events.map((e) => e.id)), [events])
  const standaloneTournaments = useMemo(
    () => tournaments.filter((t) => !t.event_id || !eventIds.has(t.event_id)),
    [tournaments, eventIds],
  )

  async function handleCreate(input: CreateTournamentInput) {
    if (platformClubId) setPlatformScopeClubId(platformClubId)
    const created = await api.createTournament(input, clubSlug)
    setToast('Tournament created.')
    nav(`${routePrefix}/tournaments/${created.tournament.id}${clubQuery}`)
  }

  async function handleCreateEvent(input: CreateTournamentEventInput) {
    if (typeof api.createTournamentEvent !== 'function') return
    if (platformClubId) setPlatformScopeClubId(platformClubId)
    const created = await api.createTournamentEvent(input, clubSlug)
    setToast('Event created.')
    nav(`${routePrefix}/events/${created.event.id}${clubQuery}`)
  }

  const content = (
    <>
      <div className="action-row">
        {role === 'admin' ? (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="btn-primary"
          >
            <Plus size={18} aria-hidden />
            New tournament
          </button>
        ) : null}
        <Link
          to={platformClubId ? `/superadmin/leaderboard?club=${encodeURIComponent(platformClubId)}` : `/${role}/leaderboard`}
          className="btn-compact"
        >
          <Trophy size={18} aria-hidden />
          Leaderboard
        </Link>
      </div>

      {!platformClubId && role === 'member' && myRegistrations.length > 0 ? (
          <section className="card p-4 space-y-2.5" aria-labelledby="my-tournament-regs-heading">
            <h2 id="my-tournament-regs-heading" className="text-subtitle font-semibold text-ink">
              My registrations
            </h2>
            <div className="divide-y divide-line">
              {myRegistrations.map((reg) => {
                const sameClub = reg.club_id === activeClub?.club_id
                const to = sameClub
                  ? (reg.event_id
                      ? `/member/events/${reg.event_id}?division=${reg.tournament_id}`
                      : `/member/tournaments/${reg.tournament_id}`)
                  : (reg.event_id
                      ? `/clubs/${reg.club_slug}/events/${reg.event_id}?division=${reg.tournament_id}`
                      : `/clubs/${reg.club_slug}/tournaments/${reg.tournament_id}`)
                const title = reg.division_label
                  ? `${reg.event_title ? `${reg.event_title} · ` : ''}${reg.division_label}`
                  : reg.tournament_title
                return (
                  <Link
                    key={reg.id}
                    to={to}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5 min-h-12"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-subtitle font-semibold text-ink truncate">{title}</p>
                      <p className="text-body text-muted">
                        {!sameClub ? `${reg.club_name} · ` : ''}
                        {reg.team_name ? `${reg.team_name}` : reg.partner_name ? `with ${reg.partner_name}` : ''}
                        {reg.status === 'pending_partner' && reg.invite_code ? ` · Code: ${reg.invite_code}` : ''}
                      </p>
                    </div>
                    <span className={`pill shrink-0 ${myRegistrationStatusClass(reg)}`}>
                      {myRegistrationStatusLabel(reg)}
                    </span>
                  </Link>
                )
              })}
            </div>
          </section>
        ) : null}

        {loading && tournaments.length === 0 && events.length === 0 ? (
          <TournamentsListLoading />
        ) : error ? (
          <section role="alert" className="notice notice-error space-y-3">
            <p className="text-subtitle font-semibold">{error}</p>
            <button type="button" onClick={() => void load(false)} className="btn-secondary">
              Try again
            </button>
          </section>
        ) : events.length === 0 && standaloneTournaments.length === 0 ? (
          <section className="card p-4 text-center space-y-2">
            <p className="text-subtitle font-semibold text-ink">No tournaments yet</p>
            <p className="text-body text-muted">
              {role === 'admin'
                ? 'Tap New tournament above to set up a bracket, event, or queue mixer.'
                : 'Brackets and queue mixers created by your club appear here.'}
            </p>
          </section>
        ) : (
          <div className="space-y-3">
            {events.map((ev) => (
              <TournamentEventListCard
                key={ev.id}
                event={ev}
                to={`${routePrefix}/events/${ev.id}${clubQuery}`}
              />
            ))}
            {standaloneTournaments.map((t) => (
              <TournamentListCard
                key={t.id}
                tournament={t}
                to={`${routePrefix}/tournaments/${t.id}${clubQuery}`}
              />
            ))}
          </div>
        )}
    </>
  )

  const modalAndToast = (
    <>
      {role === 'admin' ? (
        <CreateTournamentModal
          open={createOpen}
          platformClubId={platformClubId}
          onClose={() => setCreateOpen(false)}
          onCreate={handleCreate}
          onCreateEvent={typeof api.createTournamentEvent === 'function' ? handleCreateEvent : undefined}
        />
      ) : null}
      <Toast message={toast} />
    </>
  )

  if (embedded) {
    return (
      <div className="space-y-4">
        {content}
        {modalAndToast}
      </div>
    )
  }

  return (
    <AppShell role={role}>
      <AppHeader
        title="Tournaments"
        subtitle={platformClubName ?? activeClub?.name ?? 'Club tournaments'}
        left={<BackButton />}
        right={<SignOutButton />}
      />
      <main className="safe-bottom px-4 pt-4 space-y-4">
        {content}
      </main>
      {modalAndToast}
    </AppShell>
  )
}

function TournamentScorersCard({
  scorers,
  busyKey,
  onToggle,
}: {
  scorers: TournamentScorerStaff[]
  busyKey: string | null
  onToggle: (staff: TournamentScorerStaff) => void
}) {
  return (
    <section className="card p-4 space-y-3" aria-labelledby="tournament-scorers-heading">
      <div className="flex items-start gap-2.5">
        <ShieldCheck size={20} className="shrink-0 text-brand-700 mt-0.5" aria-hidden />
        <div>
          <h2 id="tournament-scorers-heading" className="text-subtitle font-semibold text-ink">
            Tournament scorers
          </h2>
          <p className="text-body text-muted">
            Club admins and club-wide scorers can always score. Add extra staff just for this event if needed.
          </p>
        </div>
      </div>
      {scorers.length === 0 ? (
        <p className="text-body text-muted">No active staff accounts in this club yet.</p>
      ) : (
        <div className="divide-y divide-line">
          {scorers.map((staff) => (
            <div key={staff.user_id} className="list-row">
              <div className="flex-1 min-w-0">
                <p className="text-subtitle font-semibold text-ink">{staff.full_name}</p>
                <p className="text-body text-muted break-words">{staff.email}</p>
              </div>
              {staff.is_club_scorer ? (
                <span className="pill pill-ok shrink-0">Club-wide scorer</span>
              ) : (
                <button
                  type="button"
                  disabled={Boolean(busyKey)}
                  aria-busy={busyKey === `scorer-${staff.user_id}`}
                  onClick={() => onToggle(staff)}
                  className="btn-compact shrink-0 max-w-[50%]!"
                >
                  {staff.can_score ? 'Can score — remove' : 'Allow scoring'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function ClubTournamentDetailScreen({
  role,
  platformClubId,
  platformClubSlug,
  platformClubName,
}: {
  role: 'member' | 'staff' | 'admin'
  platformClubId?: string
  platformClubSlug?: string
  platformClubName?: string
}) {
  const { tournamentId = '' } = useParams()
  const nav = useNavigate()
  const { user, activeClub } = useAuth()
  const [detail, setDetail] = useState<TournamentDetail | null>(null)
  const [registrations, setRegistrations] = useState<TournamentRegistration[]>([])
  const [courts, setCourts] = useState<Court[]>([])
  const [roster, setRoster] = useState<Member[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [scorerBusy, setScorerBusy] = useState<string | null>(null)
  const [scorerError, setScorerError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [scoringMatch, setScoringMatch] = useState<TournamentMatch | null>(null)
  const [liveScoreMatchId, setLiveScoreMatchId] = useState<string | null>(null)
  const latestRequest = useRef(0)

  if (platformClubId) setPlatformScopeClubId(platformClubId)

  useEffect(() => {
    if (!platformClubId) return
    setPlatformScopeClubId(platformClubId)
    return () => {
      setPlatformScopeClubId(null)
    }
  }, [platformClubId])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const load = useCallback(async (quiet = false) => {
    if (!tournamentId) return
    const req = ++latestRequest.current
    if (!quiet) setLoading(true)
    setError(null)
    try {
      if (platformClubId) setPlatformScopeClubId(platformClubId)
      const [nextDetail, courtList, memberList, regList] = await Promise.all([
        api.clubTournament(tournamentId),
        platformClubId
          ? (typeof api.platformOpenPlayOptions === 'function'
              ? api.platformOpenPlayOptions(platformClubId).then((r) => r.courts)
              : Promise.resolve([] as Court[]))
          : ((role === 'staff' || role === 'admin') && typeof api.listCourts === 'function'
              ? api.listCourts()
              : Promise.resolve([] as Court[])),
        platformClubId
          ? (typeof api.platformTournamentRoster === 'function'
              ? api.platformTournamentRoster(platformClubId)
              : Promise.resolve([] as Member[]))
          : (role === 'admin' && typeof api.memberRoster === 'function'
              ? api.memberRoster()
              : Promise.resolve([] as Member[])),
        (role === 'staff' || role === 'admin') && typeof api.listTournamentRegistrations === 'function'
          ? api.listTournamentRegistrations(tournamentId)
          : Promise.resolve(null),
      ])
      if (req !== latestRequest.current) return
      setDetail(nextDetail)
      setCourts(courtList)
      setRoster(memberList)
      setRegistrations(regList ?? nextDetail.registrations ?? [])
    } catch (cause) {
      if (req === latestRequest.current) {
        setError(errorMessage(cause, 'Could not load tournament.'))
      }
    } finally {
      if (req === latestRequest.current) setLoading(false)
    }
  }, [platformClubId, tournamentId, role])

  useEffect(() => {
    void load(false)
  }, [load])

  useClubLiveRefresh([activeClub?.club_id, activeClub?.slug, platformClubId, platformClubSlug], () => {
    void load(true)
  }, 12000)

  const clubSlug = platformClubSlug ?? activeClub?.slug ?? detail?.club?.slug ?? DEFAULT_CLUB_SLUG
  const routePrefix = platformClubId ? '/superadmin' : `/${role}`

  const scopedCourts = useMemo(() => {
    const venueId = detail?.tournament.venue_id
    if (!venueId) return courts
    const matching = courts.filter((c) => !c.venue_id || c.venue_id === venueId)
    return matching.length > 0 ? matching : courts
  }, [courts, detail?.tournament.venue_id])

  async function toggleTournamentScorer(staff: TournamentScorerStaff) {
    if (!detail || staff.is_club_scorer || scorerBusy) return
    setScorerBusy(`scorer-${staff.user_id}`)
    setScorerError(null)
    try {
      await api.setTournamentScorer(detail.tournament.id, staff.user_id, !staff.can_score, clubSlug)
      setToast(!staff.can_score ? `${staff.full_name} can score this tournament.` : `Removed tournament scoring for ${staff.full_name}.`)
      await load(true)
    } catch (cause) {
      setScorerError(errorMessage(cause, 'Could not update scorer access.'))
    } finally {
      setScorerBusy(null)
    }
  }

  async function handleDrawQueue(courtId: string | null) {
    if (!detail) return
    const updated = await api.drawTournamentQueueMatch(detail.tournament.id, courtId, clubSlug)
    setDetail(updated)
    setToast('Next random match ready.')
  }

  async function handleAssignCourt(matchId: string, courtId: string | null) {
    if (!detail) return
    const updated = await api.assignTournamentMatchCourt(detail.tournament.id, matchId, courtId, clubSlug)
    setDetail(updated)
    setToast('Court updated.')
  }

  async function handleCancelQueueMatch(matchId: string) {
    if (!detail) return
    const updated = await api.cancelTournamentQueueMatch(detail.tournament.id, matchId, clubSlug)
    setDetail(updated)
    setToast('Queue match cancelled.')
  }

  async function handleUndoResult(matchId: string) {
    if (!detail) return
    const updated = await api.undoTournamentMatch(detail.tournament.id, matchId, undefined, clubSlug)
    setDetail(updated)
    setToast('Result undone. The match can be scored again.')
  }

  async function handleScoreMatch(input: ScoreTournamentMatchInput) {
    const updated = await api.scoreTournamentMatch(input, clubSlug)
    setDetail(updated)
    setToast('Match score saved!')
  }

  const tournament = detail?.tournament
  const canManage = role === 'admin' && Boolean(detail?.can_manage ?? true)
  const activeLiveMatch = useMemo(
    () => (liveScoreMatchId ? detail?.matches.find((m) => m.id === liveScoreMatchId) ?? null : null),
    [detail?.matches, liveScoreMatchId],
  )

  return (
    <AppShell role={platformClubId ? 'superadmin' : role}>
      <AppHeader
        title={tournament?.title ?? 'Tournament'}
        subtitle={platformClubName ?? activeClub?.name ?? detail?.club?.name ?? 'Tournament'}
        left={
          <BackButton
            onClick={platformClubId ? () => nav(`/superadmin/tournaments?club=${encodeURIComponent(platformClubId)}`) : undefined}
          />
        }
        right={<SignOutButton />}
      />
      <main className="safe-bottom px-4 pt-4 space-y-4">
        {detail?.event ? (
          <Link
            to={`${routePrefix}/events/${detail.event.id}?${platformClubId ? `club=${encodeURIComponent(platformClubId)}&` : ''}division=${detail.tournament.id}`}
            className="card flex items-center justify-between gap-2 p-3 text-body font-semibold text-brand-800"
          >
            <span>Part of {detail.event.title} · View all divisions</span>
          </Link>
        ) : null}

        {detail && clubSlug && detail.tournament.is_published !== false ? (
          <ShareLinkButton
            compact
            url={tournamentShareUrl(clubSlug, detail.tournament.id)}
            title={detail.tournament.title}
            text={`Join ${detail.tournament.title}`}
          />
        ) : null}

        {canManage && detail ? (
          <TournamentAdminControls
            detail={detail}
            roster={roster}
            clubSlug={clubSlug}
            onDetailChange={(updated) => {
              setDetail(updated)
              if (updated.registrations) setRegistrations(updated.registrations)
            }}
            onToast={setToast}
          />
        ) : null}

        {role === 'member' && detail ? (
          <TournamentRegistrationBanner
            detail={detail}
            clubSlug={clubSlug}
            user={user}
            onUpdated={() => load(true)}
            onToast={setToast}
          />
        ) : null}

        {(role === 'staff' || role === 'admin') && detail ? (
          <StaffRegistrationQueueCard
            tournament={detail.tournament}
            registrations={registrations}
            clubSlug={clubSlug}
            onDecisionApplied={(updated) => {
              setDetail(updated)
              setRegistrations(updated.registrations ?? [])
            }}
            onToast={setToast}
          />
        ) : null}

        {role === 'staff' && detail && !detail.can_score && detail.tournament.status === 'live' ? (
          <section className="notice text-body text-slate-700" role="note">
            View only. Ask a club admin to assign you as a scorer for this tournament.
          </section>
        ) : null}

        <TournamentLiveView
          detail={detail ? { ...detail, can_score: (role === 'staff' || role === 'admin') && Boolean(detail.can_score) } : null}
          loading={loading}
          error={error}
          courts={scopedCourts}
          onRetry={() => void load(false)}
          onScoreMatch={role === 'staff' || role === 'admin' ? setScoringMatch : undefined}
          onLiveScoreMatch={(role === 'staff' || role === 'admin') && detail?.can_score && typeof api.startLiveMatch === 'function' ? (m) => setLiveScoreMatchId(m.id) : undefined}
          onDrawQueueMatch={(role === 'staff' || role === 'admin') && detail?.can_score ? handleDrawQueue : undefined}
          onAssignCourt={(role === 'staff' || role === 'admin') && detail?.can_score ? handleAssignCourt : undefined}
          onCancelQueueMatch={(role === 'staff' || role === 'admin') && detail?.can_score ? handleCancelQueueMatch : undefined}
          onUndoResult={(role === 'staff' || role === 'admin') && detail?.can_score ? handleUndoResult : undefined}
        />

        {canManage && detail && (detail.tournament.status === 'setup' || detail.tournament.status === 'live') ? (
          <>
            {scorerError ? (
              <p role="alert" className="text-body font-semibold text-red-700">{scorerError}</p>
            ) : null}
            <TournamentScorersCard
              scorers={detail.scorers ?? []}
              busyKey={scorerBusy}
              onToggle={(staff) => void toggleTournamentScorer(staff)}
            />
          </>
        ) : null}
      </main>

      {detail ? (
        <>
          <ScoreTournamentMatchModal
            open={Boolean(scoringMatch)}
            tournamentId={detail.tournament.id}
            match={scoringMatch}
            courts={scopedCourts}
            matchFormat={detail.tournament.match_format}
            onClose={() => setScoringMatch(null)}
            onSubmit={handleScoreMatch}
          />
          <LiveScorekeeperModal
            open={Boolean(activeLiveMatch)}
            tournamentId={detail.tournament.id}
            match={activeLiveMatch}
            courts={scopedCourts}
            teamSize={detail.tournament.team_size}
            matchFormat={detail.tournament.match_format}
            clubSlug={clubSlug}
            onClose={() => setLiveScoreMatchId(null)}
            onDetailChange={setDetail}
            onToast={setToast}
          />
        </>
      ) : null}
      <Toast message={toast} />
    </AppShell>
  )
}

function EventDivisionTabs({
  categories,
  divisions,
  activeId,
  onSelect,
}: {
  categories?: TournamentCategorySummary[]
  divisions: TournamentSummary[]
  activeId: string
  onSelect: (divisionId: string) => void
}) {
  const effectiveCategories = useMemo<TournamentCategorySummary[]>(() => {
    if (categories && categories.length > 0) return categories
    if (divisions.length === 0) return []
    return [
      {
        id: 'default',
        club_id: divisions[0].club_id,
        event_id: divisions[0].event_id ?? '',
        name: 'General',
        sort_order: 1,
        created_at: divisions[0].created_at,
        division_count: divisions.length,
        total_players: divisions.reduce((sum, d) => sum + d.player_count, 0),
        divisions,
      },
    ]
  }, [categories, divisions])

  const activeCategory = useMemo(() => {
    if (effectiveCategories.length === 0) return null
    return (
      effectiveCategories.find((cat) => cat.divisions.some((d) => d.id === activeId))
      ?? effectiveCategories[0]
    )
  }, [effectiveCategories, activeId])

  const showCategoryStrip =
    effectiveCategories.length > 1
    || (effectiveCategories.length === 1 && effectiveCategories[0].name.toLowerCase() !== 'general')

  const visibleDivisions = activeCategory ? activeCategory.divisions : divisions

  if (effectiveCategories.length === 0 && divisions.length === 0) return null

  return (
    <div className="space-y-2.5 w-full">
      {showCategoryStrip ? (
        <div className="space-y-1">
          <p className="text-caption font-semibold text-muted px-0.5">
            Categories ({effectiveCategories.length})
          </p>
          <div
            role="tablist"
            aria-label="Event categories"
            className="flex flex-wrap gap-2"
          >
            {effectiveCategories.map((cat) => {
              const selected = activeCategory?.id === cat.id
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    const firstDiv = cat.divisions[0]
                    if (firstDiv) onSelect(firstDiv.id)
                  }}
                  className={`control-feedback flex items-center gap-2 rounded-xl border px-3 py-2 min-h-11 text-left ${
                    selected
                      ? 'border-ink bg-ink text-white'
                      : 'border-line bg-white text-ink'
                  }`}
                >
                  <span className="text-body font-bold">{cat.name}</span>
                  <span className={`text-caption ${selected ? 'text-slate-200' : 'text-muted'}`}>
                    {cat.division_count} {cat.division_count === 1 ? 'div' : 'divs'} · {cat.total_players}p
                  </span>
                </button>
              )
            })}
          </div>
          {activeCategory?.description ? (
            <p className="text-caption text-muted px-0.5">{activeCategory.description}</p>
          ) : null}
        </div>
      ) : null}

      {visibleDivisions.length > 0 ? (
        <div className="space-y-1">
          {showCategoryStrip ? (
            <p className="text-caption font-semibold text-muted px-0.5">
              Divisions in {activeCategory?.name}
            </p>
          ) : null}
          <div
            role="tablist"
            aria-label="Event divisions"
            className="flex flex-wrap gap-2"
          >
            {visibleDivisions.map((div) => {
              const selected = div.id === activeId
              const status = eventStatusBadge(div.status)
              return (
                <button
                  key={div.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onSelect(div.id)}
                  className={`control-feedback flex items-center gap-2 rounded-xl border px-3 py-2 min-h-12 text-left ${
                    selected
                      ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700'
                      : 'border-line bg-white text-ink'
                  }`}
                >
                  <span className="text-subtitle font-semibold">{div.division_label ?? div.title}</span>
                  <span className={`pill ${status.className}`}>{status.label}</span>
                  <span className="text-caption text-muted">{div.player_count}p</span>
                  {div.champion_label ? (
                    <span className="pill bg-amber-100 text-amber-900 inline-flex items-center gap-1"><Trophy size={12} aria-hidden />{div.champion_label}</span>
                  ) : null}
                </button>
              )
            })}
          </div>
        </div>
      ) : (
        <p className="text-body text-muted">No divisions in this category yet.</p>
      )}
    </div>
  )
}

export function PublicTournamentEventDetailPage() {
  const { slug = '', eventId = '' } = useParams()
  const { user } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const [club, setClub] = useState<PublicClub | null | undefined>(undefined)
  const [eventDetail, setEventDetail] = useState<TournamentEventDetail | null>(null)
  const [divisionDetail, setDivisionDetail] = useState<TournamentDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [divisionLoading, setDivisionLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const latestEventReq = useRef(0)
  const latestDivReq = useRef(0)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const requestedDiv = searchParams.get('division') ?? ''

  const loadEvent = useCallback(async (quiet = false) => {
    if (!slug || !eventId) return
    const req = ++latestEventReq.current
    if (!quiet) setLoading(true)
    setError(null)
    try {
      const foundClub = typeof api.publicClub === 'function' ? await api.publicClub(slug) : null
      if (req !== latestEventReq.current) return
      setClub(foundClub)
      if (!foundClub) {
        setEventDetail(null)
        return
      }
      const next = typeof api.publicTournamentEvent === 'function'
        ? await api.publicTournamentEvent(slug, eventId)
        : null
      if (req !== latestEventReq.current) return
      setEventDetail(next)
    } catch (cause) {
      if (req === latestEventReq.current) {
        setError(errorMessage(cause, 'Could not load event.'))
      }
    } finally {
      if (req === latestEventReq.current) setLoading(false)
    }
  }, [slug, eventId])

  useEffect(() => {
    void loadEvent(false)
  }, [loadEvent])

  const activeDivisionId = useMemo(() => {
    const divs = eventDetail?.divisions ?? []
    if (divs.length === 0) return ''
    return divs.find((d) => d.id === requestedDiv)?.id ?? divs[0].id
  }, [eventDetail?.divisions, requestedDiv])

  const loadDivision = useCallback(async (quiet = false) => {
    if (!slug || !activeDivisionId || typeof api.publicTournament !== 'function') {
      setDivisionDetail(null)
      return
    }
    const req = ++latestDivReq.current
    if (!quiet) setDivisionLoading(true)
    try {
      const next = await api.publicTournament(slug, activeDivisionId)
      if (req !== latestDivReq.current) return
      setDivisionDetail(next)
    } catch (cause) {
      if (req === latestDivReq.current) {
        setError(errorMessage(cause, 'Could not load division.'))
      }
    } finally {
      if (req === latestDivReq.current) setDivisionLoading(false)
    }
  }, [slug, activeDivisionId])

  useEffect(() => {
    void loadDivision(false)
  }, [loadDivision, user?.id])

  useClubLiveRefresh([club?.id, slug], () => {
    void loadEvent(true)
    void loadDivision(true)
  }, 12000)

  const back = (
    <Link to={`/clubs/${slug}/tournaments`} className="text-link -ml-1 inline-flex min-h-12 items-center gap-1 text-subtitle">
      <ChevronLeft size={18} aria-hidden /> All tournaments
    </Link>
  )

  const ev = eventDetail?.event
  const status = ev ? eventStatusBadge(ev.status) : null

  return (
    <PublicFrame
      title={ev?.title ?? (club ? `${club.name} event` : 'Tournament event')}
      subtitle={club ? `${club.name} · Event divisions` : undefined}
      back={back}
    >
      <div className="space-y-4">
        {loading && !eventDetail ? (
          <TournamentsListLoading />
        ) : error && !eventDetail ? (
          <section role="alert" className="notice notice-error space-y-3">
            <p className="text-subtitle font-semibold">{error}</p>
            <button type="button" onClick={() => void loadEvent(false)} className="btn-secondary">
              Try again
            </button>
          </section>
        ) : !eventDetail || !ev ? (
          <section className="card p-6 text-center text-slate-600">
            <p className="text-subtitle font-semibold">Event not found.</p>
          </section>
        ) : (
          <>
            <section className="card p-3.5 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {status ? <span className={`pill ${status.className}`}>{status.label}</span> : null}
                {ev.venue_name ? <span className="text-body text-muted">{ev.venue_name}</span> : null}
                {ev.scheduled_at ? <span className="text-body text-muted">· {fmtDateTime(ev.scheduled_at)}</span> : null}
              </div>
              {ev.notes ? <p className="text-body text-muted">{ev.notes}</p> : null}
            </section>

            <EventDivisionTabs
              categories={eventDetail.categories}
              divisions={eventDetail.divisions}
              activeId={activeDivisionId}
              onSelect={(id) => setSearchParams({ division: id }, { replace: true })}
            />

            {divisionDetail ? (
              <TournamentRegistrationBanner
                detail={divisionDetail}
                clubSlug={slug}
                user={user}
                isPublicView
                onUpdated={async () => {
                  await Promise.all([loadEvent(true), loadDivision(true)])
                }}
                onToast={setToast}
              />
            ) : null}

            <TournamentLiveView
              detail={divisionDetail}
              loading={divisionLoading}
              error={error}
              onRetry={() => void loadDivision(false)}
            />
          </>
        )}
      </div>
      <Toast message={toast} />
    </PublicFrame>
  )
}

function ClubTournamentEventDetailScreen({
  role,
  platformClubId,
  platformClubSlug,
  platformClubName,
}: {
  role: 'member' | 'staff' | 'admin'
  platformClubId?: string
  platformClubSlug?: string
  platformClubName?: string
}) {
  const { eventId = '' } = useParams()
  const nav = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { user, activeClub } = useAuth()
  const [eventDetail, setEventDetail] = useState<TournamentEventDetail | null>(null)
  const [detail, setDetail] = useState<TournamentDetail | null>(null)
  const [registrations, setRegistrations] = useState<TournamentRegistration[]>([])
  const [courts, setCourts] = useState<Court[]>([])
  const [roster, setRoster] = useState<Member[]>([])
  const [loading, setLoading] = useState(true)
  const [divLoading, setDivLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [scoringMatch, setScoringMatch] = useState<TournamentMatch | null>(null)
  const [liveScoreMatchId, setLiveScoreMatchId] = useState<string | null>(null)
  const [scorerBusy, setScorerBusy] = useState<string | null>(null)
  const [scorerError, setScorerError] = useState<string | null>(null)

  const [addCatOpen, setAddCatOpen] = useState(false)
  const [catName, setCatName] = useState('')
  const [catDesc, setCatDesc] = useState('')
  const [addingCat, setAddingCat] = useState(false)
  const [addCatError, setAddCatError] = useState<string | null>(null)
  const [addDivOpen, setAddDivOpen] = useState(false)
  const [divCategoryId, setDivCategoryId] = useState('')
  const [divLabel, setDivLabel] = useState('')
  const [divFormat, setDivFormat] = useState<TournamentFormat>('single_elimination')
  const [divTeamSize, setDivTeamSize] = useState<1 | 2>(2)
  const [divTeamMode, setDivTeamMode] = useState<TournamentTeamMode>('fixed')
  const [divMatchFormat, setDivMatchFormat] = useState<TournamentMatchFormat>('single_game')
  const [divPools, setDivPools] = useState('2')
  const [divQualifiers, setDivQualifiers] = useState('2')
  const [divThirdPlace, setDivThirdPlace] = useState(false)
  const [divSwissRounds, setDivSwissRounds] = useState('')
  const [divKotcCap, setDivKotcCap] = useState('')
  const [addingDiv, setAddingDiv] = useState(false)
  const [addDivError, setAddDivError] = useState<string | null>(null)

  const latestEventReq = useRef(0)
  const latestDivReq = useRef(0)
  const requestedDiv = searchParams.get('division') ?? ''

  if (platformClubId) setPlatformScopeClubId(platformClubId)

  useEffect(() => {
    if (!platformClubId) return
    setPlatformScopeClubId(platformClubId)
    return () => {
      setPlatformScopeClubId(null)
    }
  }, [platformClubId])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const loadEvent = useCallback(async (quiet = false) => {
    if (!eventId || typeof api.clubTournamentEvent !== 'function') return
    const req = ++latestEventReq.current
    if (!quiet) setLoading(true)
    setError(null)
    try {
      if (platformClubId) setPlatformScopeClubId(platformClubId)
      const [ev, courtList, memberList] = await Promise.all([
        api.clubTournamentEvent(eventId),
        platformClubId
          ? (typeof api.platformOpenPlayOptions === 'function'
              ? api.platformOpenPlayOptions(platformClubId).then((r) => r.courts)
              : Promise.resolve([] as Court[]))
          : ((role === 'staff' || role === 'admin') && typeof api.listCourts === 'function'
              ? api.listCourts()
              : Promise.resolve([] as Court[])),
        platformClubId
          ? (typeof api.platformTournamentRoster === 'function'
              ? api.platformTournamentRoster(platformClubId)
              : Promise.resolve([] as Member[]))
          : (role === 'admin' && typeof api.memberRoster === 'function'
              ? api.memberRoster()
              : Promise.resolve([] as Member[])),
      ])
      if (req !== latestEventReq.current) return
      setEventDetail(ev)
      setCourts(courtList)
      setRoster(memberList)
    } catch (cause) {
      if (req === latestEventReq.current) {
        setError(errorMessage(cause, 'Could not load event.'))
      }
    } finally {
      if (req === latestEventReq.current) setLoading(false)
    }
  }, [eventId, platformClubId, role])

  useEffect(() => {
    void loadEvent(false)
  }, [loadEvent])

  const activeDivisionId = useMemo(() => {
    const divs = eventDetail?.divisions ?? []
    if (divs.length === 0) return ''
    return divs.find((d) => d.id === requestedDiv)?.id ?? divs[0].id
  }, [eventDetail?.divisions, requestedDiv])

  const loadDivision = useCallback(async (quiet = false) => {
    if (!activeDivisionId || typeof api.clubTournament !== 'function') {
      setDetail(null)
      setRegistrations([])
      return
    }
    const req = ++latestDivReq.current
    if (!quiet) setDivLoading(true)
    try {
      if (platformClubId) setPlatformScopeClubId(platformClubId)
      const [next, regList] = await Promise.all([
        api.clubTournament(activeDivisionId),
        (role === 'staff' || role === 'admin') && typeof api.listTournamentRegistrations === 'function'
          ? api.listTournamentRegistrations(activeDivisionId)
          : Promise.resolve(null),
      ])
      if (req !== latestDivReq.current) return
      setDetail(next)
      setRegistrations(regList ?? next.registrations ?? [])
    } catch (cause) {
      if (req === latestDivReq.current) {
        setError(errorMessage(cause, 'Could not load division.'))
      }
    } finally {
      if (req === latestDivReq.current) setDivLoading(false)
    }
  }, [activeDivisionId, platformClubId, role])

  useEffect(() => {
    void loadDivision(false)
  }, [loadDivision])

  useClubLiveRefresh([activeClub?.club_id, activeClub?.slug, platformClubId, platformClubSlug], () => {
    void loadEvent(true)
    void loadDivision(true)
  }, 12000)

  const clubSlug = platformClubSlug ?? activeClub?.slug ?? eventDetail?.club?.slug ?? DEFAULT_CLUB_SLUG
  const canManage = role === 'admin' && Boolean(eventDetail?.can_manage ?? detail?.can_manage ?? true)
  const activeLiveMatch = useMemo(
    () => (liveScoreMatchId ? detail?.matches.find((m) => m.id === liveScoreMatchId) ?? null : null),
    [detail?.matches, liveScoreMatchId],
  )

  const scopedCourts = useMemo(() => {
    const venueId = detail?.tournament.venue_id ?? eventDetail?.event.venue_id
    if (!venueId) return courts
    const matching = courts.filter((c) => !c.venue_id || c.venue_id === venueId)
    return matching.length > 0 ? matching : courts
  }, [courts, detail?.tournament.venue_id, eventDetail?.event.venue_id])

  async function handleDivisionUpdated(updated: TournamentDetail) {
    setDetail(updated)
    void loadEvent(true)
  }

  async function handleDrawQueue(courtId: string | null) {
    if (!detail) return
    const updated = await api.drawTournamentQueueMatch(detail.tournament.id, courtId, clubSlug)
    await handleDivisionUpdated(updated)
    setToast('Next random match ready.')
  }

  async function handleAssignCourt(matchId: string, courtId: string | null) {
    if (!detail) return
    const updated = await api.assignTournamentMatchCourt(detail.tournament.id, matchId, courtId, clubSlug)
    await handleDivisionUpdated(updated)
    setToast('Court updated.')
  }

  async function handleCancelQueueMatch(matchId: string) {
    if (!detail) return
    const updated = await api.cancelTournamentQueueMatch(detail.tournament.id, matchId, clubSlug)
    await handleDivisionUpdated(updated)
    setToast('Queue match cancelled.')
  }

  async function handleUndoResult(matchId: string) {
    if (!detail) return
    const updated = await api.undoTournamentMatch(detail.tournament.id, matchId, undefined, clubSlug)
    await handleDivisionUpdated(updated)
    setToast('Result undone. The match can be scored again.')
  }

  async function handleScoreMatch(input: ScoreTournamentMatchInput) {
    const updated = await api.scoreTournamentMatch(input, clubSlug)
    await handleDivisionUpdated(updated)
    setToast('Match score saved!')
  }

  async function toggleTournamentScorer(staff: TournamentScorerStaff) {
    if (!detail || staff.is_club_scorer || scorerBusy) return
    setScorerBusy(`scorer-${staff.user_id}`)
    setScorerError(null)
    try {
      await api.setTournamentScorer(detail.tournament.id, staff.user_id, !staff.can_score, clubSlug)
      setToast(!staff.can_score ? `${staff.full_name} can score this division.` : `Removed tournament scoring for ${staff.full_name}.`)
      await loadDivision(true)
    } catch (cause) {
      setScorerError(errorMessage(cause, 'Could not update scorer access.'))
    } finally {
      setScorerBusy(null)
    }
  }

  async function submitAddCategory() {
    if (!eventDetail || addingCat || typeof api.createEventCategory !== 'function') return
    const clean = catName.trim()
    if (!clean) {
      setAddCatError('Enter a category name.')
      return
    }
    setAddingCat(true)
    setAddCatError(null)
    try {
      const updated = await api.createEventCategory({
        event_id: eventDetail.event.id,
        name: clean,
        description: catDesc.trim() || null,
      }, clubSlug)
      setEventDetail(updated)
      const createdCat = (updated.categories ?? []).find((c) => c.name.toLowerCase() === clean.toLowerCase())
      if (createdCat) setDivCategoryId(createdCat.id)
      setAddCatOpen(false)
      setCatName('')
      setCatDesc('')
      setToast(`Category "${clean}" added.`)
    } catch (cause) {
      setAddCatError(errorMessage(cause, 'Could not add category.'))
    } finally {
      setAddingCat(false)
    }
  }

  async function submitAddDivision() {
    if (!eventDetail || addingDiv || typeof api.addEventDivision !== 'function') return
    const clean = divLabel.trim()
    if (!clean) {
      setAddDivError('Enter a division name.')
      return
    }
    setAddingDiv(true)
    setAddDivError(null)
    try {
      const activeDivCategoryId =
        divCategoryId
        || eventDetail.divisions.find((d) => d.id === activeDivisionId)?.category_id
        || eventDetail.categories?.[0]?.id
        || undefined
      const added = await api.addEventDivision({
        event_id: eventDetail.event.id,
        category_id: activeDivCategoryId,
        division_label: clean,
        format: divFormat,
        team_size: divTeamSize,
        team_mode: isQueueLikeFormat(divFormat) || divTeamSize === 1 ? 'random_pairs' : divTeamMode,
        match_format: divMatchFormat,
        pool_count: divFormat === 'pools_knockout' ? (Number(divPools) || 2) : null,
        qualifiers_per_pool: divFormat === 'pools_knockout' ? (Number(divQualifiers) || 2) : null,
        has_third_place: (divFormat === 'single_elimination' || divFormat === 'pools_knockout') ? divThirdPlace : false,
        swiss_rounds: divFormat === 'swiss' && divSwissRounds.trim() ? Number(divSwissRounds) : null,
        kotc_win_streak_cap: divFormat === 'king_of_the_court' && divKotcCap.trim() ? Number(divKotcCap) : null,
      }, clubSlug)
      setAddDivOpen(false)
      setDivLabel('')
      setDetail(added)
      await loadEvent(true)
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        next.set('division', added.tournament.id)
        return next
      }, { replace: true })
      setToast(`${clean} added.`)
    } catch (cause) {
      setAddDivError(errorMessage(cause, 'Could not add division.'))
    } finally {
      setAddingDiv(false)
    }
  }

  const ev = eventDetail?.event
  const status = ev ? eventStatusBadge(ev.status) : null

  return (
    <AppShell role={platformClubId ? 'superadmin' : role}>
      <AppHeader
        title={ev?.title ?? 'Event'}
        subtitle={platformClubName ?? activeClub?.name ?? eventDetail?.club?.name ?? 'Tournament event'}
        left={
          <BackButton
            onClick={platformClubId ? () => nav(`/superadmin/tournaments?club=${encodeURIComponent(platformClubId)}`) : undefined}
          />
        }
        right={<SignOutButton />}
      />
      <main className="safe-bottom px-4 pt-4 space-y-4">
        {loading && !eventDetail ? (
          <TournamentsListLoading />
        ) : error && !eventDetail ? (
          <section role="alert" className="notice notice-error space-y-3">
            <p className="text-subtitle font-semibold">{error}</p>
            <button type="button" onClick={() => void loadEvent(false)} className="btn-secondary">
              Try again
            </button>
          </section>
        ) : eventDetail && ev ? (
          <>
            <section className="card p-3.5 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {status ? <span className={`pill ${status.className}`}>{status.label}</span> : null}
                {ev.venue_name ? <span className="text-body text-muted">{ev.venue_name}</span> : null}
                {ev.scheduled_at ? <span className="text-body text-muted">· {fmtDateTime(ev.scheduled_at)}</span> : null}
              </div>
              {ev.notes ? <p className="text-body text-muted">{ev.notes}</p> : null}
            </section>

            <div className="space-y-3">
              <EventDivisionTabs
                categories={eventDetail.categories}
                divisions={eventDetail.divisions}
                activeId={activeDivisionId}
                onSelect={(id) => {
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev)
                    next.set('division', id)
                    return next
                  }, { replace: true })
                }}
              />
              {canManage ? (
                <div className="flex flex-wrap gap-2">
                  {typeof api.createEventCategory === 'function' ? (
                    <button
                      type="button"
                      onClick={() => { setAddCatOpen((v) => !v); setAddCatError(null) }}
                      className="btn-secondary shrink-0"
                    >
                      <Plus size={16} aria-hidden />
                      Add category
                    </button>
                  ) : null}
                  {typeof api.addEventDivision === 'function' ? (
                    <button
                      type="button"
                      onClick={() => { setAddDivOpen((v) => !v); setAddDivError(null) }}
                      className="btn-secondary shrink-0"
                    >
                      <Plus size={16} aria-hidden />
                      Add division
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {addCatOpen && canManage ? (
              <section className="card p-4 space-y-3" aria-label="Add category form">
                <p className="text-subtitle font-bold text-ink">New category</p>
                <div>
                  <label className="label" htmlFor="add-cat-name">Category name</label>
                  <input
                    id="add-cat-name"
                    className="input"
                    placeholder="e.g. Women's Doubles"
                    maxLength={80}
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="add-cat-desc">Description (optional)</label>
                  <input
                    id="add-cat-desc"
                    className="input"
                    placeholder="e.g. 2v2 women brackets grouped by skill level"
                    maxLength={200}
                    value={catDesc}
                    onChange={(e) => setCatDesc(e.target.value)}
                  />
                </div>
                {addCatError ? <p role="alert" className="text-body font-semibold text-red-700">{addCatError}</p> : null}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={addingCat}
                    aria-busy={addingCat}
                    onClick={() => void submitAddCategory()}
                    className="btn-primary"
                  >
                    {addingCat ? 'Saving…' : 'Create category'}
                  </button>
                  <button
                    type="button"
                    disabled={addingCat}
                    onClick={() => setAddCatOpen(false)}
                    className="btn-secondary"
                  >
                    Cancel
                  </button>
                </div>
              </section>
            ) : null}

            {addDivOpen && canManage ? (
              <section className="card p-4 space-y-3" aria-label="Add division form">
                <p className="text-subtitle font-bold text-ink">New division</p>
                {(eventDetail.categories ?? []).length > 0 ? (
                  <div>
                    <label className="label" htmlFor="add-div-category">Category</label>
                    <select
                      id="add-div-category"
                      className="input"
                      value={
                        divCategoryId
                        || eventDetail.divisions.find((d) => d.id === activeDivisionId)?.category_id
                        || eventDetail.categories?.[0]?.id
                        || ''
                      }
                      onChange={(e) => setDivCategoryId(e.target.value)}
                    >
                      {(eventDetail.categories ?? []).map((cat) => (
                        <option key={cat.id} value={cat.id}>{cat.name}</option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <div>
                  <label className="label" htmlFor="add-div-name">Division name</label>
                  <input
                    id="add-div-name"
                    className="input"
                    placeholder="Women's Doubles"
                    maxLength={80}
                    value={divLabel}
                    onChange={(e) => setDivLabel(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="add-div-format">Format</label>
                  <select
                    id="add-div-format"
                    className="input"
                    value={divFormat}
                    onChange={(e) => setDivFormat(e.target.value as TournamentFormat)}
                  >
                    {(Object.keys(TOURNAMENT_FORMAT_LABEL) as TournamentFormat[]).map((fmt) => (
                      <option key={fmt} value={fmt}>{TOURNAMENT_FORMAT_LABEL[fmt]}</option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="segmented">
                    <button type="button" aria-pressed={divTeamSize === 2} onClick={() => setDivTeamSize(2)}>Doubles (2v2)</button>
                    <button type="button" aria-pressed={divTeamSize === 1} onClick={() => setDivTeamSize(1)}>Singles (1v1)</button>
                  </div>
                  <div className="segmented">
                    <button type="button" aria-pressed={divMatchFormat === 'single_game'} onClick={() => setDivMatchFormat('single_game')}>1 game</button>
                    <button type="button" aria-pressed={divMatchFormat === 'best_of_3'} onClick={() => setDivMatchFormat('best_of_3')}>Best of 3</button>
                  </div>
                </div>
                {isStructuredTeamFormat(divFormat) && divTeamSize === 2 ? (
                  <div className="segmented">
                    <button type="button" aria-pressed={divTeamMode === 'fixed'} onClick={() => setDivTeamMode('fixed')}>Fixed teams</button>
                    <button type="button" aria-pressed={divTeamMode === 'random_pairs'} onClick={() => setDivTeamMode('random_pairs')}>Random pairs</button>
                  </div>
                ) : null}
                {divFormat === 'pools_knockout' ? (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="label" htmlFor="add-div-pools">Pools</label>
                      <input id="add-div-pools" type="number" min={2} max={8} className="input" value={divPools} onChange={(e) => setDivPools(e.target.value)} />
                    </div>
                    <div>
                      <label className="label" htmlFor="add-div-qual">Advance / pool</label>
                      <input id="add-div-qual" type="number" min={1} max={4} className="input" value={divQualifiers} onChange={(e) => setDivQualifiers(e.target.value)} />
                    </div>
                  </div>
                ) : null}
                {(divFormat === 'single_elimination' || divFormat === 'pools_knockout') ? (
                  <label className="flex items-center gap-2.5 min-h-12 cursor-pointer">
                    <input type="checkbox" checked={divThirdPlace} onChange={(e) => setDivThirdPlace(e.target.checked)} className="h-5 w-5 rounded border-field accent-brand-700" />
                    <span className="text-body font-medium text-ink">3rd-place Bronze match</span>
                  </label>
                ) : null}
                {divFormat === 'swiss' ? (
                  <div>
                    <label className="label" htmlFor="add-div-swiss">Swiss rounds (optional)</label>
                    <input id="add-div-swiss" type="number" min={1} max={10} className="input" value={divSwissRounds} onChange={(e) => setDivSwissRounds(e.target.value)} />
                  </div>
                ) : null}
                {divFormat === 'king_of_the_court' ? (
                  <div>
                    <label className="label" htmlFor="add-div-kotc">Win streak cap (optional)</label>
                    <input id="add-div-kotc" type="number" min={1} max={20} className="input" value={divKotcCap} onChange={(e) => setDivKotcCap(e.target.value)} />
                  </div>
                ) : null}
                {addDivError ? <p role="alert" className="text-body font-semibold text-red-700">{addDivError}</p> : null}
                <div className="action-row">
                  <button
                    type="button"
                    disabled={addingDiv}
                    aria-busy={addingDiv}
                    onClick={() => void submitAddDivision()}
                    className="btn-primary"
                  >
                    <Check size={16} aria-hidden />
                    {addingDiv ? 'Saving…' : 'Save division'}
                  </button>
                  <button
                    type="button"
                    disabled={addingDiv}
                    onClick={() => setAddDivOpen(false)}
                    className="btn-secondary"
                  >
                    Cancel
                  </button>
                </div>
              </section>
            ) : null}

            {detail && clubSlug && detail.tournament.is_published !== false ? (
              <ShareLinkButton
                compact
                url={tournamentShareUrl(clubSlug, detail.tournament.id)}
                title={detail.tournament.title}
                text={`Join ${detail.tournament.title}`}
              />
            ) : null}

            {canManage && detail ? (
              <TournamentAdminControls
                detail={detail}
                roster={roster}
                clubSlug={clubSlug}
                onDetailChange={(updated) => {
                  if (updated.registrations) setRegistrations(updated.registrations)
                  void handleDivisionUpdated(updated)
                }}
                onToast={setToast}
              />
            ) : null}

            {role === 'member' && detail ? (
              <TournamentRegistrationBanner
                detail={detail}
                clubSlug={clubSlug}
                user={user}
                onUpdated={async () => {
                  await Promise.all([loadEvent(true), loadDivision(true)])
                }}
                onToast={setToast}
              />
            ) : null}

            {(role === 'staff' || role === 'admin') && detail ? (
              <StaffRegistrationQueueCard
                tournament={detail.tournament}
                registrations={registrations}
                clubSlug={clubSlug}
                onDecisionApplied={async (updated) => {
                  setRegistrations(updated.registrations ?? [])
                  await handleDivisionUpdated(updated)
                }}
                onToast={setToast}
              />
            ) : null}

            {role === 'staff' && detail && !detail.can_score && detail.tournament.status === 'live' ? (
              <section className="notice text-body text-slate-700" role="note">
                View only. Ask a club admin to assign you as a scorer for this division.
              </section>
            ) : null}

            <TournamentLiveView
              detail={detail ? { ...detail, can_score: (role === 'staff' || role === 'admin') && Boolean(detail.can_score) } : null}
              loading={divLoading}
              error={error}
              courts={scopedCourts}
              onRetry={() => void loadDivision(false)}
              onScoreMatch={role === 'staff' || role === 'admin' ? setScoringMatch : undefined}
              onLiveScoreMatch={(role === 'staff' || role === 'admin') && detail?.can_score && typeof api.startLiveMatch === 'function' ? (m) => setLiveScoreMatchId(m.id) : undefined}
              onDrawQueueMatch={(role === 'staff' || role === 'admin') && detail?.can_score ? handleDrawQueue : undefined}
              onAssignCourt={(role === 'staff' || role === 'admin') && detail?.can_score ? handleAssignCourt : undefined}
              onCancelQueueMatch={(role === 'staff' || role === 'admin') && detail?.can_score ? handleCancelQueueMatch : undefined}
              onUndoResult={(role === 'staff' || role === 'admin') && detail?.can_score ? handleUndoResult : undefined}
            />

            {canManage && detail && (detail.tournament.status === 'setup' || detail.tournament.status === 'live') ? (
              <>
                {scorerError ? (
                  <p role="alert" className="text-body font-semibold text-red-700">{scorerError}</p>
                ) : null}
                <TournamentScorersCard
                  scorers={detail.scorers ?? []}
                  busyKey={scorerBusy}
                  onToggle={(staff) => void toggleTournamentScorer(staff)}
                />
              </>
            ) : null}
          </>
        ) : null}
      </main>

      {detail ? (
        <>
          <ScoreTournamentMatchModal
            open={Boolean(scoringMatch)}
            tournamentId={detail.tournament.id}
            match={scoringMatch}
            courts={scopedCourts}
            matchFormat={detail.tournament.match_format}
            onClose={() => setScoringMatch(null)}
            onSubmit={handleScoreMatch}
          />
          <LiveScorekeeperModal
            open={Boolean(activeLiveMatch)}
            tournamentId={detail.tournament.id}
            match={activeLiveMatch}
            courts={scopedCourts}
            teamSize={detail.tournament.team_size}
            matchFormat={detail.tournament.match_format}
            clubSlug={clubSlug}
            onClose={() => setLiveScoreMatchId(null)}
            onDetailChange={handleDivisionUpdated}
            onToast={setToast}
          />
        </>
      ) : null}
      <Toast message={toast} />
    </AppShell>
  )
}

export function MemberTournamentEventDetailPage() {
  return <ClubTournamentEventDetailScreen role="member" />
}
export function StaffTournamentEventDetailPage() {
  return <ClubTournamentEventDetailScreen role="staff" />
}
export function AdminTournamentEventDetailPage() {
  return <ClubTournamentEventDetailScreen role="admin" />
}

export function MemberTournamentsPage() {
  return <ClubTournamentsListScreen role="member" />
}
export function StaffTournamentsPage() {
  return <ClubTournamentsListScreen role="staff" />
}
export function AdminTournamentsPage() {
  return <ClubTournamentsListScreen role="admin" />
}

export function MemberTournamentDetailPage() {
  return <ClubTournamentDetailScreen role="member" />
}
export function StaffTournamentDetailPage() {
  return <ClubTournamentDetailScreen role="staff" />
}
export function AdminTournamentDetailPage() {
  return <ClubTournamentDetailScreen role="admin" />
}

function SuperadminClubScopeShell({
  title,
  children,
}: {
  title: string
  children: (club: PlatformClub | null, clubId: string) => ReactNode
}) {
  const [searchParams] = useSearchParams()
  const clubId = searchParams.get('club') ?? ''
  const [club, setClub] = useState<PlatformClub | null>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    if (!clubId) {
      setLoaded(true)
      return
    }
    let active = true
    api.platformClubs()
      .then((rows) => {
        if (!active) return
        setClub(rows.find((r) => r.club_id === clubId) ?? null)
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoaded(true)
      })
    return () => { active = false }
  }, [clubId])

  if (!clubId) {
    return (
      <AppShell role="superadmin">
        <AppHeader title={title} subtitle="bRineLy platform" left={<BackButton />} right={<SignOutButton />} />
        <main className="safe-bottom px-4 pt-4 space-y-3">
          <section className="card p-4 space-y-3">
            <p className="text-subtitle font-semibold text-ink">Select a club first</p>
            <p className="text-body text-muted">Choose a club in Platform Tournaments before opening a tournament.</p>
            <Link to="/superadmin/tournaments" className="btn-primary">Go to Tournaments</Link>
          </section>
        </main>
      </AppShell>
    )
  }

  if (!loaded) {
    return (
      <AppShell role="superadmin">
        <AppHeader title={title} subtitle="bRineLy platform" left={<BackButton />} right={<SignOutButton />} />
        <main className="safe-bottom px-4 pt-4">
          <LoadingBlock label="Loading club…" />
        </main>
      </AppShell>
    )
  }

  return <>{children(club, clubId)}</>
}

export function SuperadminTournamentDetailPage() {
  return (
    <SuperadminClubScopeShell title="Tournament">
      {(club, clubId) => (
        <ClubTournamentDetailScreen
          role="admin"
          platformClubId={clubId}
          platformClubSlug={club?.slug}
          platformClubName={club?.name}
        />
      )}
    </SuperadminClubScopeShell>
  )
}

export function SuperadminTournamentEventDetailPage() {
  return (
    <SuperadminClubScopeShell title="Tournament event">
      {(club, clubId) => (
        <ClubTournamentEventDetailScreen
          role="admin"
          platformClubId={clubId}
          platformClubSlug={club?.slug}
          platformClubName={club?.name}
        />
      )}
    </SuperadminClubScopeShell>
  )
}
