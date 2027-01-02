import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Maximize2, RefreshCw } from 'lucide-react'
import { LeaderboardView } from '../components/LeaderboardView'
import { LiveScoreboardTvView } from '../components/LiveScoreboardTvView'
import { TournamentLiveView } from '../components/TournamentView'
import { AppHeader, AppShell, ClubBadge, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { useClubLiveRefresh } from '../lib/livePulse'
import { DEFAULT_CLUB_SLUG } from '../lib/tenant'
import type {
  ClubLeaderboardSnapshot,
  Court,
  LeaderboardFormatFilter,
  LeaderboardPeriod,
  PublicClub,
  PublicClubLiveScoreboard,
  Role,
  ScheduleBlock,
  TournamentDetail,
  TournamentSummary,
  Venue,
} from '../types'
import { APP_TIME_ZONE, appHour, courtTypeLabel, fmtTime, hourLabel, localRangeISO, ymdLocal } from '../types'
import { CLUB_CLOSE_HOUR, CLUB_OPEN_HOUR, venueHours } from '../types'

/** A TV board court: every court of the club, with its location, whether or not it has bookings. */
type BoardCourt = Court & { venue_name?: string }

function kindColor(kind: ScheduleBlock['kind']) {
  if (kind === 'open_play') return 'bg-violet-700 border-violet-300'
  if (kind === 'booking') return 'bg-brand-700 border-brand-300'
  return 'bg-brand-900 border-brand-300'
}

/** Sentence-case names for the kinds of block on the board. */
const kindLabel: Record<ScheduleBlock['kind'], string> = { session: 'Session', booking: 'Booking', open_play: 'Open play' }

/** Hours kept for someone who is still paying, or whose payment the club has not checked yet. */
const isHeld = (block: ScheduleBlock) => block.kind === 'booking' && block.status === 'pending_payment'

/** One hour of the grid, in rem (the h-16 rows). */
const HOUR_REM = 4
/** Half an hour is the shortest entry that still fits a line of text. */
const SHORTEST_HOURS = 0.5

interface PlacedBlock {
  block: ScheduleBlock
  /** Hours since midnight of the day on screen; an entry that runs over midnight is cut at the edge. */
  from: number
  to: number
  /** Entries of one court that share time stand side by side, so none hides another. */
  lane: number
  lanes: number
}

/** An entry's start and end as hours since the day's Philippine midnight, kept within the day. */
function hoursOfDay(block: Pick<ScheduleBlock, 'start_at' | 'end_at'>, dateYmd: string) {
  const midnight = new Date(localRangeISO(dateYmd, 0, 1).start_at).getTime()
  const hour = (iso: string) => Math.min(24, Math.max(0, (new Date(iso).getTime() - midnight) / 3600000))
  return { from: hour(block.start_at), to: hour(block.end_at) }
}

/** Where one court's entries stand in the day grid, from `firstHour` on. */
function placeBlocks(blocks: ScheduleBlock[], dateYmd: string, firstHour: number): PlacedBlock[] {
  const placed = blocks
    .map((block) => ({ block, ...hoursOfDay(block, dateYmd), lane: 0, lanes: 1 }))
    .filter((item) => item.to > firstHour && item.from < 24)
    .map((item) => {
      const to = Math.min(24, Math.max(item.to, item.from + SHORTEST_HOURS))
      return { ...item, to, from: Math.max(firstHour, Math.min(item.from, to - SHORTEST_HOURS)) }
    })
    .sort((a, b) => a.from - b.from || b.to - a.to)
  let group: PlacedBlock[] = []
  let laneEnds: number[] = []
  for (const item of placed) {
    if (laneEnds.every((end) => end <= item.from)) {
      group = []
      laneEnds = []
    }
    const free = laneEnds.findIndex((end) => end <= item.from)
    item.lane = free < 0 ? laneEnds.length : free
    laneEnds[item.lane] = item.to
    group.push(item)
    for (const member of group) member.lanes = laneEnds.length
  }
  return placed
}

/** One entry in the grid: a single box over every hour it covers, read once by screen readers. */
function GridBlock({ placed, tv, courtName }: { placed: PlacedBlock; tv: boolean; courtName: string }) {
  const { block, from, to, lane, lanes } = placed
  // The public board only ever says the court is taken.
  const held = !tv && isHeld(block)
  const oneLine = to - from < 0.75
  return (
    <div
      data-block={block.id}
      data-hours={`${Math.floor(from)}-${Math.ceil(to)}`}
      className={`absolute z-1 overflow-clip rounded-lg border px-1 py-1 ${tv && lanes === 1 ? 'text-base/5' : 'text-body/[18px]'} ${held ? 'schedule-held' : `${kindColor(block.kind)} text-white`}`}
      style={{
        top: `calc(${(from % 1) * HOUR_REM}rem + ${oneLine ? 1 : 4}px)`,
        height: `calc(${(to - from) * HOUR_REM}rem - ${oneLine ? 3 : 9}px)`,
        left: `calc(${(lane / lanes) * 100}% + 4px)`,
        width: `calc(${100 / lanes}% - 8px)`,
      }}
    >
      {/* On the desk board a long entry keeps its words in view below the court names. */}
      <div className={`${tv ? '' : 'sticky top-(--schedule-head)'} ${oneLine ? 'flex gap-2 whitespace-nowrap' : ''}`}>
        <p className="font-bold truncate">
          <span className="sr-only">{courtName}, </span>
          {held ? <><span>Held</span> · </> : null}
          <span>{block.title}</span>
        </p>
        <p>{fmtTime(block.start_at)} – {fmtTime(block.end_at)}</p>
      </div>
    </div>
  )
}

/** One entry in the desk's phone list. */
function ListEntry({ block }: { block: ScheduleBlock }) {
  const held = isHeld(block)
  return (
    <div className="rounded-2xl p-4 border bg-white border-slate-100 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="font-extrabold">{block.title}</p>
        <span className={`text-status font-semibold px-2 py-0.5 rounded-full ${held ? 'schedule-held' : `text-white ${kindColor(block.kind)}`}`}>
          {held ? 'Held' : kindLabel[block.kind]}
        </span>
      </div>
      {block.venue_name ? <p className="text-body mt-1 text-slate-600">{block.venue_name}</p> : null}
      <p className="text-body mt-1 text-slate-600">
        {block.court_name} · {fmtTime(block.start_at)} – {fmtTime(block.end_at)}
      </p>
      {block.subtitle ? <p className="text-body mt-0.5 first-letter:uppercase text-slate-600">{block.subtitle}</p> : null}
    </div>
  )
}

/**
 * The board's shape while the day loads: the time grid on wide screens, court or booking
 * cards on narrow ones. The TV board uses still, dark shapes (no shimmer) so a wall
 * screen never shows a moving loop or a bright flash.
 */
function BoardLoading({ tv }: { tv: boolean }) {
  const shape = tv ? 'rounded-lg bg-slate-800' : ''
  const bar = (className: string) =>
    tv ? <div className={`${shape} ${className}`} /> : <SkeletonBlock className={className} />
  const columns = [0, 1, 2]
  return (
    <LoadingShapes label={tv ? 'Loading the court board…' : 'Loading the schedule…'} tone={tv ? 'dark' : 'light'}>
      <div aria-hidden className="space-y-2">
        <div className={`${tv ? 'hidden md:block border-slate-800' : 'hidden lg:block border-slate-200 bg-white'} overflow-hidden rounded-2xl border`}>
          <div className="grid" style={{ gridTemplateColumns: '5.25rem repeat(3, minmax(140px, 1fr))' }}>
            <div className="p-2">{bar('h-4 w-10')}</div>
            {columns.map((key) => (
              <div key={key} className={`p-2 border-l ${tv ? 'border-slate-800' : 'border-slate-100'}`}>
                {bar('h-5 w-20')}
              </div>
            ))}
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="contents">
                <div className={`p-2 border-t h-16 ${tv ? 'border-slate-800' : 'border-slate-100'}`}>{bar('h-4 w-12')}</div>
                {columns.map((key) => (
                  <div key={key} className={`border-t border-l h-16 ${tv ? 'border-slate-800' : 'border-slate-100'}`} />
                ))}
              </div>
            ))}
          </div>
        </div>
        <div className={`${tv ? 'md:hidden' : 'lg:hidden'} space-y-2`}>
          {columns.map((key) => (
            <div
              key={key}
              className={`rounded-2xl p-4 border ${tv ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-100 shadow-sm'}`}
            >
              {tv ? (
                <div className="flex items-center justify-between gap-2">
                  <div className={`${shape} h-5 w-24`} />
                  <div className="h-5 w-14 rounded-full bg-slate-800" />
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <SkeletonLine size="subtitle" className="w-2/5" />
                    <SkeletonBlock className="h-5 w-16 rounded-full!" />
                  </div>
                  <SkeletonLine className="w-3/5 mt-1" />
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    </LoadingShapes>
  )
}

export function ScheduleBoard({
  role,
  tv = false,
  club,
}: {
  role?: Role
  tv?: boolean
  /** The club a public TV board shows (from its link). */
  club?: PublicClub | null
}) {
  const { activeClub } = useAuth()
  const [clock, setClock] = useState(() => new Date())
  const today = ymdLocal(clock)
  // Until someone picks a date the board follows today, so it moves on at Philippine midnight.
  const [pickedDate, setPickedDate] = useState<string | null>(null)
  const dateYmd = pickedDate || today
  const isToday = dateYmd === today
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([])
  const [courts, setCourts] = useState<BoardCourt[]>([])
  const [venues, setVenues] = useState<(Pick<Venue, 'id' | 'name'> & Partial<Pick<Venue, 'open_hour' | 'close_hour'>>)[]>([])
  const [venueId, setVenueId] = useState('')
  // The TV board's location and mode choices live in its link (?venue=<id>&view=leaderboard|tournament).
  const [searchParams, setSearchParams] = useSearchParams()
  const tvVenueId = tv ? searchParams.get('venue') ?? '' : ''
  const tvViewParam = searchParams.get('view')
  const tvView: 'schedule' | 'leaderboard' | 'tournament' | 'live' = tv
    ? tvViewParam === 'live'
      ? 'live'
      : tvViewParam === 'tournament'
        ? 'tournament'
        : tvViewParam === 'leaderboard'
          ? 'leaderboard'
          : 'schedule'
    : 'schedule'
  const tvTournamentParam = tv ? searchParams.get('tournament') ?? '' : ''
  const tvLiveLayout: 'standard' | 'wall' =
    tv && tvView === 'live' && searchParams.get('layout') === 'wall' ? 'wall' : 'standard'
  const tvWallTheme: 'night' | 'day' =
    searchParams.get('theme') === 'day' ? 'day' : 'night'
  const tvWallEvent = tv && tvView === 'live' ? searchParams.get('event') ?? '' : ''
  const tvWallDivision = tv && tvView === 'live' ? searchParams.get('division') ?? '' : ''
  const isBigScreenWall = tv && tvView === 'live' && tvLiveLayout === 'wall'

  const [lbPeriod, setLbPeriod] = useState<LeaderboardPeriod>('month')
  const [lbFormat, setLbFormat] = useState<LeaderboardFormatFilter>('all')
  const [lbSnapshot, setLbSnapshot] = useState<ClubLeaderboardSnapshot | null>(null)
  const [lbLoading, setLbLoading] = useState(tvView === 'leaderboard')
  const [lbError, setLbError] = useState<string | null>(null)
  const latestLeaderboardRequest = useRef(0)

  const [trList, setTrList] = useState<TournamentSummary[]>([])
  const [trDetail, setTrDetail] = useState<TournamentDetail | null>(null)
  const [trLoading, setTrLoading] = useState(tvView === 'tournament')
  const [trError, setTrError] = useState<string | null>(null)
  const latestTournamentRequest = useRef(0)

  const [liveBoard, setLiveBoard] = useState<PublicClubLiveScoreboard | null>(null)
  const [liveLoading, setLiveLoading] = useState(tvView === 'live')
  const [liveError, setLiveError] = useState<string | null>(null)
  const latestLiveRequest = useRef(0)

  const [refreshing, setRefreshing] = useState(false)
  const [updateFailed, setUpdateFailed] = useState(false)
  // Each reload takes a number; only the newest one may change the board, so a slow,
  // older request can't overwrite a newer date or location.
  const latestRequest = useRef(0)
  // The date and location the entries on hand belong to. Until they match the ones chosen, the
  // board shows its loading shape, never one day's entries under another day's name.
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const boardKey = (venue: string) => `${dateYmd}|${club?.id ?? ''}|${venue}`
  const ready = loadedFor === boardKey(tv ? tvVenueId : venueId)
  const gridRef = useRef<HTMLDivElement>(null)

  function updateTvParams(
    nextVenue: string,
    nextView: 'schedule' | 'leaderboard' | 'tournament' | 'live',
    nextTournamentId?: string,
    nextLayout?: 'standard' | 'wall',
    nextTheme?: 'night' | 'day',
    nextEvent?: string,
    nextDivision?: string,
  ) {
    if (nextView === 'leaderboard' && !lbSnapshot) setLbLoading(true)
    if (nextView === 'tournament' && !trDetail) setTrLoading(true)
    if (nextView === 'live' && !liveBoard) setLiveLoading(true)
    const next: Record<string, string> = {}
    if (nextVenue) next.venue = nextVenue
    if (nextView === 'leaderboard') next.view = 'leaderboard'
    if (nextView === 'live') {
      next.view = 'live'
      const resolvedLayout = nextLayout ?? (tvView === 'live' ? tvLiveLayout : 'standard')
      if (resolvedLayout === 'wall') {
        next.layout = 'wall'
        const resolvedTheme = nextTheme ?? tvWallTheme
        if (resolvedTheme === 'day') next.theme = 'day'
        const resolvedEvent = nextEvent !== undefined ? nextEvent : tvWallEvent
        const resolvedDivision = nextDivision !== undefined ? nextDivision : tvWallDivision
        if (resolvedEvent) next.event = resolvedEvent
        if (resolvedDivision) next.division = resolvedDivision
      }
    }
    if (nextView === 'tournament') {
      next.view = 'tournament'
      const chosen = nextTournamentId ?? tvTournamentParam
      if (chosen) next.tournament = chosen
    }
    setSearchParams(next, { replace: true })
  }

  async function reloadLeaderboard(quiet = false) {
    if (!tv || tvView !== 'leaderboard' || typeof api.publicClubLeaderboard !== 'function') return
    const req = ++latestLeaderboardRequest.current
    if (!quiet) setLbLoading(true)
    setLbError(null)
    try {
      const next = await Promise.resolve(
        api.publicClubLeaderboard(club?.slug ?? DEFAULT_CLUB_SLUG, lbPeriod, lbFormat, 50),
      )
      if (req !== latestLeaderboardRequest.current) return
      setLbSnapshot(next)
    } catch (cause) {
      if (req === latestLeaderboardRequest.current) {
        setLbError(cause instanceof Error && cause.message ? cause.message : 'Could not load club leaderboard.')
      }
    } finally {
      if (req === latestLeaderboardRequest.current) setLbLoading(false)
    }
  }

  async function reloadTournament(quiet = false) {
    if (!tv || tvView !== 'tournament' || typeof api.listPublicClubTournaments !== 'function') return
    const req = ++latestTournamentRequest.current
    if (!quiet) setTrLoading(true)
    setTrError(null)
    const clubSlug = club?.slug ?? DEFAULT_CLUB_SLUG
    try {
      const rows = (await Promise.resolve(api.listPublicClubTournaments(clubSlug, 20))) ?? []
      if (req !== latestTournamentRequest.current) return
      setTrList(rows)
      const selected = rows.find((row) => row.id === tvTournamentParam)
        ?? rows.find((row) => row.status === 'live')
        ?? rows[0]
      if (!selected || typeof api.publicTournament !== 'function') {
        setTrDetail(null)
        return
      }
      const nextDetail = await Promise.resolve(api.publicTournament(clubSlug, selected.id))
      if (req !== latestTournamentRequest.current) return
      setTrDetail(nextDetail)
    } catch (cause) {
      if (req === latestTournamentRequest.current) {
        setTrError(cause instanceof Error && cause.message ? cause.message : 'Could not load tournament.')
      }
    } finally {
      if (req === latestTournamentRequest.current) setTrLoading(false)
    }
  }

  async function reloadLiveScoreboard(quiet = false) {
    if (!tv || tvView !== 'live' || typeof api.publicClubLiveScoreboard !== 'function') return
    const req = ++latestLiveRequest.current
    if (!quiet) setLiveLoading(true)
    setLiveError(null)
    try {
      const next = await Promise.resolve(
        api.publicClubLiveScoreboard(club?.slug ?? DEFAULT_CLUB_SLUG, tvVenueId || null),
      )
      if (req !== latestLiveRequest.current) return
      setLiveBoard(next)
    } catch (cause) {
      if (req === latestLiveRequest.current) {
        setLiveError(cause instanceof Error && cause.message ? cause.message : 'Could not load live scores.')
      }
    } finally {
      if (req === latestLiveRequest.current) setLiveLoading(false)
    }
  }

  // The 30-second poll and the Refresh button reload quietly: the board stays on screen and
  // updates in place, instead of flashing back to the placeholder and fading in again.
  // A failed reload keeps the last board and shows a short note until the next success.
  async function reload() {
    const request = ++latestRequest.current
    const isLatest = () => request === latestRequest.current
    try {
      if (tv) {
        // Every court of the club comes from its public page, so free courts show too.
        const detail = club && typeof api.publicClubDetail === 'function' ? await api.publicClubDetail(club.slug) : null
        if (!isLatest()) return
        const allVenues = detail?.venues ?? []
        setVenues(allVenues.map((venue) => ({ id: venue.id, name: venue.name, open_hour: venue.open_hour, close_hour: venue.close_hour })))
        const shownVenues = tvVenueId ? allVenues.filter((venue) => venue.id === tvVenueId) : allVenues
        const b = typeof api.publicDaySchedule === 'function'
          ? await api.publicDaySchedule(dateYmd, tvVenueId || undefined, club?.id)
          : []
        if (!isLatest()) return
        setBlocks(b)
        setLoadedFor(boardKey(tvVenueId))
        setUpdateFailed(false)
        setCourts(shownVenues.flatMap((venue) => venue.courts.map((court) => ({
          id: court.id,
          venue_id: venue.id,
          venue_name: venue.name,
          name: court.name,
          status: court.in_service ? 'available' as const : 'maintenance' as const,
          hourly_rate: court.hourly_rate,
          court_type: court.court_type ?? null,
        }))))
        return
      }
      let selectedVenueId = venueId
      if (role && typeof api.listVenues === 'function') {
        const accessibleVenues = await api.listVenues(undefined, role)
        if (!isLatest()) return
        setVenues(accessibleVenues)
        selectedVenueId = venueId && accessibleVenues.some((venue) => venue.id === venueId)
          ? venueId
          : accessibleVenues[0]?.id ?? ''
        if (selectedVenueId !== venueId) setVenueId(selectedVenueId)
      }
      const [b, c] = await Promise.all([
        selectedVenueId ? api.daySchedule(dateYmd, selectedVenueId) : api.daySchedule(dateYmd),
        selectedVenueId ? api.listCourts(selectedVenueId) : api.listCourts(),
      ])
      if (!isLatest()) return
      setBlocks(b)
      setCourts(c)
      setLoadedFor(boardKey(selectedVenueId))
      setUpdateFailed(false)
    } catch {
      if (isLatest()) setUpdateFailed(true)
    }
  }

  async function refresh() {
    if (refreshing) return
    setRefreshing(true)
    try {
      await reload()
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => {
    void reload()
    const t = setInterval(() => void reload(), 30000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateYmd, venueId, tvVenueId, role, tv, club?.id, club?.slug])

  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (tv && tvView === 'leaderboard') {
      void reloadLeaderboard(false)
    } else if (tv && tvView === 'tournament') {
      void reloadTournament(false)
    } else if (tv && tvView === 'live') {
      void reloadLiveScoreboard(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tv, tvView, tvTournamentParam, tvVenueId, club?.slug, lbPeriod, lbFormat])

  useClubLiveRefresh(
    tv && tvView !== 'schedule' ? [club?.id, club?.slug ?? DEFAULT_CLUB_SLUG] : [],
    () => {
      if (tvView === 'leaderboard') void reloadLeaderboard(true)
      else if (tvView === 'tournament') void reloadTournament(true)
      else if (tvView === 'live') void reloadLiveScoreboard(true)
    },
    tvView === 'live' ? 8000 : 10000,
  )

  // Each venue keeps its own opening hours. The grid runs from the earliest opening to the
  // latest closing of the venues on screen; hours when a court's own venue is closed are shaded.
  const hoursByVenue = useMemo(
    () => new Map(venues.map((venue) => [venue.id, venueHours(venue.open_hour == null || venue.close_hour == null ? null : { open_hour: venue.open_hour, close_hour: venue.close_hour })])),
    [venues],
  )
  const courtHours = (court: BoardCourt) => hoursByVenue.get(court.venue_id ?? '') ?? venueHours(null)
  const shownHours = courts.map(courtHours)
  // A booking made before a venue changed its hours still shows: the grid stretches to cover it.
  const blockHours = blocks.map((b) => hoursOfDay(b, dateYmd)).filter((b) => b.to > b.from)
  const dayOpen = Math.min(shownHours.length ? Math.min(...shownHours.map((h) => h.open)) : CLUB_OPEN_HOUR, ...blockHours.map((b) => Math.floor(b.from)))
  const dayClose = Math.max(shownHours.length ? Math.max(...shownHours.map((h) => h.close)) : CLUB_CLOSE_HOUR, ...blockHours.map((b) => Math.ceil(b.to)))
  // On today's TV board, start an hour back so the screen shows what is ahead. After closing
  // time there is nothing ahead, so the whole day shows rather than an empty grid.
  const fromNow = Math.max(dayOpen, appHour(clock.toISOString()) - 1)
  const firstHour = tv && isToday && fromNow < dayClose ? fromNow : dayOpen
  const hours = useMemo(() => {
    const h: number[] = []
    for (let i = firstHour; i < dayClose; i++) h.push(i)
    return h
  }, [firstHour, dayClose])
  // The desk board keeps the whole day and opens an hour back too: earlier hours are a scroll away.
  // Only opening a day moves it, so the poll never takes the screen from someone reading it.
  useEffect(() => {
    if (tv || !ready || !gridRef.current) return
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    gridRef.current.scrollTop = isToday ? Math.max(0, appHour(new Date().toISOString()) - 1 - dayOpen) * HOUR_REM * rem : 0
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tv, ready, loadedFor])

  const placedByCourt = new Map(courts.map((court) => [
    court.id,
    placeBlocks(blocks.filter((b) => b.court_id === court.id), dateYmd, firstHour),
  ]))
  const isOver = (b: ScheduleBlock) => isToday && new Date(b.end_at).getTime() <= clock.getTime()
  const over = tv ? [] : blocks.filter(isOver)
  const ahead = tv ? [] : blocks.filter((b) => !isOver(b))
  const showVenueNames = tv && new Set(courts.map((court) => court.venue_id)).size > 1

  const body = (
    <div className={tv ? 'min-h-screen bg-slate-950 text-white p-4 md:p-6' : 'safe-bottom px-4 pt-4 space-y-3'}>
      {tv ? (
        <header className="flex flex-wrap items-end justify-between gap-3 mb-4">
          <div className="flex items-center gap-3 md:gap-4">
            {club?.logo_url ? <ClubBadge name={club.name} size="large" logoUrl={club.logo_url} /> : null}
            <div>
              <p className="text-brand-200 text-xs font-semibold">
                {club?.name ?? 'bRineLy'}
                {tvVenueId ? ` · ${venues.find((venue) => venue.id === tvVenueId)?.name ?? ''}` : ''} · Live board
              </p>
              <h1 className="text-3xl md:text-4xl font-black mt-1">
                {new Date(dateYmd + 'T12:00:00+08:00').toLocaleDateString('en-US', {
                  weekday: 'long',
                  month: 'long',
                  day: 'numeric',
                  timeZone: APP_TIME_ZONE,
                })}
              </h1>
            </div>
          </div>
          <div className="sm:text-right">
            <p className="text-4xl md:text-5xl font-black tabular-nums">
              {clock.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: APP_TIME_ZONE })}
            </p>
            <p className="text-slate-400 text-sm mt-1">
              {ready ? `${courts.length} ${courts.length === 1 ? 'court' : 'courts'} · ${blocks.length} ${blocks.length === 1 ? 'booking' : 'bookings'} today` : '\u00a0'}
            </p>
          </div>
          <div className="w-full flex flex-wrap items-center gap-2">
            {venues.length > 1 ? (
              <div>
                <label className="sr-only" htmlFor="tv-venue">Location</label>
                <select
                  id="tv-venue"
                  className="min-h-12 rounded-xl border border-slate-700 bg-slate-900 px-3 text-white"
                  value={tvVenueId}
                  onChange={(event) => updateTvParams(event.target.value, tvView)}
                >
                  <option value="">All locations</option>
                  {venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
                </select>
              </div>
            ) : null}
            <div className="segmented segmented-dark segmented-fit schedule-tv-modes" role="group" aria-label="TV board mode">
              <button
                type="button"
                aria-pressed={tvView === 'schedule'}
                onClick={() => updateTvParams(tvVenueId, 'schedule')}
              >
                Court schedule
              </button>
              <button
                type="button"
                aria-pressed={tvView === 'leaderboard'}
                onClick={() => updateTvParams(tvVenueId, 'leaderboard')}
              >
                Leaderboard
              </button>
              <button
                type="button"
                aria-pressed={tvView === 'tournament'}
                onClick={() => updateTvParams(tvVenueId, 'tournament')}
              >
                Tournament
              </button>
              <button
                type="button"
                aria-pressed={tvView === 'live'}
                onClick={() => updateTvParams(tvVenueId, 'live')}
              >
                Live scores
              </button>
            </div>
            {tvView === 'tournament' && trList.length > 1 ? (
              <div>
                <label className="sr-only" htmlFor="tv-tournament-select">Tournament</label>
                <select
                  id="tv-tournament-select"
                  className="min-h-12 rounded-xl border border-slate-700 bg-slate-900 px-3 text-white"
                  value={trDetail?.tournament.id ?? tvTournamentParam}
                  onChange={(event) => updateTvParams(tvVenueId, 'tournament', event.target.value)}
                >
                  {trList.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.status === 'live' ? `${item.title} · Live` : item.status === 'completed' ? `${item.title} · Finished` : item.title}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>
        </header>
      ) : (
        <section className="card p-3 schedule-toolbar">
          {venues.length > 1 ? (
            <label className="sr-only" htmlFor="schedule-venue">Venue</label>
          ) : null}
          {venues.length > 1 ? (
            <select id="schedule-venue" className="input schedule-venue" value={venueId} onChange={(event) => setVenueId(event.target.value)}>
              {venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
            </select>
          ) : null}
          <input
            type="date"
            aria-label="Date"
            className="input schedule-date"
            value={pickedDate ?? today}
            onChange={(e) => setPickedDate(e.target.value)}
          />
          <button
            type="button"
            className="btn-secondary"
            aria-disabled={refreshing}
            aria-busy={refreshing}
            onClick={() => void refresh()}
          >
            <RefreshCw size={16} aria-hidden /> <span className="max-sm:sr-only">Refresh</span>
          </button>
          <Link to={activeClub ? `/board/tv/${activeClub.slug}` : '/board/tv'} target="_blank" className="btn-primary ml-auto">
            <Maximize2 size={16} aria-hidden className="max-sm:hidden" /> TV mode
          </Link>
        </section>
      )}

      {tv && tvView === 'leaderboard' ? (
        <LeaderboardView
          tone="dark"
          snapshot={lbSnapshot}
          loading={lbLoading}
          error={lbError}
          period={lbPeriod}
          onPeriodChange={setLbPeriod}
          format={lbFormat}
          onFormatChange={setLbFormat}
          onRetry={() => void reloadLeaderboard(false)}
        />
      ) : tv && tvView === 'live' ? (
        <LiveScoreboardTvView
          board={liveBoard}
          loading={liveLoading}
          error={liveError}
          onRetry={() => void reloadLiveScoreboard(false)}
          layout="standard"
          onLayoutChange={(next) => updateTvParams(tvVenueId, 'live', undefined, next)}
          venues={venues}
          club={club}
        />
      ) : tv && tvView === 'tournament' ? (
        trDetail || trLoading || trError ? (
          <TournamentLiveView
            tone="dark"
            detail={trDetail}
            loading={trLoading}
            error={trError}
            onRetry={() => void reloadTournament(false)}
          />
        ) : (
          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center text-slate-300">
            <p className="text-title font-bold text-white">No live tournament on this board yet</p>
            <p className="text-body mt-1">Once an admin starts a tournament, it will show up here live.</p>
          </section>
        )
      ) : (
        <>
      {updateFailed ? (
        <p role="status" className={tv ? 'text-base text-slate-300 mb-3' : 'text-body text-slate-600 px-1'}>
          Couldn't update. Trying again.
        </p>
      ) : null}

      {!ready ? (
        <BoardLoading tv={tv} />
      ) : (
        <>
          {/* Desktop grid. Each part fades in once when the day first loads; the poll updates it in place. */}
          <div
            ref={gridRef}
            role="region"
            aria-label="Courts by hour"
            tabIndex={0}
            className={`enter-fade isolate overflow-auto rounded-2xl border ${tv ? 'hidden md:block border-slate-800' : 'schedule-day hidden lg:block border-slate-200 bg-white'}`}
          >
            <div
              className="grid min-w-[720px]"
              style={{
                gridTemplateColumns: `5.25rem repeat(${Math.max(courts.length, 1)}, minmax(168px, 1fr))`,
                // The height of the court names row: a name, then a line each for type and status.
                '--schedule-head': `${2.25 + (courts.some((c) => courtTypeLabel(c.court_type)) ? 1 : 0) + (courts.some((c) => c.status === 'maintenance') ? 1 : 0)}rem`,
              } as CSSProperties}
            >
              <div className={`sticky top-0 left-0 z-4 p-2 text-sm font-bold ${tv ? 'bg-slate-950 text-slate-400' : 'bg-white text-slate-600'}`}>Time</div>
              {courts.map((c) => (
                <div
                  key={c.id}
                  className={`sticky top-0 z-3 p-2 text-sm font-extrabold border-l ${tv ? 'bg-slate-950 border-slate-800' : 'bg-white border-slate-100'}`}
                >
                  {showVenueNames ? (
                    <span className="block text-xs font-semibold text-slate-400 truncate">{c.venue_name}</span>
                  ) : null}
                  {c.name}
                  {courtTypeLabel(c.court_type) ? (
                    <span className={`block text-xs font-semibold ${tv ? 'text-slate-400' : 'text-slate-500'}`}>{courtTypeLabel(c.court_type)}</span>
                  ) : null}
                  {c.status === 'maintenance' ? (
                    <span className={`block text-xs font-semibold ${tv ? 'text-amber-300' : 'text-amber-700'}`}>Out of service</span>
                  ) : null}
                </div>
              ))}
              {hours.map((h) => (
                <div key={h} className="contents">
                  <div
                    className={`sticky left-0 z-2 p-2 whitespace-nowrap text-xs font-semibold border-t h-16 ${tv ? 'bg-slate-950 border-slate-800 text-slate-400' : 'bg-white border-slate-100 text-slate-600'}`}
                  >
                    {hourLabel(h)}
                  </div>
                  {courts.map((c) => {
                    const placed = placedByCourt.get(c.id) ?? []
                    const taken = placed.some((item) => item.from < h + 1 && item.to > h)
                    const { open, close } = courtHours(c)
                    const closed = h < open || h >= close
                    const closedTone = tv ? 'bg-slate-900' : 'bg-slate-100'
                    return (
                      <div
                        key={`${c.id}-${h}`}
                        className={`border-t border-l p-1 h-16 relative ${tv ? 'border-slate-800' : 'border-slate-100'} ${closed ? closedTone : ''}`}
                      >
                        {closed && !taken ? (
                          <span className={`text-xs font-semibold ${tv ? 'text-slate-400' : 'text-slate-600'}`}>Closed</span>
                        ) : null}
                        {placed.filter((item) => Math.floor(item.from) === h).map((item) => (
                          <GridBlock key={item.block.id} placed={item} tv={tv} courtName={c.name} />
                        ))}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </div>

          {/* Mobile / list */}
          <div className={`enter-fade ${tv ? 'md:hidden' : 'lg:hidden'} space-y-2`}>
            {tv ? courts.map((c) => {
              const courtBlocks = blocks.filter((b) => b.court_id === c.id)
              return (
                <div key={c.id} className="rounded-2xl p-4 border bg-slate-900 border-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-extrabold">{c.name}</p>
                    <span className={`text-status font-semibold px-2 py-0.5 rounded-full ${
                      c.status === 'maintenance' ? 'bg-amber-400 text-amber-950' : courtBlocks.length ? 'bg-sky-500 text-white' : 'bg-emerald-500 text-emerald-950'
                    }`}>
                      {c.status === 'maintenance' ? 'Out of service' : courtBlocks.length ? `${courtBlocks.length} booked` : 'Free'}
                    </span>
                  </div>
                  {courtTypeLabel(c.court_type) ? <p className="text-sm mt-1 text-slate-300">{courtTypeLabel(c.court_type)}</p> : null}
                  {showVenueNames ? <p className="text-xs mt-1 text-slate-400">{c.venue_name}</p> : null}
                  {courtBlocks.map((b) => (
                    <p key={b.id} className="text-sm mt-1 text-slate-300">
                      {fmtTime(b.start_at)} – {fmtTime(b.end_at)} · {b.title}
                    </p>
                  ))}
                </div>
              )
            }) : null}
            {over.length ? (
              <details className="schedule-earlier">
                <summary>Earlier today ({over.length})</summary>
                <div className="space-y-2 pt-2">
                  {over.map((b) => <ListEntry key={`${b.id}:${b.court_id}`} block={b} />)}
                </div>
              </details>
            ) : null}
            {ahead.map((b) => <ListEntry key={`${b.id}:${b.court_id}`} block={b} />)}
            {!tv && ahead.length === 0 ? (
              <p className="text-body text-slate-600 card p-4">{over.length ? 'Nothing else scheduled today.' : 'Nothing scheduled.'}</p>
            ) : null}
          </div>

          <div className={`enter-fade flex flex-wrap gap-3 text-xs ${tv ? 'text-slate-400 mt-4' : 'text-slate-600 pb-4'}`}>
            <span className="inline-flex items-center gap-1">
              <i className="w-2.5 h-2.5 rounded-sm bg-brand-900 border border-brand-300 inline-block" /> Rental / session
            </span>
            <span className="inline-flex items-center gap-1">
              <i className="w-2.5 h-2.5 rounded-sm bg-brand-700 inline-block" /> Online booking
            </span>
            <span className="inline-flex items-center gap-1">
              <i className="w-2.5 h-2.5 rounded-sm bg-violet-700 inline-block" /> Open play
            </span>
            {tv ? null : (
              <span className="inline-flex items-center gap-1">
                <i className="schedule-held w-2.5 h-2.5 rounded-sm inline-block" /> Held, not booked yet
              </span>
            )}
          </div>
        </>
      )}
        </>
      )}
    </div>
  )

  if (isBigScreenWall) {
    return (
      <LiveScoreboardTvView
        board={liveBoard}
        loading={liveLoading}
        error={liveError}
        onRetry={() => void reloadLiveScoreboard(false)}
        layout="wall"
        onLayoutChange={(next) => updateTvParams(tvVenueId, 'live', undefined, next)}
        wallTheme={tvWallTheme}
        onWallThemeChange={(next) => updateTvParams(tvVenueId, 'live', undefined, 'wall', next)}
        wallEvent={tvWallEvent}
        onWallEventChange={(nextEvent) => updateTvParams(tvVenueId, 'live', undefined, 'wall', tvWallTheme, nextEvent, '')}
        wallDivision={tvWallDivision}
        onWallDivisionChange={(nextDivision) => updateTvParams(tvVenueId, 'live', undefined, 'wall', tvWallTheme, tvWallEvent, nextDivision)}
        venues={venues}
        wallVenueId={tvVenueId}
        onWallVenueChange={(nextVenue) => updateTvParams(nextVenue, 'live', undefined, 'wall', tvWallTheme, '', '')}
        club={club}
        clockText={clock.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: APP_TIME_ZONE })}
      />
    )
  }

  if (tv || !role) return body

  return (
    <AppShell role={role}>
      <AppHeader title="Schedule board" subtitle="Day view · floor TV" right={<SignOutButton />} />
      {body}
    </AppShell>
  )
}

export function StaffBoard() {
  return <ScheduleBoard role="staff" />
}

export function AdminBoard() {
  return <ScheduleBoard role="admin" />
}

/** Public club screen. Without a club link it shows the default Rally Point Gensan club. */
export function TvBoard() {
  const { slug } = useParams()
  // undefined = still looking the club up; null = the link names no active club.
  const [club, setClub] = useState<PublicClub | null | undefined>(undefined)
  const canLookUp = typeof api.publicClub === 'function'

  useEffect(() => {
    if (!canLookUp) return
    let cancelled = false
    api
      .publicClub(slug ?? DEFAULT_CLUB_SLUG)
      .then((found) => {
        if (!cancelled) setClub(found)
      })
      .catch(() => {
        if (!cancelled) setClub(null)
      })
    return () => {
      cancelled = true
    }
  }, [slug, canLookUp])

  if (!canLookUp) return <ScheduleBoard tv />
  if (club === undefined) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-950 p-6 text-center">
        <p role="status" className="text-2xl font-semibold text-white">Loading the court board…</p>
      </div>
    )
  }
  if (club === null) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-950 p-6 text-center text-white">
        <p className="text-2xl font-bold">This club board is not available.</p>
      </div>
    )
  }
  return <ScheduleBoard tv club={club} />
}
