import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Award, MapPin, Maximize2, Minimize2, Moon, Sparkles, Star, Sun, Trophy, X } from 'lucide-react'
import { MemberAvatar } from './MemberIdentity'
import { ClubBadge } from './Shell'
import { formatPickleballScoreCall } from '../types'

export interface BigScreenPlayer {
  id: string
  name: string
  photoUrl?: string | null
}

export interface BigScreenCourtMatch {
  id: string
  courtName: string
  locationLabel?: string | null
  roundLabel?: string | null
  divisionLabel?: string | null
  ruleLabel?: string | null
  setLabel?: string | null
  featured?: boolean
  liveActive: boolean
  teamAName: string
  teamBName: string
  teamAPlayers: BigScreenPlayer[]
  teamBPlayers: BigScreenPlayer[]
  scoreA: number
  scoreB: number
  servingSide?: 'a' | 'b' | null
  serverNumber?: 1 | 2 | null
  showServerNumber?: boolean
  completedSets?: { a: number; b: number }[]
  setsA?: number
  setsB?: number
  serverTestIdPrefix?: string
}

export interface BigScreenUpNextItem {
  id: string
  meta?: string | null
  label: string
}

export interface BigScreenWinnerAnnouncement {
  id: string
  headline: string
  courtName?: string | null
  locationLabel?: string | null
  roundLabel?: string | null
  divisionLabel?: string | null
  winnerTeamName: string
  winnerPlayers: BigScreenPlayer[]
  opponentTeamName: string
  winnerScore: number | null
  opponentScore: number | null
  setScores?: { winner: number; opponent: number }[]
  isChampion?: boolean
  isWalkover?: boolean
  completedAt?: string | null
}

const MATCH_CONFETTI_COLORS = ['#38bdf8', '#34d399', '#7dd3fc', '#ffffff', '#0284c7']
const CHAMPION_CONFETTI_COLORS = ['#fbbf24', '#f59e0b', '#fde68a', '#38bdf8', '#ffffff']

const CONFETTI_SLOTS: {
  left: string
  delay: string
  duration: string
  drift: string
  rot: string
}[] = [
  { left: '6%', delay: '0ms', duration: '2.8s', drift: '22px', rot: '310deg' },
  { left: '13%', delay: '180ms', duration: '3.2s', drift: '-18px', rot: '-280deg' },
  { left: '20%', delay: '340ms', duration: '2.9s', drift: '14px', rot: '260deg' },
  { left: '27%', delay: '110ms', duration: '3.3s', drift: '-24px', rot: '340deg' },
  { left: '34%', delay: '460ms', duration: '3.0s', drift: '20px', rot: '-310deg' },
  { left: '41%', delay: '260ms', duration: '2.7s', drift: '-16px', rot: '290deg' },
  { left: '48%', delay: '520ms', duration: '3.4s', drift: '28px', rot: '360deg' },
  { left: '55%', delay: '70ms', duration: '2.9s', drift: '-22px', rot: '-270deg' },
  { left: '62%', delay: '390ms', duration: '3.1s', drift: '16px', rot: '320deg' },
  { left: '69%', delay: '220ms', duration: '3.0s', drift: '-18px', rot: '-330deg' },
  { left: '76%', delay: '590ms', duration: '2.8s', drift: '24px', rot: '280deg' },
  { left: '83%', delay: '150ms', duration: '3.2s', drift: '-20px', rot: '-300deg' },
  { left: '89%', delay: '430ms', duration: '2.9s', drift: '14px', rot: '350deg' },
  { left: '94%', delay: '650ms', duration: '3.1s', drift: '-26px', rot: '-290deg' },
]

function gridClassForCount(count: number): string {
  if (count <= 1) return 'grid grid-cols-1 max-w-5xl w-full mx-auto gap-5'
  if (count === 2) return 'grid grid-cols-1 xl:grid-cols-2 gap-5'
  if (count <= 4) return 'grid grid-cols-1 lg:grid-cols-2 gap-5'
  return 'grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4'
}

function ServeSlot({
  active,
  serverNumber,
  showServerNumber,
  testId,
}: {
  active: boolean
  serverNumber: 1 | 2
  showServerNumber: boolean
  testId?: string
}) {
  if (!active) return <div className="h-9" aria-hidden />
  if (showServerNumber) {
    return (
      <span
        className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-emerald-400 px-3.5 py-1 text-body font-black tabular-nums text-emerald-950 whitespace-nowrap"
        aria-label={`Serving · ${serverNumber === 2 ? '2nd server' : '1st server'}`}
        data-testid={testId}
      >
        <span className="h-2 w-2 rounded-full bg-emerald-950" aria-hidden />
        <span>Server {serverNumber}</span>
      </span>
    )
  }
  return (
    <span
      className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-emerald-400 px-3.5 py-1 text-body font-bold text-emerald-950 whitespace-nowrap"
      data-testid={testId}
    >
      <span className="h-2 w-2 rounded-full bg-emerald-950" aria-hidden />
      <span>Serving</span>
    </span>
  )
}

function SplitTeamHalf({
  side,
  name,
  players,
  score,
  liveActive,
  isServing,
  serverNumber,
  showServerNumber,
  isDay,
  testId,
}: {
  side: 'a' | 'b'
  name: string
  players: BigScreenPlayer[]
  score: number
  liveActive: boolean
  isServing: boolean
  serverNumber: 1 | 2
  showServerNumber: boolean
  isDay: boolean
  testId?: string
}) {
  const isRight = side === 'b'

  const surfaceClass = isDay
    ? isServing && liveActive
      ? isRight
        ? 'bg-amber-50 ring-2 ring-inset ring-[#15803d]'
        : 'bg-[#e0f2fe] ring-2 ring-inset ring-[#15803d]'
      : isRight
        ? 'bg-white'
        : 'bg-[#f8fafc]'
    : isServing && liveActive
      ? isRight
        ? 'bg-[#152847] ring-2 ring-inset ring-emerald-400/80'
        : 'bg-[#0b2a5b] ring-2 ring-inset ring-emerald-400/80'
      : isRight
        ? 'bg-[#0d1b33]'
        : 'bg-[#0a1e3d]'

  const dividerClass = isRight
    ? ''
    : isDay
      ? 'border-b sm:border-b-0 sm:border-r border-slate-200'
      : 'border-b sm:border-b-0 sm:border-r border-[#1e3a6d]'

  const scoreBoxClass = isDay
    ? isServing && liveActive
      ? 'border-[#15803d] bg-[#0b2a5b]'
      : 'border-[#0b2a5b] bg-[#0b2a5b]'
    : isServing && liveActive
      ? 'border-emerald-400 bg-[#030d1f]'
      : 'border-[#1e3a6d] bg-[#030d1f]'

  const scoreColor = isRight
    ? isDay
      ? 'text-[#7dd3fc]'
      : 'text-amber-200'
    : 'text-white'

  const nameColor = isDay ? 'text-[#0b2a5b]' : 'text-white'
  const sideLabelColor = isDay
    ? isRight
      ? 'text-amber-700'
      : 'text-[#0369a1]'
    : isRight
      ? 'text-amber-300'
      : 'text-[#7dd3fc]'

  return (
    <div
      className={`p-4 md:p-5 flex items-center justify-between gap-3 ${
        isRight ? 'sm:flex-row-reverse' : ''
      } ${dividerClass} ${surfaceClass}`}
    >
      <div className={`min-w-0 flex-1 space-y-2 ${isRight ? 'sm:text-right sm:flex sm:flex-col sm:items-end' : ''}`}>
        {players.length > 0 ? (
          <div className={`flex items-center gap-1.5 shrink-0 ${isRight ? 'sm:justify-end' : ''}`}>
            {players.slice(0, 2).map((player) => (
              <MemberAvatar
                key={player.id}
                name={player.name}
                photoUrl={player.photoUrl}
                size="sm"
              />
            ))}
          </div>
        ) : null}
        <p
          title={name}
          className={`text-base sm:text-lg xl:text-xl font-extrabold leading-snug break-words line-clamp-2 ${nameColor}`}
        >
          {name}
        </p>
        <span className={`block text-caption font-bold ${sideLabelColor}`}>
          {isRight ? 'Team B' : 'Team A'}
        </span>
      </div>

      <div className={`flex flex-col items-center gap-2 shrink-0 ${isRight ? 'sm:pl-6' : 'sm:pr-6'}`}>
        {liveActive ? (
          <>
            <div
              className={`rounded-2xl border-2 px-5 py-3.5 md:px-7 md:py-5 min-w-[6rem] md:min-w-[7.75rem] xl:min-w-[9rem] text-center ${scoreBoxClass}`}
            >
              <span className={`text-6xl md:text-7xl xl:text-8xl font-black tabular-nums leading-none ${scoreColor}`}>
                {score}
              </span>
            </div>
            <ServeSlot
              active={isServing}
              serverNumber={serverNumber}
              showServerNumber={showServerNumber}
              testId={testId}
            />
          </>
        ) : (
          <span className={`text-subtitle font-semibold ${isDay ? 'text-slate-600' : 'text-slate-300'}`}>
            On court
          </span>
        )}
      </div>
    </div>
  )
}

/**
 * Full-screen 16:9 Split-Court Showdown (Option B) venue TV / LED wall shared by
 * Tournament TV and Open Play Watch. Supports Night & Day modes, flat high-contrast
 * bRineLy styling, long-name wrapping, inward-facing scores, and a single-line Up next bar.
 */
export function BigScreenCourtWall({
  clubName,
  clubLogoUrl,
  eyebrow,
  title,
  clockText,
  matches,
  upNextLabel = 'Up next',
  upNextItems = [],
  emptyTitle = 'No live matches on court right now',
  emptySubtitle = 'Scores appear here automatically as soon as a scorer starts a match.',
  onExit,
  exitLabel = 'Standard view',
  headerControls,
  extraSection,
  theme,
  onThemeChange,
  recentResults = [],
  resultsReady = true,
  resultsScopeKey = '',
  winnerDurationMs = 12000,
}: {
  clubName: string
  clubLogoUrl?: string | null
  eyebrow?: string | null
  title: string
  clockText?: string | null
  matches: BigScreenCourtMatch[]
  upNextLabel?: string
  upNextItems?: BigScreenUpNextItem[]
  upNextEmptyText?: string
  emptyTitle?: string
  emptySubtitle?: string
  onExit: () => void
  exitLabel?: string
  headerControls?: ReactNode
  extraSection?: ReactNode
  theme?: 'night' | 'day'
  onThemeChange?: (next: 'night' | 'day') => void
  recentResults?: BigScreenWinnerAnnouncement[]
  resultsReady?: boolean
  resultsScopeKey?: string
  winnerDurationMs?: number
}) {
  const wallRef = useRef<HTMLDivElement>(null)
  const initializedScopeRef = useRef<string | null>(null)
  const seenResultIdsRef = useRef<Set<string>>(new Set())
  const [internalTheme, setInternalTheme] = useState<'night' | 'day'>('night')
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [winnerQueue, setWinnerQueue] = useState<BigScreenWinnerAnnouncement[]>([])

  const activeTheme = theme ?? internalTheme
  const isDay = activeTheme === 'day'
  const activeWinner = winnerQueue[0] ?? null
  const activeWinnerId = activeWinner?.id ?? null
  const activeWinnerTier: 'champion' | 'match' = activeWinner?.isChampion ? 'champion' : 'match'
  const confettiPalette = activeWinner?.isChampion ? CHAMPION_CONFETTI_COLORS : MATCH_CONFETTI_COLORS

  const canFullscreen =
    typeof document !== 'undefined'
    && typeof document.fullscreenEnabled === 'boolean'
    && document.fullscreenEnabled

  useEffect(() => {
    if (typeof document === 'undefined') return
    const handleChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement))
    }
    document.addEventListener('fullscreenchange', handleChange)
    return () => document.removeEventListener('fullscreenchange', handleChange)
  }, [])

  useEffect(() => {
    if (!resultsReady) return
    if (initializedScopeRef.current !== resultsScopeKey) {
      initializedScopeRef.current = resultsScopeKey
      seenResultIdsRef.current = new Set(recentResults.map((item) => item.id))
      return
    }
    const newlyCompleted = recentResults.filter((item) => !seenResultIdsRef.current.has(item.id))
    if (newlyCompleted.length === 0) return

    for (const item of newlyCompleted) {
      seenResultIdsRef.current.add(item.id)
    }

    const ordered = [...newlyCompleted].sort((a, b) => {
      const aTime = a.completedAt ? Date.parse(a.completedAt) : Number.NaN
      const bTime = b.completedAt ? Date.parse(b.completedAt) : Number.NaN
      if (Number.isFinite(aTime) && Number.isFinite(bTime)) {
        return aTime - bTime
      }
      return 0
    })

    setWinnerQueue((current) => {
      const existingIds = new Set(current.map((item) => item.id))
      const additions = ordered.filter((item) => !existingIds.has(item.id))
      return additions.length > 0 ? [...current, ...additions] : current
    })
  }, [recentResults, resultsReady, resultsScopeKey])

  useEffect(() => {
    if (!activeWinnerId) return
    const timer = window.setTimeout(() => {
      setWinnerQueue((current) => current.slice(1))
    }, winnerDurationMs)
    return () => window.clearTimeout(timer)
  }, [activeWinnerId, winnerDurationMs])

  useEffect(() => {
    if (!activeWinnerId) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setWinnerQueue((current) => current.slice(1))
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activeWinnerId])

  function dismissActiveWinner() {
    setWinnerQueue((current) => current.slice(1))
  }

  function replayLastWinner() {
    if (recentResults.length === 0) return
    setWinnerQueue([recentResults[0]])
  }

  function handleToggleTheme() {
    const next: 'night' | 'day' = isDay ? 'night' : 'day'
    if (onThemeChange) onThemeChange(next)
    else setInternalTheme(next)
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen()
      } else if (wallRef.current && typeof wallRef.current.requestFullscreen === 'function') {
        await wallRef.current.requestFullscreen()
      }
    } catch {
      // Ignore fullscreen rejections (e.g. unsupported browser or blocked gesture).
    }
  }

  const tickerDurationSec = Math.max(18, upNextItems.length * 7)

  const controlBtnClass = isDay
    ? 'border-slate-300 bg-white text-[#0b2a5b] hover:bg-slate-100'
    : 'border-[#334155] bg-[#0f172a] text-white hover:bg-slate-800'

  return (
    <div
      ref={wallRef}
      aria-label="Big screen live court wall"
      data-wall-theme={activeTheme}
      className={`min-h-screen flex flex-col p-4 md:p-6 gap-4 ${
        isDay ? 'bg-[#fafaf7] text-[#0b2a5b]' : 'bg-[#040e21] text-white'
      }`}
    >
      <header
        className={`flex flex-wrap items-center justify-between gap-3 border-b pb-3.5 ${
          isDay ? 'border-slate-300' : 'border-[#1e3a6d]'
        }`}
      >
        <div className="flex items-center gap-3 md:gap-4 min-w-0">
          <ClubBadge name={clubName} size="large" logoUrl={clubLogoUrl} />
          <div
            className={`hidden sm:block h-9 w-px shrink-0 ${isDay ? 'bg-slate-300' : 'bg-[#1e3a6d]'}`}
            aria-hidden
          />
          <div className="min-w-0">
            <p className={`text-body font-semibold truncate ${isDay ? 'text-[#0369a1]' : 'text-emerald-300'}`}>
              {eyebrow ? `${clubName} · ${eyebrow}` : clubName}
            </p>
            <h1 className="text-xl md:text-3xl font-black tracking-tight truncate">
              {title}
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {clockText ? (
            <p className={`text-lg md:text-xl font-extrabold tabular-nums mr-1 ${isDay ? 'text-[#0b2a5b]' : 'text-[#bae6fd]'}`}>
              {clockText}
            </p>
          ) : null}
          {headerControls}
          {recentResults.length > 0 ? (
            <button
              type="button"
              onClick={replayLastWinner}
              className={`control-feedback inline-flex min-h-12 items-center gap-2 rounded-xl border px-3.5 text-body font-semibold ${controlBtnClass}`}
            >
              {recentResults[0]?.isChampion ? <Trophy size={18} aria-hidden /> : <Award size={18} aria-hidden />}
              <span>Last winner</span>
            </button>
          ) : null}
          <button
            type="button"
            aria-pressed={isDay}
            onClick={handleToggleTheme}
            className={`control-feedback inline-flex min-h-12 items-center gap-2 rounded-xl border px-3.5 text-body font-semibold ${controlBtnClass}`}
          >
            {isDay ? <Moon size={18} aria-hidden /> : <Sun size={18} aria-hidden />}
            <span>{isDay ? 'Night mode' : 'Day mode'}</span>
          </button>
          {canFullscreen ? (
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className={`control-feedback inline-flex min-h-12 items-center gap-2 rounded-xl border px-3.5 text-body font-semibold ${controlBtnClass}`}
            >
              {isFullscreen ? <Minimize2 size={18} aria-hidden /> : <Maximize2 size={18} aria-hidden />}
              <span>{isFullscreen ? 'Exit full screen' : 'Full screen'}</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={onExit}
            className={`control-feedback inline-flex min-h-12 items-center rounded-xl border px-4 text-body font-semibold ${
              isDay
                ? 'border-[#0b2a5b] bg-[#0b2a5b] text-white hover:bg-[#075985]'
                : 'border-[#334155] bg-[#1e293b] text-white hover:bg-slate-700'
            }`}
          >
            {exitLabel}
          </button>
        </div>
      </header>

      <main className="flex-1 flex flex-col justify-center gap-5">
        {matches.length === 0 ? (
          <section
            className={`rounded-3xl border p-8 text-center space-y-2 max-w-2xl mx-auto w-full ${
              isDay ? 'border-slate-300 bg-white text-[#0b2a5b]' : 'border-[#1e3a6d] bg-[#07152c] text-white'
            }`}
          >
            <p className="text-title md:text-2xl font-bold">{emptyTitle}</p>
            <p className={`text-body ${isDay ? 'text-[#475467]' : 'text-slate-300'}`}>{emptySubtitle}</p>
          </section>
        ) : (
          <section aria-label="Live courts" className={gridClassForCount(matches.length)}>
            {matches.map((match) => {
              const serverNum: 1 | 2 = match.serverNumber === 2 ? 2 : 1
              const ruleText = [match.ruleLabel, match.setLabel].filter(Boolean).join(' · ')
              return (
                <article
                  key={match.id}
                  className={`rounded-3xl border-2 overflow-hidden flex flex-col ${
                    isDay
                      ? 'border-[#0b2a5b] bg-white text-[#0b2a5b]'
                      : 'border-[#1e3a6d] bg-[#07152c] text-white'
                  }`}
                >
                  <div
                    className={`px-4 py-2.5 md:px-5 md:py-3 bg-[#0b2a5b] text-white border-b flex flex-wrap items-center justify-between gap-2 ${
                      isDay ? 'border-[#0369a1]' : 'border-[#38bdf8]/30'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="rounded-lg bg-[#0284c7] px-3 py-1 text-subtitle font-black text-white">
                        {match.courtName}
                      </span>
                      {match.locationLabel ? (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-[#38bdf8]/40 bg-[#061836] px-2.5 py-1 text-caption font-bold text-[#bae6fd]">
                          <MapPin size={13} aria-hidden />
                          <span>{match.locationLabel}</span>
                        </span>
                      ) : null}
                      {match.roundLabel ? (
                        <span className="text-subtitle font-bold text-white">{match.roundLabel}</span>
                      ) : null}
                      {match.divisionLabel ? (
                        <span className="text-body text-[#bae6fd] truncate">{match.divisionLabel}</span>
                      ) : null}
                      {match.featured ? (
                        <span className="pill bg-amber-400 text-amber-950 font-bold inline-flex items-center gap-1">
                          <Star size={12} aria-hidden />
                          Featured
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400 px-3 py-0.5 text-caption font-black text-emerald-950">
                        <span className="h-2 w-2 rounded-full bg-emerald-950" aria-hidden />
                        Live
                      </span>
                      {ruleText ? (
                        <span className="text-caption font-semibold text-[#bae6fd]">{ruleText}</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="relative grid grid-cols-1 sm:grid-cols-2 flex-1">
                    <div
                      aria-hidden
                      className={`hidden sm:flex absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-10 h-11 w-11 rounded-full border-2 items-center justify-center font-black text-body ${
                        isDay
                          ? 'bg-[#0b2a5b] border-[#0284c7] text-white'
                          : 'bg-[#061836] border-[#38bdf8] text-[#e0f2fe]'
                      }`}
                    >
                      VS
                    </div>

                    <SplitTeamHalf
                      side="a"
                      name={match.teamAName}
                      players={match.teamAPlayers}
                      score={match.scoreA}
                      liveActive={match.liveActive}
                      isServing={match.servingSide === 'a'}
                      serverNumber={serverNum}
                      showServerNumber={Boolean(match.showServerNumber)}
                      isDay={isDay}
                      testId={match.serverTestIdPrefix ? `${match.serverTestIdPrefix}-a` : undefined}
                    />

                    <div
                      className={`sm:hidden flex items-center justify-center py-1 text-caption font-black ${
                        isDay ? 'bg-[#0b2a5b] text-white' : 'bg-[#061836] text-[#bae6fd]'
                      }`}
                      aria-hidden
                    >
                      VS
                    </div>

                    <SplitTeamHalf
                      side="b"
                      name={match.teamBName}
                      players={match.teamBPlayers}
                      score={match.scoreB}
                      liveActive={match.liveActive}
                      isServing={match.servingSide === 'b'}
                      serverNumber={serverNum}
                      showServerNumber={Boolean(match.showServerNumber)}
                      isDay={isDay}
                      testId={match.serverTestIdPrefix ? `${match.serverTestIdPrefix}-b` : undefined}
                    />
                  </div>

                  {match.liveActive && match.servingSide ? (
                    (() => {
                      const scoreCall = formatPickleballScoreCall(
                        match.scoreA,
                        match.scoreB,
                        match.servingSide,
                        serverNum,
                        Boolean(match.showServerNumber),
                      )
                      return (
                        <div
                          className={`px-4 py-2 border-t flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 ${
                            isDay
                              ? 'border-slate-200 bg-slate-50 text-[#0b2a5b]'
                              : 'border-[#1e3a6d] bg-[#061836] text-white'
                          }`}
                        >
                          <span
                            className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-subtitle font-black tabular-nums ${
                              isDay
                                ? 'bg-[#0b2a5b] text-white'
                                : 'border border-[#38bdf8]/50 bg-[#0b2a5b] text-[#e0f2fe]'
                            }`}
                            aria-label={`Score call ${scoreCall}`}
                          >
                            <span className={`text-caption font-bold ${isDay ? 'text-[#bae6fd]' : 'text-[#7dd3fc]'}`}>
                              Call
                            </span>
                            <span>{scoreCall}</span>
                          </span>
                          {match.completedSets && match.completedSets.length > 0 ? (
                            <span className="inline-flex flex-wrap items-center gap-1.5 text-caption tabular-nums">
                              {match.setsA != null && match.setsB != null ? (
                                <span className="font-bold">Sets: {match.setsA}–{match.setsB}</span>
                              ) : null}
                              {match.completedSets.map((setScore, idx) => (
                                <span
                                  key={idx}
                                  className={`rounded px-2 py-0.5 font-semibold ${
                                    isDay ? 'bg-slate-200 text-[#0b2a5b]' : 'bg-slate-800 text-slate-200'
                                  }`}
                                >
                                  S{idx + 1}: {setScore.a}–{setScore.b}
                                </span>
                              ))}
                            </span>
                          ) : null}
                        </div>
                      )
                    })()
                  ) : match.completedSets && match.completedSets.length > 0 ? (
                    <div
                      className={`px-4 py-2 border-t flex flex-wrap items-center gap-2 text-caption tabular-nums ${
                        isDay
                          ? 'border-slate-200 bg-slate-50 text-[#0b2a5b]'
                          : 'border-[#1e3a6d] bg-[#061836] text-slate-200'
                      }`}
                    >
                      {match.setsA != null && match.setsB != null ? (
                        <span className="font-bold">Sets: {match.setsA}–{match.setsB}</span>
                      ) : null}
                      {match.completedSets.map((setScore, idx) => (
                        <span
                          key={idx}
                          className={`rounded px-2 py-0.5 font-semibold ${
                            isDay ? 'bg-slate-200 text-[#0b2a5b]' : 'bg-slate-800 text-slate-200'
                          }`}
                        >
                          S{idx + 1}: {setScore.a}–{setScore.b}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </article>
              )
            })}
          </section>
        )}

        {extraSection}
      </main>

      {upNextItems.length > 0 ? (
        <footer
          aria-label={upNextLabel}
          className={`rounded-xl px-3.5 py-2 flex items-center gap-3 overflow-hidden whitespace-nowrap text-body ${
            isDay
              ? 'bg-[#0b2a5b] text-white'
              : 'border border-[#1e3a6d] bg-[#0b1b36] text-white'
          }`}
        >
          <span className="rounded-md bg-[#0284c7] px-2.5 py-0.5 text-caption font-black text-white shrink-0">
            {upNextLabel}
          </span>
          <div className="min-w-0 flex-1 overflow-hidden">
            <div
              className="big-screen-ticker-track"
              style={{ animationDuration: `${tickerDurationSec}s` }}
            >
              {[0, 1].map((copyIdx) => (
                <div
                  key={copyIdx}
                  aria-hidden={copyIdx === 1 ? true : undefined}
                  className="flex shrink-0 items-center gap-6 pr-8"
                >
                  {upNextItems.map((item) => (
                    <span key={`${copyIdx}-${item.id}`} className="inline-flex items-center gap-2 shrink-0">
                      <span className="text-slate-400" aria-hidden>·</span>
                      {item.meta ? (
                        <span className="text-caption font-semibold text-[#bae6fd]">{item.meta}</span>
                      ) : null}
                      <span className="text-caption font-bold text-white">{item.label}</span>
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </footer>
      ) : null}

      {activeWinner ? (
        <div
          data-testid="big-screen-winner-spotlight"
          data-theme={activeTheme}
          data-tier={activeWinnerTier}
          role="dialog"
          aria-modal="false"
          aria-label={`${activeWinner.headline}: ${activeWinner.winnerTeamName}`}
          className="big-screen-winner-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 md:p-8"
          onClick={(event) => {
            if (event.target === event.currentTarget) dismissActiveWinner()
          }}
        >
          <div
            data-theme={activeTheme}
            data-tier={activeWinnerTier}
            className={`big-screen-winner-card w-full max-w-3xl rounded-3xl ${
              isDay ? 'text-[#0b2a5b]' : 'text-white'
            }`}
          >
            <div aria-hidden>
              {CONFETTI_SLOTS.map((piece, idx) => (
                <span
                  key={idx}
                  className="big-screen-confetti-piece"
                  style={
                    {
                      left: piece.left,
                      backgroundColor: confettiPalette[idx % confettiPalette.length],
                      animationDelay: piece.delay,
                      animationDuration: piece.duration,
                      '--confetti-drift': piece.drift,
                      '--confetti-rot': piece.rot,
                    } as CSSProperties
                  }
                />
              ))}
            </div>

            <div className="relative z-10 flex flex-col gap-5 p-5 sm:p-8">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {activeWinner.courtName ? (
                    <span className="rounded-lg bg-[#0284c7] px-3 py-1 text-subtitle font-black text-white">
                      {activeWinner.courtName}
                    </span>
                  ) : null}
                  {activeWinner.locationLabel ? (
                    <span
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-caption font-bold ${
                        isDay
                          ? 'border-slate-300 bg-white text-[#0b2a5b]'
                          : 'border-[#38bdf8]/40 bg-[#061836] text-[#bae6fd]'
                      }`}
                    >
                      <MapPin size={13} aria-hidden />
                      <span>{activeWinner.locationLabel}</span>
                    </span>
                  ) : null}
                  {activeWinner.roundLabel ? (
                    <span className={`text-subtitle font-bold ${isDay ? 'text-[#0b2a5b]' : 'text-white'}`}>
                      {activeWinner.roundLabel}
                    </span>
                  ) : null}
                  {activeWinner.divisionLabel ? (
                    <span className={`text-body truncate ${isDay ? 'text-[#0369a1]' : 'text-[#bae6fd]'}`}>
                      {activeWinner.divisionLabel}
                    </span>
                  ) : null}
                  {winnerQueue.length > 1 ? (
                    <span
                      className={`pill font-bold tabular-nums ${
                        isDay ? 'bg-[#e0f2fe] text-[#0b2a5b]' : 'bg-[#1e3a6d] text-[#bae6fd]'
                      }`}
                    >
                      1 of {winnerQueue.length}
                    </span>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={dismissActiveWinner}
                  aria-label="Dismiss winner announcement"
                  className={`control-feedback inline-flex min-h-12 items-center gap-2 rounded-xl border px-4 text-body font-bold shrink-0 ${controlBtnClass}`}
                >
                  <X size={18} aria-hidden />
                  <span>{winnerQueue.length > 1 ? 'Next winner' : 'Dismiss'}</span>
                </button>
              </div>

              <div className="flex flex-col items-center gap-3 text-center">
                <div className="relative inline-flex items-center justify-center">
                  <span className="big-screen-trophy-ring" data-tier={activeWinnerTier} aria-hidden />
                  <span className="big-screen-trophy-crest" data-tier={activeWinnerTier}>
                    {activeWinner.isChampion ? <Trophy size={40} aria-hidden /> : <Award size={40} aria-hidden />}
                  </span>
                </div>

                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1 text-subtitle font-black ${
                    activeWinner.isChampion
                      ? 'bg-amber-400 text-amber-950'
                      : isDay
                        ? 'bg-[#0b2a5b] text-[#7dd3fc]'
                        : 'border border-[#38bdf8] bg-[#0284c7]/25 text-[#bae6fd]'
                  }`}
                >
                  <Sparkles size={16} aria-hidden />
                  <span>{activeWinner.headline}</span>
                </span>

                {activeWinner.winnerPlayers.length > 0 ? (
                  <div className="flex items-center justify-center gap-3 pt-1">
                    {activeWinner.winnerPlayers.slice(0, 2).map((player) => (
                      <MemberAvatar
                        key={player.id}
                        name={player.name}
                        photoUrl={player.photoUrl}
                        size="lg"
                      />
                    ))}
                  </div>
                ) : null}

                <h2 className="text-3xl sm:text-5xl font-black tracking-tight leading-tight break-words line-clamp-2 max-w-2xl">
                  {activeWinner.winnerTeamName}
                </h2>
              </div>

              <div className="flex flex-col items-center gap-2.5">
                <div
                  className={`rounded-2xl border-2 px-6 py-4 min-w-[14rem] text-center space-y-2 ${
                    activeWinner.isChampion
                      ? isDay
                        ? 'border-amber-500 bg-[#0b2a5b] text-white'
                        : 'border-amber-400 bg-[#030d1f] text-white'
                      : isDay
                        ? 'border-[#0284c7] bg-[#0b2a5b] text-white'
                        : 'border-[#38bdf8] bg-[#030d1f] text-white'
                  }`}
                >
                  {activeWinner.isWalkover ? (
                    <p className={`text-3xl sm:text-4xl font-black ${activeWinner.isChampion ? 'text-amber-300' : 'text-emerald-300'}`}>
                      Walkover win
                    </p>
                  ) : activeWinner.winnerScore != null && activeWinner.opponentScore != null ? (
                    <p className="text-4xl sm:text-6xl font-black tabular-nums leading-none flex items-center justify-center gap-3">
                      <span className={activeWinner.isChampion ? 'text-amber-300' : 'text-emerald-300'}>
                        {activeWinner.winnerScore}
                      </span>
                      <span className="text-slate-400" aria-hidden>–</span>
                      <span className="text-white">{activeWinner.opponentScore}</span>
                    </p>
                  ) : (
                    <p className={`text-3xl sm:text-4xl font-black ${activeWinner.isChampion ? 'text-amber-300' : 'text-emerald-300'}`}>
                      Final
                    </p>
                  )}

                  {activeWinner.setScores && activeWinner.setScores.length > 0 ? (
                    <div className="flex flex-wrap items-center justify-center gap-1.5 text-caption tabular-nums">
                      {activeWinner.setScores.map((setScore, idx) => (
                        <span
                          key={idx}
                          className="rounded bg-slate-800 px-2.5 py-0.5 font-semibold text-slate-200"
                        >
                          S{idx + 1}: {setScore.winner}–{setScore.opponent}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>

                <p className={`text-subtitle font-semibold ${isDay ? 'text-[#475467]' : 'text-[#bae6fd]'}`}>
                  def. {activeWinner.opponentTeamName}
                </p>
              </div>
            </div>

            <div className="h-1 w-full overflow-hidden bg-slate-800/40" aria-hidden>
              <div
                key={activeWinner.id}
                data-tier={activeWinnerTier}
                className="big-screen-winner-progress"
                style={{ animationDuration: `${winnerDurationMs}ms` }}
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
