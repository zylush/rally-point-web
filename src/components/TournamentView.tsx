import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Calendar, Check, ChevronRight, Crown, FileText, RotateCcw, Shuffle, Trophy, Users, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { MatchTeamRow } from './LeaderboardView'
import { MatchScorecardModal } from './MatchScorecardModal'
import { MemberAvatar } from './MemberIdentity'
import { LoadingShapes, SkeletonCard, SkeletonLine, SkeletonRows } from './Skeleton'
import { StandingsTable } from './StandingsTable'
import { TournamentProgressionView } from './TournamentProgressionView'
import { formatTournamentType, isQueueLikeFormat, isStructuredTeamFormat } from '../lib/tournamentFormats'
import { stagger } from '../lib/motion'
import { useModalDialog } from '../lib/useModalDialog'
import type {
  Court,
  LeaderboardEntry,
  LeaderboardPlayerSummary,
  MatchSide,
  PublicTournamentClub,
  ScoreTournamentMatchInput,
  TournamentDetail,
  TournamentEntry,
  TournamentEventSummary,
  TournamentMatch,
  TournamentMatchFormat,
  TournamentPoolStandings,
  TournamentSetScore,
  TournamentStatus,
  TournamentSummary,
  TournamentTeamStanding,
} from '../types'
import { fmtDateTime, peso } from '../types'

function playerLabel(player: Pick<LeaderboardPlayerSummary, 'full_name' | 'nickname'>) {
  return player.nickname?.trim() ? player.nickname.trim() : player.full_name
}

function teamDisplay(players: LeaderboardPlayerSummary[], fallbackName?: string | null) {
  if (players.length > 0) return players.map(playerLabel).join(' / ')
  return fallbackName?.trim() || 'Waiting on winner'
}

function playerCount(count: number) {
  return `${count} ${count === 1 ? 'player' : 'players'}`
}

function tournamentStatusBadge(status: TournamentStatus, dark = false): { label: string; className: string } {
  if (status === 'live') {
    return { label: 'Live', className: dark ? 'bg-emerald-500 text-emerald-950' : 'pill-ok' }
  }
  if (status === 'setup') {
    return { label: 'Setup', className: dark ? 'bg-sky-400 text-slate-950' : 'pill-brand' }
  }
  if (status === 'completed') {
    return { label: 'Finished', className: dark ? 'bg-slate-700 text-slate-100' : 'bg-slate-200 text-slate-800' }
  }
  return { label: 'Cancelled', className: dark ? 'bg-amber-400 text-amber-950' : 'pill-warn' }
}

function TournamentLoading({ dark }: { dark: boolean }) {
  if (dark) {
  return (
      <LoadingShapes label="Loading tournament…" tone="dark">
        <div className="space-y-3" aria-hidden>
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-2">
            <div className="h-5 w-32 rounded-lg bg-slate-800" />
            <div className="h-4 w-48 rounded-lg bg-slate-800" />
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {[0, 1].map((key) => (
              <div key={key} className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-2">
                <div className="h-4 w-24 rounded-lg bg-slate-800" />
                <div className="h-6 w-40 rounded-lg bg-slate-800" />
                <div className="h-6 w-40 rounded-lg bg-slate-800" />
              </div>
            ))}
          </div>
        </div>
      </LoadingShapes>
    )
  }
  return (
    <LoadingShapes label="Loading tournament…">
      <div className="space-y-4" aria-hidden>
        <SkeletonCard className="space-y-2">
          <SkeletonLine size="title" className="w-2/3" />
          <SkeletonLine className="w-1/2" />
        </SkeletonCard>
        <SkeletonCard>
          <SkeletonRows count={4} />
        </SkeletonCard>
      </div>
    </LoadingShapes>
  )
}

export function TournamentListCard({
  tournament,
  to,
  club,
}: {
  tournament: TournamentSummary
  to: string
  /** On the all-clubs Tournaments page: the club it is played at. */
  club?: { name: string, city?: string | null }
}) {
  const showRegMeta = tournament.status === 'setup' && Boolean(tournament.registration_open)
  const feeLabel = (tournament.fee_mode ?? 'free') !== 'free' && Number(tournament.entry_fee_php ?? 0) > 0
    ? peso(Number(tournament.entry_fee_php ?? 0))
    : 'Free'
  const capLabel = tournament.max_entries != null
    ? `${tournament.confirmed_slots ?? 0}/${tournament.max_entries}`
    : null

  return (
    <Link
      to={to}
      className="control-feedback card flex items-center gap-3 p-3.5"
    >
      <span className="action-tile-icon shrink-0 max-sm:hidden!" aria-hidden>
        {isQueueLikeFormat(tournament.format) ? <Shuffle size={20} /> : <Trophy size={20} />}
      </span>
      <div className="min-w-0 flex-1">
        <TournamentNameAndStatus tournament={tournament} />
        {club ? (
          <p className="text-body font-semibold text-ink">
            {club.name}
            {club.city ? <span className="font-normal text-muted"> · {club.city}</span> : null}
            {tournament.venue_name && tournament.venue_name !== club.name
              ? <span className="font-normal text-muted"> · {tournament.venue_name}</span>
              : null}
          </p>
        ) : tournament.venue_name ? (
          <p className="text-body text-muted">{tournament.venue_name}</p>
        ) : null}
        <p className="text-body text-muted">
          {formatTournamentType(tournament.format, tournament.team_size, tournament.match_format)} · {playerCount(tournament.player_count)}
          {showRegMeta ? ` · ${feeLabel}${capLabel ? ` · ${capLabel}` : ''}` : ''}
          {tournament.status === 'setup'
            ? ''
            : ` · ${tournament.completed_matches} ${tournament.completed_matches === 1 ? 'game' : 'games'} done`}
        </p>
        {tournament.champion_label ? (
          <p className="text-body font-semibold text-ink">Champion: {tournament.champion_label}</p>
        ) : null}
      </div>
      <ChevronRight size={20} className="shrink-0 text-muted" aria-hidden />
    </Link>
  )
}

export function TournamentEventListCard({
  event,
  to,
  club,
}: {
  event: TournamentEventSummary
  to: string
  club?: PublicTournamentClub
}) {
  const status = tournamentStatusBadge(event.status, false)
  const categories = event.categories ?? []
  const divisions = event.divisions ?? []
  const shownDivisions = divisions.slice(0, 4)
  const hiddenCount = Math.max(0, divisions.length - shownDivisions.length)
  const categoryCount = event.category_count ?? categories.length
  const categoryText = categoryCount > 0
    ? `${categoryCount} ${categoryCount === 1 ? 'category' : 'categories'} · `
    : ''
  const divisionText = `${categoryText}${event.division_count} ${event.division_count === 1 ? 'division' : 'divisions'}`

  return (
    <Link
      to={to}
      className="control-feedback card flex items-center gap-3 p-3.5"
    >
      <span className="action-tile-icon shrink-0 max-sm:hidden!" aria-hidden>
        <Calendar size={20} />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <p className="min-w-0 text-title font-semibold text-ink">{event.title}</p>
          <span className={`pill ${status.className}`}>{status.label}</span>
        </div>
        {club ? (
          <p className="text-body font-semibold text-ink">
            {club.name}
            {club.city ? <span className="font-normal text-muted"> · {club.city}</span> : null}
            {event.venue_name && event.venue_name !== club.name
              ? <span className="font-normal text-muted"> · {event.venue_name}</span>
              : null}
          </p>
        ) : event.venue_name ? (
          <p className="text-body text-muted">{event.venue_name}</p>
        ) : null}
        <p className="text-body text-muted">
          {divisionText} · {playerCount(event.total_players)}
          {event.scheduled_at ? ` · ${fmtDateTime(event.scheduled_at)}` : ''}
        </p>
        {categories.length > 0 && !(categories.length === 1 && categories[0].name.toLowerCase() === 'general') ? (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {categories.slice(0, 4).map((cat) => (
              <span key={cat.id} className="pill bg-brand-50 text-brand-800">
                {cat.name} ({cat.division_count})
              </span>
            ))}
            {categories.length > 4 ? (
              <span className="pill bg-slate-100 text-muted">+{categories.length - 4} more</span>
            ) : null}
          </div>
        ) : shownDivisions.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {shownDivisions.map((div) => (
              <span key={div.id} className="pill bg-slate-100 text-slate-800">
                {div.division_label ?? div.title}
              </span>
            ))}
            {hiddenCount > 0 ? (
              <span className="pill bg-slate-100 text-muted">+{hiddenCount} more</span>
            ) : null}
          </div>
        ) : null}
      </div>
      <ChevronRight size={20} className="shrink-0 text-muted" aria-hidden />
    </Link>
  )
}

/** The event's name with its one status, on the same line where both fit. */
function TournamentNameAndStatus({ tournament }: { tournament: TournamentSummary }) {
  const status = tournamentStatusBadge(tournament.status, false)
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <p className="min-w-0 text-title font-semibold text-ink">{tournament.title}</p>
      <span className={`pill ${status.className}`}>{status.label}</span>
      {tournament.status === 'setup' && tournament.registration_open ? (
        <span className="pill pill-ok">Registration open</span>
      ) : null}
    </div>
  )
}

export function ClubTournamentsPreviewCard({
  clubSlug,
  clubName,
  tournaments,
  index = 0,
}: {
  clubSlug: string
  clubName: string
  tournaments: TournamentSummary[] | null
  index?: number
}) {
  const shown = tournaments?.slice(0, 3) ?? []
  if (shown.length === 0) {
  return (
      <section
        className="enter-rise card play-empty"
        style={stagger(index)}
        aria-labelledby="club-tournaments-preview-heading"
      >
        <div className="min-w-0 flex-1">
          <h2 id="club-tournaments-preview-heading" className="text-title font-semibold text-ink">Tournaments</h2>
          <p className="text-body text-muted">No tournaments listed right now.</p>
        </div>
        <Link to={`/clubs/${clubSlug}/tournaments`} className="control-feedback play-quiet" aria-label="Open tournaments">
          Open <ChevronRight size={18} aria-hidden />
        </Link>
      </section>
    )
  }
  return (
    <section
      className="enter-rise card p-4 space-y-3 sm:p-5"
      style={stagger(index)}
      aria-labelledby="club-tournaments-preview-heading"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="club-tournaments-preview-heading" className="text-heading-3 font-semibold text-ink">
            Tournaments
          </h2>
          <p className="text-subtitle font-normal text-muted">
            Live brackets & queue mixers · {clubName}
          </p>
        </div>
        <Shuffle size={22} className="shrink-0 text-brand-700 mt-1" aria-hidden />
      </div>

      <div className="divide-y divide-line">
        {shown.map((t) => (
          <Link
            key={t.id}
            to={`/clubs/${clubSlug}/tournaments/${t.id}`}
            className="control-feedback flex items-center justify-between gap-3 py-2.5"
          >
            <div className="min-w-0 flex-1">
              <TournamentNameAndStatus tournament={t} />
              <p className="text-body text-muted">
                {formatTournamentType(t.format, t.team_size, t.match_format)} · {playerCount(t.player_count)}
                {t.champion_label ? ` · Winner: ${t.champion_label}` : ''}
              </p>
            </div>
            <ChevronRight size={20} className="shrink-0 text-muted" aria-hidden />
          </Link>
        ))}
      </div>

      <Link
        to={`/clubs/${clubSlug}/tournaments`}
        className="btn-secondary"
      >
        <span>See all tournaments</span>
        <ChevronRight size={16} aria-hidden />
      </Link>
    </section>
  )
}

function TournamentMatchCard({
  match,
  dark,
  isLive,
  canScore,
  courts,
  matchFormat,
  teamSize,
  showRound,
  showCancel,
  onScore,
  onLiveScore,
  onAssignCourt,
  onCancelQueueMatch,
  onUndoResult,
}: {
  match: TournamentMatch
  dark: boolean
  isLive: boolean
  canScore: boolean
  courts: Court[]
  matchFormat?: TournamentMatchFormat
  teamSize?: 1 | 2
  /** Off in a bracket, where the round is the heading above. */
  showRound: boolean
  showCancel: boolean
  onScore?: (match: TournamentMatch) => void
  onLiveScore?: (match: TournamentMatch) => void
  onAssignCourt?: (matchId: string, courtId: string | null) => Promise<void>
  onCancelQueueMatch?: (matchId: string) => Promise<void>
  /** Scorers only: undo a finished result (the match can be scored again). */
  onUndoResult?: (matchId: string) => Promise<void>
}) {
  const [busyAction, setBusyAction] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [confirmUndo, setConfirmUndo] = useState(false)
  const [scorecardOpen, setScorecardOpen] = useState(false)
  const isCompleted = match.status === 'completed'
  const isBye = match.status === 'bye'
  const isPlaying = match.status === 'playing'
  const isReady = match.status === 'ready'
  const isActive = isReady || isPlaying
  const hasScore = match.score_a != null && match.score_b != null
  const displayScoreA = hasScore ? match.score_a : isPlaying ? Number(match.live_score_a ?? 0) : null
  const displayScoreB = hasScore ? match.score_b : isPlaying ? Number(match.live_score_b ?? 0) : null
  const teamALabel = teamDisplay(match.team_a_players, match.team_a_name)
  const teamBLabel = isBye
    ? 'BYE (advances)'
    : teamDisplay(match.team_b_players, match.team_b_name)
  const hasTeams = (match.team_a_players.length > 0 || Boolean(match.team_a_id))
    && (match.team_b_players.length > 0 || Boolean(match.team_b_id))
  const canScoreThis = Boolean(isLive && canScore && !dark && isActive && onScore && hasTeams)
  const canLiveScoreThis = Boolean(isLive && canScore && !dark && isActive && onLiveScore && hasTeams)
  const kingStreak = match.stage === 'kotc' ? Number(match.match_meta?.king_streak ?? 0) : 0
  const setScores = (match.set_scores && match.set_scores.length > 0)
    ? match.set_scores
    : isPlaying
      ? (match.live_completed_sets ?? [])
      : []

  async function runCardAction(action: () => Promise<void>, fallback: string) {
    if (busyAction) return
    setBusyAction(true)
    setActionError(null)
    try {
      await action()
      setConfirmUndo(false)
    } catch (cause) {
      const message = (cause as { message?: unknown } | null)?.message
      setActionError(typeof message === 'string' && message ? message : fallback)
    } finally {
      setBusyAction(false)
    }
  }

  async function handleCourtChange(nextCourtId: string) {
    if (!onAssignCourt) return
    await runCardAction(() => onAssignCourt(match.id, nextCourtId || null), 'The court could not be changed.')
  }

  async function handleCancel() {
    if (!onCancelQueueMatch) return
    await runCardAction(() => onCancelQueueMatch(match.id), 'The game could not be cancelled.')
  }

  async function handleUndo() {
    if (!onUndoResult) return
    await runCardAction(() => onUndoResult(match.id), 'The result could not be undone.')
  }

  const canUndoThis = Boolean(canScore && !dark && isCompleted && onUndoResult)
  const canAct = Boolean(canScore && isLive && !dark && isActive)
  const canPickCourt = Boolean(canAct && onAssignCourt && courts.length > 0)
  // The picker already shows the court, so the line above doesn't repeat it.
  const courtInPicker = canPickCourt && courts.some((c) => c.id === match.court_id)
  const details = [
    showRound ? match.round_label : null,
    matchFormat === 'best_of_3' && isPlaying && match.live_set_number
      ? `Best of 3 · Set ${match.live_set_number}`
      : matchFormat === 'best_of_3' && isActive
        ? 'Best of 3'
        : null,
    courtInPicker ? null : match.court_name,
    isBye ? 'Auto advance' : null,
    match.completed_at ? fmtDateTime(match.completed_at) : null,
  ].filter(Boolean).join(' · ')

  const renderServerBadge = (side: 'a' | 'b') => {
    if (!isPlaying || match.live_serving_side !== side) return null
    const liveMode = match.live_scoring_mode ?? 'side_out'
    const showServerNum = liveMode === 'side_out' && (teamSize ?? 2) === 2
    const serverNum = match.live_server_number === 2 ? 2 : 1
    if (showServerNum) {
      return (
        <span
          className={`inline-flex min-h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-caption font-extrabold tabular-nums ${
            dark ? 'bg-emerald-400 text-emerald-950' : 'bg-emerald-600 text-white'
          }`}
          aria-label={`Serving · ${serverNum === 2 ? '2nd server' : '1st server'}`}
        >
          {serverNum}
        </span>
      )
    }
    return (
      <span className={`pill px-1.5 py-0 text-caption font-bold ${dark ? 'bg-emerald-400 text-emerald-950' : 'pill-ok'}`}>
        Serving
      </span>
    )
  }

  return (
    <article
      className={`rounded-2xl border p-3.5 space-y-1.5 ${
        dark
          ? isActive
            ? 'border-brand-500/60 bg-slate-900 text-white'
            : 'border-slate-800 bg-slate-900 text-white'
          : isPlaying
            ? 'border-emerald-400 bg-white text-ink'
            : isReady
              ? 'border-brand-300 bg-white text-ink'
              : 'border-line bg-white text-ink'
      }`}
    >
      {details || isActive || match.is_walkover || kingStreak > 0 ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {isPlaying ? (
            <span className={`pill ${dark ? 'bg-emerald-500 text-emerald-950 font-bold' : 'pill-ok'}`}>Live</span>
          ) : isReady ? (
            <span className={`pill ${dark ? 'bg-emerald-500 text-emerald-950' : 'pill-brand'}`}>Up next</span>
          ) : null}
          {isPlaying && match.is_featured_on_tv ? (
            <span className={`pill ${dark ? 'bg-amber-400 text-amber-950' : 'pill-brand'}`}>TV Spotlight</span>
          ) : null}
          {match.is_walkover ? (
            <span className={`pill ${dark ? 'bg-amber-400 text-amber-950' : 'pill-warn'}`}>Walkover</span>
          ) : null}
          {kingStreak > 0 ? (
            <span className={`pill inline-flex items-center gap-1 ${dark ? 'bg-amber-400 text-amber-950' : 'bg-amber-100 text-amber-900'}`}>
              <Crown size={12} aria-hidden />
              Defending King ({kingStreak} {kingStreak === 1 ? 'win' : 'wins'})
            </span>
          ) : null}
          {details ? <p className={dark ? 'text-subtitle text-slate-200' : 'text-body text-muted'}>{details}</p> : null}
        </div>
      ) : null}

      <div className="play-teams">
        <MatchTeamRow
          name={teamALabel}
          seed={match.team_a_seed}
          score={displayScoreA}
          serverBadge={renderServerBadge('a')}
          won={isCompleted && match.winner_side === 'a'}
          waiting={match.team_a_players.length === 0 && !match.team_a_id}
          dark={dark}
        />
        <MatchTeamRow
          name={teamBLabel}
          seed={match.team_b_seed}
          score={displayScoreB}
          serverBadge={renderServerBadge('b')}
          won={isCompleted && match.winner_side === 'b'}
          waiting={match.team_b_players.length === 0 && !match.team_b_id}
          dark={dark}
        />
      </div>

      {setScores.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 pt-0.5" aria-label="Set scores">
          {setScores.map((set, idx) => (
            <span
              key={idx}
              className={`rounded-lg px-2 py-0.5 text-caption font-semibold tabular-nums ${
                dark ? 'bg-slate-800 text-slate-200' : 'bg-slate-100 text-slate-700'
              }`}
            >
              Set {idx + 1}: {set.a}–{set.b}
            </span>
          ))}
        </div>
      ) : null}

      {canAct ? (
        <div className="action-row pt-1">
          {canPickCourt ? (
            <div className="play-court-pick">
              <label className="sr-only" htmlFor={`court-${match.id}`}>Court for {match.round_label}</label>
              <select
                id={`court-${match.id}`}
                className="input"
                value={match.court_id ?? ''}
                disabled={busyAction}
                onChange={(e) => void handleCourtChange(e.target.value)}
              >
                <option value="">No court</option>
                {courts.map((c) => (
                  <option key={c.id} value={c.id} disabled={c.status === 'maintenance' && c.id !== match.court_id}>
                    {c.status === 'maintenance' ? `${c.name} (out of service)` : c.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {isPlaying && canLiveScoreThis ? (
            <button
              type="button"
              className="btn-primary sm:min-w-0"
              disabled={busyAction}
              onClick={() => onLiveScore?.(match)}
            >
              Open live scorekeeper
            </button>
          ) : null}
          {canScoreThis ? (
            <button
              type="button"
              className={isPlaying && canLiveScoreThis ? 'btn-secondary sm:min-w-0' : 'btn-primary sm:min-w-0'}
              disabled={busyAction}
              onClick={() => onScore?.(match)}
            >
              Score match
            </button>
          ) : null}
          {!isPlaying && canLiveScoreThis ? (
            <button
              type="button"
              className="btn-secondary sm:min-w-0"
              disabled={busyAction}
              onClick={() => onLiveScore?.(match)}
            >
              Live score
            </button>
          ) : null}
          {showCancel && onCancelQueueMatch ? (
            <button
              type="button"
              className="btn-compact btn-compact-danger"
              disabled={busyAction}
              onClick={() => void handleCancel()}
            >
              Cancel game
            </button>
          ) : null}
        </div>
      ) : null}

      {canUndoThis ? (
        confirmUndo ? (
          <div className="pt-1 space-y-2" role="group" aria-label={`Undo the result of ${match.round_label}`}>
            <p className="text-body text-ink">Undo this result? The match goes back to “Up next” and can be scored again.</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-primary"
                disabled={busyAction}
                onClick={() => void handleUndo()}
              >
                Yes, undo it
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busyAction}
                onClick={() => { setConfirmUndo(false); setActionError(null) }}
              >
                Keep result
              </button>
            </div>
          </div>
        ) : (
          <div className="pt-1">
            <button
              type="button"
              className="btn-compact"
              onClick={() => { setConfirmUndo(true); setActionError(null) }}
            >
              <RotateCcw size={16} className="shrink-0" aria-hidden />
              Undo result
            </button>
          </div>
        )
      ) : null}

      {(isCompleted || isPlaying) && !isBye ? (
        <div className="pt-1 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-compact min-h-12"
            onClick={() => setScorecardOpen(true)}
          >
            <FileText size={16} className="shrink-0" aria-hidden />
            Scorecard
          </button>
        </div>
      ) : null}

      {actionError ? (
        <p role="alert" className="notice notice-error text-body">{actionError}</p>
      ) : null}

      <MatchScorecardModal
        open={scorecardOpen}
        match={match}
        onClose={() => setScorecardOpen(false)}
      />
    </article>
  )
}

export function TournamentLiveView({
  detail,
  loading = false,
  error = null,
  tone = 'light',
  courts = [],
  onRetry,
  onScoreMatch,
  onLiveScoreMatch,
  onDrawQueueMatch,
  onAssignCourt,
  onCancelQueueMatch,
  onUndoResult,
}: {
  detail: TournamentDetail | null
  loading?: boolean
  error?: string | null
  tone?: 'light' | 'dark'
  courts?: Court[]
  onRetry?: () => void
  onScoreMatch?: (match: TournamentMatch) => void
  onLiveScoreMatch?: (match: TournamentMatch) => void
  onDrawQueueMatch?: (courtId: string | null) => Promise<void>
  onAssignCourt?: (matchId: string, courtId: string | null) => Promise<void>
  onCancelQueueMatch?: (matchId: string) => Promise<void>
  onUndoResult?: (matchId: string) => Promise<void>
}) {
  const dark = tone === 'dark'
  const [tab, setTab] = useState<'main' | 'progression' | 'standings' | 'players'>('main')
  const [drawCourtId, setDrawCourtId] = useState('')
  const [drawing, setDrawing] = useState(false)
  const [drawError, setDrawError] = useState<string | null>(null)

  const tournament = detail?.tournament
  const canScore = Boolean(detail?.can_score) && !dark
  const isLive = tournament?.status === 'live'

  const myActiveMatch = useMemo(() => {
    if (!detail?.my_member_id || !detail.matches) return null
  return (
      detail.matches.find(
        (m) =>
          (m.status === 'ready' || m.status === 'playing')
          && (m.team_a_players.some((p) => p.member_id === detail.my_member_id)
            || m.team_b_players.some((p) => p.member_id === detail.my_member_id)),
      ) ?? null
    )
  }, [detail])

  function groupMatchesByRound(matches: TournamentMatch[]) {
    const byRound = new Map<number, TournamentMatch[]>()
    for (const m of matches) {
      const list = byRound.get(m.round_number) ?? []
      list.push(m)
      byRound.set(m.round_number, list)
    }
    return [...byRound.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([roundNumber, list]) => ({
        roundNumber,
        label: list[0]?.round_label ?? `Round ${roundNumber}`,
        matches: list.slice().sort((a, b) => a.match_order - b.match_order),
      }))
  }

  const singleElimRounds = useMemo(() => {
    if (!detail || detail.tournament.format !== 'single_elimination') return []
    return groupMatchesByRound(detail.matches.filter((m) => (m.stage ?? 'main') !== 'third_place'))
  }, [detail])

  const thirdPlaceMatch = useMemo(() => {
    if (!detail) return null
    return detail.matches.find((m) => m.stage === 'third_place' && m.status !== 'voided') ?? null
  }, [detail])

  const doubleElimGroups = useMemo(() => {
    if (!detail || detail.tournament.format !== 'double_elimination') {
      return { winners: [], losers: [], grandFinals: [] as TournamentMatch[] }
    }
    return {
      winners: groupMatchesByRound(detail.matches.filter((m) => m.stage === 'winners')),
      losers: groupMatchesByRound(detail.matches.filter((m) => m.stage === 'losers')),
      grandFinals: detail.matches
        .filter((m) => (m.stage === 'grand_finals' || m.stage === 'grand_finals_reset') && m.status !== 'voided')
        .slice()
        .sort((a, b) => a.round_number - b.round_number || a.match_order - b.match_order),
    }
  }, [detail])

  const roundRobinRounds = useMemo(() => {
    if (!detail || (detail.tournament.format !== 'round_robin' && detail.tournament.format !== 'swiss')) return []
    return groupMatchesByRound(detail.matches.filter((m) => m.status !== 'voided'))
  }, [detail])

  const poolsKnockoutData = useMemo(() => {
    if (!detail || detail.tournament.format !== 'pools_knockout') {
      return { pools: [] as { poolLabel: string; standings: TournamentTeamStanding[]; matches: TournamentMatch[] }[], knockoutRounds: [] as ReturnType<typeof groupMatchesByRound> }
    }
    const poolMatches = detail.matches.filter((m) => (m.stage ?? 'main') === 'pool' && m.status !== 'voided')
    const poolLabels = new Set<string>()
    for (const p of detail.pool_standings ?? []) poolLabels.add(p.pool_label)
    for (const m of poolMatches) {
      if (m.pool_label) poolLabels.add(m.pool_label)
    }
    const standingsByPool = new Map<string, TournamentTeamStanding[]>(
      (detail.pool_standings ?? []).map((p: TournamentPoolStandings) => [p.pool_label, p.standings]),
    )
    const pools = [...poolLabels]
      .sort((a, b) => a.localeCompare(b))
      .map((poolLabel) => ({
        poolLabel,
        standings: standingsByPool.get(poolLabel) ?? [],
        matches: poolMatches
          .filter((m) => m.pool_label === poolLabel)
          .slice()
          .sort((a, b) => a.round_number - b.round_number || a.match_order - b.match_order),
      }))
    const knockoutRounds = groupMatchesByRound(
      detail.matches.filter((m) => (m.stage ?? 'main') === 'main' && m.status !== 'voided'),
    )
    return { pools, knockoutRounds }
  }, [detail])

  const activeQueueMatches = useMemo(() => {
    if (!detail) return []
    return detail.matches.filter((m) => m.status === 'ready' || m.status === 'playing')
  }, [detail])

  const completedQueueMatches = useMemo(() => {
    if (!detail) return []
    return detail.matches
      .filter((m) => m.status === 'completed')
      .slice()
      .sort((a, b) => b.match_order - a.match_order)
  }, [detail])

  const entryRows: TournamentEntry[] = useMemo(() => {
    if (!detail) return []
    if (detail.entries && detail.entries.length > 0) return detail.entries
    return detail.players.map((p) => ({
      entry_id: p.entry_id ?? p.member_id,
      member_id: p.member_id,
      guest_name: p.is_guest ? p.full_name : null,
      is_guest: Boolean(p.is_guest),
      is_active: true,
      full_name: p.full_name,
      nickname: p.nickname ?? null,
      photo_path: p.photo_path ?? null,
      photo_url: p.photo_url ?? null,
    }))
  }, [detail])

  async function handleDraw() {
    if (!onDrawQueueMatch || drawing) return
    setDrawing(true)
    setDrawError(null)
    try {
      await onDrawQueueMatch(drawCourtId || null)
    } catch (cause) {
      setDrawError(cause instanceof Error && cause.message ? cause.message : 'Could not draw next match.')
    } finally {
      setDrawing(false)
    }
  }

  if (loading && !detail) return <TournamentLoading dark={dark} />
  if (error && !detail) {
  return (
      <section role="alert" className={dark ? 'rounded-2xl border border-red-800 bg-slate-900 p-4 text-red-200 space-y-3' : 'notice notice-error space-y-3'}>
        <p className="text-subtitle font-semibold">{error}</p>
        {onRetry ? (
          <button type="button" onClick={onRetry} className="btn-secondary">
            Try again
          </button>
        ) : null}
      </section>
    )
  }
  if (!detail || !tournament) {
  return (
      <section className={dark ? 'rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center text-slate-300' : 'card p-6 text-center text-slate-600'}>
        <p className="text-subtitle font-semibold">Tournament not found.</p>
      </section>
    )
  }

  const statusBadge = tournamentStatusBadge(tournament.status, dark)
  const mainTabLabel =
    tournament.format === 'single_elimination'
      ? 'Bracket'
      : tournament.format === 'double_elimination'
        ? 'Brackets'
        : tournament.format === 'round_robin'
          ? 'Matches'
          : tournament.format === 'pools_knockout'
            ? 'Pools & Bracket'
            : tournament.format === 'swiss'
              ? 'Rounds'
              : 'Live courts'
  const showTeamStandings = Boolean(
    isStructuredTeamFormat(tournament.format) && detail.team_standings && detail.team_standings.length > 0,
  )

  function renderMatchCard(m: TournamentMatch, showRound: boolean, showCancel = false) {
  return (
      <TournamentMatchCard
        key={m.id}
        match={m}
        dark={dark}
        isLive={isLive}
        canScore={canScore}
        courts={courts}
        matchFormat={tournament?.match_format}
        teamSize={tournament?.team_size}
        showRound={showRound}
        showCancel={showCancel}
        onScore={onScoreMatch}
        onLiveScore={onLiveScoreMatch}
        onAssignCourt={onAssignCourt}
        onCancelQueueMatch={onCancelQueueMatch}
        onUndoResult={onUndoResult}
      />
    )
  }

  return (
    <div className="space-y-4">
      <section className={`rounded-2xl border p-3.5 space-y-1 ${dark ? 'border-slate-800 bg-slate-900 text-white' : 'border-line bg-white'}`}>
        <p className={`text-subtitle font-semibold ${dark ? 'text-white' : 'text-ink'}`}>
          <span className={`pill mr-2 ${statusBadge.className}`}>{statusBadge.label}</span>
          {formatTournamentType(tournament.format, tournament.team_size, tournament.match_format)}
          {tournament.venue_name ? ` · ${tournament.venue_name}` : ''}
        </p>
        <p className={`text-body ${dark ? 'text-slate-300' : 'text-muted'}`}>
          {playerCount(tournament.player_count)} · {tournament.completed_matches} completed · {tournament.active_matches} active ·{' '}
          {tournament.counts_for_leaderboard ? 'Counts for club leaderboard' : 'Friendly event only'}
          {isStructuredTeamFormat(tournament.format) && tournament.team_mode === 'fixed' ? ' · Fixed teams' : ''}
        </p>
        {tournament.scheduled_at ? (
          <p className={`text-body ${dark ? 'text-slate-300' : 'text-muted'}`}>
            Starts {fmtDateTime(tournament.scheduled_at)}
          </p>
        ) : null}

        {tournament.notes ? (
          <p className={`text-body ${dark ? 'text-slate-300' : 'text-muted'}`}>{tournament.notes}</p>
        ) : null}
      </section>

      {tournament.champion_label ? (
        <section
          aria-label="Tournament champion"
          className={`rounded-2xl border p-4 flex items-center gap-3 ${
            dark ? 'border-amber-400/60 bg-amber-950/40 text-amber-100' : 'border-amber-300 bg-amber-50 text-amber-950'
          }`}
        >
          <Trophy size={24} className="shrink-0" aria-hidden />
          <div>
            <p className="text-caption font-semibold">Champion</p>
            <p className="text-title font-bold">{tournament.champion_label}</p>
          </div>
        </section>
      ) : null}

      {!dark && myActiveMatch ? (
        <section
          aria-label="Your next match"
          className="rounded-2xl border border-brand-500 bg-brand-700 text-white p-4 space-y-1"
        >
          <p className="text-caption font-semibold text-brand-100">You're up next</p>
          <p className="text-subtitle font-bold">
            {myActiveMatch.round_label}
            {myActiveMatch.court_name ? ` · ${myActiveMatch.court_name}` : ''}
          </p>
          <p className="text-body text-brand-50">
            {teamDisplay(myActiveMatch.team_a_players, myActiveMatch.team_a_name)} vs{' '}
            {teamDisplay(myActiveMatch.team_b_players, myActiveMatch.team_b_name)}
          </p>
        </section>
      ) : null}

      <div className={`text-tabs text-tabs-fill ${dark ? 'text-tabs-dark' : ''}`} role="tablist" aria-label="Tournament views">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'main'}
          onClick={() => setTab('main')}
        >
          {mainTabLabel}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'progression'}
          onClick={() => setTab('progression')}
        >
          Progression
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'standings'}
          onClick={() => setTab('standings')}
        >
          Standings
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'players'}
          onClick={() => setTab('players')}
        >
          Players ({entryRows.length})
        </button>
      </div>

      {tab === 'main' ? (
        tournament.format === 'single_elimination' ? (
          singleElimRounds.length === 0 ? (
            <section className={`rounded-2xl border p-5 text-center space-y-1 ${dark ? 'border-slate-800 bg-slate-900 text-slate-300' : 'card text-slate-600'}`}>
              <p className="text-subtitle font-semibold">No bracket draw yet</p>
              <p className="text-body">
                {tournament.status === 'setup'
                  ? 'Add players and generate the bracket draw.'
                  : 'Matches will appear once teams are paired.'}
              </p>
            </section>
          ) : (
            <div className="space-y-4">
              <div className="space-y-4 md:grid md:grid-flow-col md:auto-cols-[minmax(280px,1fr)] md:gap-4 md:space-y-0 md:overflow-x-auto md:pb-2">
                {singleElimRounds.map((round) => (
                  <section key={round.roundNumber} className="space-y-2.5">
                    <h2 className={`text-subtitle font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                      {round.label}
                    </h2>
                    <div className="space-y-2.5">
                      {round.matches.map((m) => renderMatchCard(m, false))}
                    </div>
                  </section>
                ))}
              </div>
              {thirdPlaceMatch ? (
                <section className="space-y-2.5">
                  <h2 className={`text-subtitle font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                    3rd-place Bronze match
                  </h2>
                  {renderMatchCard(thirdPlaceMatch, false)}
                </section>
              ) : null}
            </div>
          )
        ) : tournament.format === 'double_elimination' ? (
          doubleElimGroups.winners.length === 0 && doubleElimGroups.losers.length === 0 && doubleElimGroups.grandFinals.length === 0 ? (
            <section className={`rounded-2xl border p-5 text-center space-y-1 ${dark ? 'border-slate-800 bg-slate-900 text-slate-300' : 'card text-slate-600'}`}>
              <p className="text-subtitle font-semibold">No bracket draw yet</p>
              <p className="text-body">Add players and generate the double-elimination draw.</p>
            </section>
          ) : (
            <div className="space-y-5">
              {doubleElimGroups.winners.length > 0 ? (
                <section className="space-y-2.5">
                  <h2 className={`text-heading-3 font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                    Winners bracket
                  </h2>
                  <div className="space-y-4 md:grid md:grid-flow-col md:auto-cols-[minmax(280px,1fr)] md:gap-4 md:space-y-0 md:overflow-x-auto md:pb-2">
                    {doubleElimGroups.winners.map((round) => (
                      <section key={`wb-${round.roundNumber}`} className="space-y-2.5">
                        <h3 className={`text-subtitle font-bold px-1 ${dark ? 'text-slate-200' : 'text-ink'}`}>
                          {round.label}
                        </h3>
                        <div className="space-y-2.5">
                          {round.matches.map((m) => renderMatchCard(m, false))}
                        </div>
                      </section>
                    ))}
                  </div>
                </section>
              ) : null}
              {doubleElimGroups.losers.length > 0 ? (
                <section className="space-y-2.5">
                  <h2 className={`text-heading-3 font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                    Losers bracket
                  </h2>
                  <div className="space-y-4 md:grid md:grid-flow-col md:auto-cols-[minmax(280px,1fr)] md:gap-4 md:space-y-0 md:overflow-x-auto md:pb-2">
                    {doubleElimGroups.losers.map((round) => (
                      <section key={`lb-${round.roundNumber}`} className="space-y-2.5">
                        <h3 className={`text-subtitle font-bold px-1 ${dark ? 'text-slate-200' : 'text-ink'}`}>
                          {round.label}
                        </h3>
                        <div className="space-y-2.5">
                          {round.matches.map((m) => renderMatchCard(m, false))}
                        </div>
                      </section>
                    ))}
                  </div>
                </section>
              ) : null}
              {doubleElimGroups.grandFinals.length > 0 ? (
                <section className="space-y-2.5">
                  <h2 className={`text-heading-3 font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                    Grand Finals
                  </h2>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {doubleElimGroups.grandFinals.map((m) => (
                      <div key={m.id} className="space-y-1">
                        {m.stage === 'grand_finals_reset' && m.status === 'pending' ? (
                          <p className={`text-body px-1 ${dark ? 'text-slate-300' : 'text-muted'}`}>
                            Played only if the Losers bracket winner wins Grand Finals.
                          </p>
                        ) : null}
                        {renderMatchCard(m, true)}
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          )
        ) : tournament.format === 'pools_knockout' ? (
          poolsKnockoutData.pools.length === 0 && poolsKnockoutData.knockoutRounds.length === 0 ? (
            <section className={`rounded-2xl border p-5 text-center space-y-1 ${dark ? 'border-slate-800 bg-slate-900 text-slate-300' : 'card text-slate-600'}`}>
              <p className="text-subtitle font-semibold">No pool draw yet</p>
              <p className="text-body">Add players and generate pools to begin pool play.</p>
            </section>
          ) : (
            <div className="space-y-5">
              {poolsKnockoutData.pools.length > 0 ? (
                <section className="space-y-3">
                  <h2 className={`text-heading-3 font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                    Pool play
                  </h2>
                  <div className="space-y-4">
                    {poolsKnockoutData.pools.map((pool) => (
                      <div
                        key={pool.poolLabel}
                        className={`rounded-2xl border p-3.5 space-y-3 ${
                          dark ? 'border-slate-800 bg-slate-900 text-white' : 'card'
                        }`}
                      >
                        <h3 className={`text-subtitle font-bold ${dark ? 'text-white' : 'text-ink'}`}>
                          {pool.poolLabel.startsWith('Pool ') ? pool.poolLabel : `Pool ${pool.poolLabel}`}
                        </h3>
                        {pool.standings.length > 0 ? (
                          <div className={`overflow-hidden rounded-xl border ${dark ? 'border-slate-800' : 'border-line'}`}>
                            <StandingsTable
                              tone={dark ? 'dark' : 'light'}
                              entityHeader="Team"
                              caption={`Pool ${pool.poolLabel} standings`}
                              rows={pool.standings.map((row) => {
                                const qualifies = row.rank <= (tournament.qualifiers_per_pool ?? 2) && !row.is_withdrawn
                                return {
                                  key: row.team_id,
                                  rank: row.rank,
                                  wins: row.wins,
                                  losses: row.losses,
                                  pointsFor: row.points_for,
                                  pointsAgainst: row.points_against,
                                  scoreDiff: row.score_diff,
                                  pointRatio: row.point_ratio,
                                  highlighted: qualifies,
                                  label: (
                                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                                      <span className="text-subtitle font-semibold">{row.name}</span>
                                      {qualifies ? (
                                        <span className={`pill ${dark ? 'bg-emerald-500 text-emerald-950' : 'pill-ok'}`}>Qualifies</span>
                                      ) : null}
                                    </span>
                                  ),
                                }
                              })}
                            />
                          </div>
                        ) : null}
                        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                          {pool.matches.map((m) => renderMatchCard(m, true))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {poolsKnockoutData.knockoutRounds.length > 0 ? (
                <section className="space-y-3">
                  <h2 className={`text-heading-3 font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                    Knockout stage
                  </h2>
                  <div className="space-y-4 md:grid md:grid-flow-col md:auto-cols-[minmax(280px,1fr)] md:gap-4 md:space-y-0 md:overflow-x-auto md:pb-2">
                    {poolsKnockoutData.knockoutRounds.map((round) => (
                      <section key={`ko-${round.roundNumber}`} className="space-y-2.5">
                        <h3 className={`text-subtitle font-bold px-1 ${dark ? 'text-slate-200' : 'text-ink'}`}>
                          {round.label}
                        </h3>
                        <div className="space-y-2.5">
                          {round.matches.map((m) => renderMatchCard(m, false))}
                        </div>
                      </section>
                    ))}
                  </div>
                  {thirdPlaceMatch ? (
                    <section className="space-y-2.5">
                      <h3 className={`text-subtitle font-bold px-1 ${dark ? 'text-slate-200' : 'text-ink'}`}>
                        3rd-place Bronze match
                      </h3>
                      {renderMatchCard(thirdPlaceMatch, false)}
                    </section>
                  ) : null}
                </section>
              ) : null}
            </div>
          )
        ) : tournament.format === 'round_robin' || tournament.format === 'swiss' ? (
          roundRobinRounds.length === 0 ? (
            <section className={`rounded-2xl border p-5 text-center space-y-1 ${dark ? 'border-slate-800 bg-slate-900 text-slate-300' : 'card text-slate-600'}`}>
              <p className="text-subtitle font-semibold">
                {tournament.format === 'swiss' ? 'No rounds drawn yet' : 'No match schedule yet'}
              </p>
              <p className="text-body">
                {tournament.format === 'swiss'
                  ? 'Generate the first Swiss round draw to pair teams.'
                  : 'Generate the round-robin schedule to begin play.'}
              </p>
            </section>
          ) : (
            <div className="space-y-4">
              {tournament.format === 'swiss' && tournament.swiss_rounds ? (
                <p className={`text-body font-semibold px-1 ${dark ? 'text-slate-300' : 'text-muted'}`}>
                  Round {roundRobinRounds[roundRobinRounds.length - 1]?.roundNumber ?? 0} of {tournament.swiss_rounds}
                </p>
              ) : null}
              {roundRobinRounds.map((round) => (
                <section key={`rr-${round.roundNumber}`} className="space-y-2.5">
                  <h2 className={`text-subtitle font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                    {round.label}
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                    {round.matches.map((m) => renderMatchCard(m, false))}
                  </div>
                </section>
              ))}
            </div>
          )
        ) : (
          <div className="space-y-4">
            {isLive && canScore && onDrawQueueMatch ? (
              <section className="card p-4 space-y-3" aria-label={tournament.format === 'king_of_the_court' ? 'King of the Court matcher controls' : 'Queue matcher controls'}>
                <div className="space-y-1">
                  <p className="text-subtitle font-semibold text-ink">
                    {tournament.format === 'king_of_the_court' ? 'Next King of the Court match' : 'Next random matchup'}
                  </p>
                  <p className="text-body text-slate-600">
                    {tournament.format === 'king_of_the_court'
                      ? `Winners stay on court against the next waiting challengers.${tournament.kotc_win_streak_cap ? ` Max ${tournament.kotc_win_streak_cap} wins in a row.` : ''}`
                      : 'Picks waiting players with the fewest games and fresh partners automatically.'}
                  </p>
                </div>
                {courts.length > 0 ? (
                  <div>
                    <label className="label" htmlFor="draw-court-select">Court (optional)</label>
                    <select
                      id="draw-court-select"
                      className="input sm:max-w-[280px]"
                      value={drawCourtId}
                      disabled={drawing}
                      onChange={(e) => setDrawCourtId(e.target.value)}
                    >
                      <option value="">Auto-pick open court</option>
                      {courts.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                ) : null}
                {drawError ? (
                  <p role="alert" className="text-body font-semibold text-red-700">{drawError}</p>
                ) : null}
                <button
                  type="button"
                  disabled={drawing}
                  aria-busy={drawing}
                  onClick={() => void handleDraw()}
                  className="btn-primary max-sm:w-full"
                >
                  <Shuffle size={18} aria-hidden />
                  {drawing
                    ? 'Drawing teams…'
                    : tournament.format === 'king_of_the_court'
                      ? 'Draw next KOTC match'
                      : 'Draw next random match'}
                </button>
              </section>
            ) : null}

            <section className="space-y-2.5">
              <h2 className={`text-subtitle font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                On court now ({activeQueueMatches.length})
              </h2>
              {activeQueueMatches.length === 0 ? (
                <section className={`rounded-2xl border p-4 ${dark ? 'border-slate-800 bg-slate-900 text-slate-300' : 'card text-slate-600'}`}>
                  <p className="text-body">
                    {tournament.status === 'setup'
                      ? 'Queue starts as soon as the admin starts the tournament.'
                      : tournament.status === 'completed'
                        ? 'All queue games have finished.'
                        : 'No game active right now. Draw the next match above.'}
                  </p>
                </section>
              ) : (
                <div className={dark ? 'grid grid-cols-1 gap-3 md:grid-cols-2' : 'space-y-2.5'}>
                  {activeQueueMatches.map((m) => renderMatchCard(m, true, true))}
                </div>
              )}
            </section>

            {completedQueueMatches.length > 0 ? (
              <section className="space-y-2.5">
                <h2 className={`text-subtitle font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
                  Completed games ({completedQueueMatches.length})
                </h2>
                <div className={dark ? 'grid grid-cols-1 gap-3 md:grid-cols-2' : 'space-y-2.5'}>
                  {completedQueueMatches.map((m) => (
                    <TournamentMatchCard
                      key={m.id}
                      match={m}
                      dark={dark}
                      isLive={false}
                      canScore={canScore}
                      courts={courts}
                      matchFormat={tournament.match_format}
                      teamSize={tournament.team_size}
                      showRound
                      showCancel={false}
                      onUndoResult={onUndoResult}
                    />
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        )
      ) : null}

      {tab === 'progression' ? (
        <TournamentProgressionView detail={detail} dark={dark} />
      ) : null}

      {tab === 'standings' ? (
        <section className={`rounded-2xl border overflow-hidden ${dark ? 'border-slate-800 bg-slate-900 text-white' : 'border-line bg-white text-ink'}`}>
          {showTeamStandings ? (
            <StandingsTable
              tone={dark ? 'dark' : 'light'}
              entityHeader="Team"
              caption="Tournament team standings"
              rows={detail.team_standings!.map((row) => ({
                key: row.team_id,
                rank: row.rank,
                wins: row.wins,
                losses: row.losses,
                pointsFor: row.points_for,
                pointsAgainst: row.points_against,
                scoreDiff: row.score_diff,
                pointRatio: row.point_ratio,
                label: (
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                    <span className={`text-subtitle font-semibold ${dark ? 'text-white' : 'text-ink'}`}>
                      {row.name}
                    </span>
                    <span className={`text-caption tabular-nums ${dark ? 'text-slate-300' : 'text-muted'}`}>
                      Seed #{row.seed}
                    </span>
                    {row.pool_label ? (
                      <span className={`pill ${dark ? 'bg-slate-800 text-slate-200' : 'bg-slate-100 text-slate-700'}`}>
                        {row.pool_label.startsWith('Pool ') ? row.pool_label : `Pool ${row.pool_label}`}
                      </span>
                    ) : null}
                    {row.byes > 0 ? (
                      <span className={`text-caption ${dark ? 'text-slate-300' : 'text-muted'}`}>
                        {row.byes} BYE
                      </span>
                    ) : null}
                    {row.is_withdrawn ? (
                      <span className={`pill ${dark ? 'bg-amber-400 text-amber-950' : 'pill-warn'}`}>Withdrawn</span>
                    ) : null}
                  </span>
                ),
              }))}
            />
          ) : (
            <StandingsTable
              tone={dark ? 'dark' : 'light'}
              entityHeader="Player"
              caption="Tournament player standings"
              emptyMessage="No players in this tournament yet."
              rows={detail.standings.map((entry: LeaderboardEntry) => {
                const isMe = detail.my_member_id === entry.member_id && !entry.is_guest
                const streak = entry.streak >= 2
                  ? `${entry.streak} wins in a row`
                  : entry.streak <= -2
                    ? `${Math.abs(entry.streak)} losses in a row`
                    : null
                return {
                  key: entry.entry_id ?? entry.member_id,
                  rank: entry.rank,
                  wins: entry.wins,
                  losses: entry.losses,
                  pointsFor: entry.points_for ?? 0,
                  pointsAgainst: entry.points_against ?? 0,
                  scoreDiff: entry.score_diff,
                  pointRatio: entry.point_ratio,
                  highlighted: isMe,
                  label: (
                    <>
                      <span className="play-avatar shrink-0">
                        <MemberAvatar name={entry.full_name} photoUrl={entry.photo_url} size="sm" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-1.5">
                          <span className={`text-subtitle font-semibold ${dark ? 'text-white' : 'text-ink'}`}>
                            {playerLabel(entry)}
                          </span>
                          {isMe ? <span className={`pill ${dark ? 'bg-brand-500 text-white' : 'pill-brand'}`}>You</span> : null}
                        </span>
                        {streak ? (
                          <span className={`block text-caption tabular-nums ${entry.streak > 0 ? (dark ? 'text-emerald-300' : 'text-ok') : (dark ? 'text-slate-300' : 'text-muted')}`}>
                            {streak}
                          </span>
                        ) : null}
                      </span>
                    </>
                  ),
                }
              })}
            />
          )}
        </section>
      ) : null}

      {tab === 'players' ? (
        <div className="space-y-4">
          {isStructuredTeamFormat(tournament.format) && detail.teams.length > 0 ? (
            <section className={`rounded-2xl border p-4 space-y-2 ${dark ? 'border-slate-800 bg-slate-900 text-white' : 'card'}`}>
              <h2 className="text-subtitle font-bold">Seeded teams ({detail.teams.length})</h2>
              <div className={`divide-y ${dark ? 'divide-slate-800' : 'divide-line'}`}>
                {detail.teams.map((team) => (
                  <div key={team.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className={`min-w-14 shrink-0 text-body tabular-nums ${dark ? 'text-slate-300' : 'text-muted'}`}>
                      Seed #{team.seed}
                    </span>
                    <p className="min-w-0 flex-1 text-subtitle font-medium">{team.name}</p>
                    {team.pool_label ? (
                      <span className={`pill ${dark ? 'bg-slate-800 text-slate-200' : 'bg-slate-100 text-slate-700'}`}>
                        {team.pool_label.startsWith('Pool ') ? team.pool_label : `Pool ${team.pool_label}`}
                      </span>
                    ) : null}
                    {team.is_withdrawn ? (
                      <span className={`pill ${dark ? 'bg-amber-400 text-amber-950' : 'pill-warn'}`}>Withdrawn</span>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section className={`rounded-2xl border p-4 space-y-2 ${dark ? 'border-slate-800 bg-slate-900 text-white' : 'card'}`}>
            <div className="flex items-center gap-2">
              <Users size={18} className="shrink-0" aria-hidden />
              <h2 className="text-subtitle font-bold">Participating players ({entryRows.length})</h2>
            </div>
            {entryRows.length === 0 ? (
              <p className={`text-body ${dark ? 'text-slate-400' : 'text-slate-600'}`}>
                No players registered yet.
              </p>
            ) : (
              <ul className={`divide-y ${dark ? 'divide-slate-800' : 'divide-line'}`}>
                {entryRows.map((entry) => (
                  <li key={entry.entry_id} className="flex items-center gap-2.5 py-2">
                    <span className="play-avatar">
                      <MemberAvatar name={entry.full_name} photoUrl={entry.photo_url} size="sm" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2">
                        <p className="text-subtitle font-medium">{playerLabel(entry)}</p>
                        {entry.is_guest ? (
                          <span className={`pill ${dark ? 'bg-slate-800 text-slate-200' : 'bg-slate-100 text-slate-700'}`}>Guest</span>
                        ) : null}
                        {entry.is_active === false ? (
                          <span className={`pill ${dark ? 'bg-amber-400 text-amber-950' : 'pill-warn'}`}>Paused</span>
                        ) : null}
                      </div>
                      {entry.nickname ? (
                        <p className={`text-body ${dark ? 'text-slate-300' : 'text-muted'}`}>
                          {entry.full_name}
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </div>
  )
}

interface SetDraft {
  a: string
  b: string
}

export function ScoreTournamentMatchModal({
  open,
  tournamentId,
  match,
  courts,
  matchFormat = 'single_game',
  onClose,
  onSubmit,
}: {
  open: boolean
  tournamentId: string
  match: TournamentMatch | null
  courts: Court[]
  matchFormat?: TournamentMatchFormat
  onClose: () => void
  onSubmit: (input: ScoreTournamentMatchInput) => Promise<void>
}) {
  const [scoreA, setScoreA] = useState('')
  const [scoreB, setScoreB] = useState('')
  const [sets, setSets] = useState<SetDraft[]>([
    { a: '', b: '' },
    { a: '', b: '' },
    { a: '', b: '' },
  ])
  const [isWalkover, setIsWalkover] = useState(false)
  const [courtId, setCourtId] = useState('')
  const [submitting, setSubmitting] = useState<MatchSide | null>(null)
  const [error, setError] = useState<string | null>(null)

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open || !match) return
    setScoreA('')
    setScoreB('')
    setSets([
      { a: '', b: '' },
      { a: '', b: '' },
      { a: '', b: '' },
    ])
    setIsWalkover(false)
    setCourtId(match.court_id ?? '')
    setSubmitting(null)
    setError(null)
  }, [open, match])

  useModalDialog(open && Boolean(match), {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: () => {
      if (!submitting) onClose()
    },
    lockScroll: true,
  })

  if (!open || !match) return null

  const teamALabel = teamDisplay(match.team_a_players, match.team_a_name)
  const teamBLabel = teamDisplay(match.team_b_players, match.team_b_name)
  const isBestOf3 = matchFormat === 'best_of_3'

  function updateSetScore(index: number, side: 'a' | 'b', value: string) {
    setSets((prev) => prev.map((row, i) => (i === index ? { ...row, [side]: value } : row)))
  }

  async function submitWinner(winnerSide: MatchSide) {
    if (submitting || !match) return

    if (isWalkover) {
      setSubmitting(winnerSide)
      setError(null)
      try {
        await onSubmit({
          tournament_id: tournamentId,
          match_id: match.id,
          winner_side: winnerSide,
          score_a: null,
          score_b: null,
          set_scores: null,
          court_id: courtId || null,
          is_walkover: true,
        })
        onClose()
      } catch (cause) {
        setError(cause instanceof Error && cause.message ? cause.message : 'Could not save match score.')
      } finally {
        setSubmitting(null)
      }
      return
    }

    if (isBestOf3) {
      const parsedSets: TournamentSetScore[] = []
      let setsA = 0
      let setsB = 0

      for (let i = 0; i < 2; i += 1) {
        const rawSetA = sets[i].a.trim()
        const rawSetB = sets[i].b.trim()
        if (rawSetA === '' || rawSetB === '') {
          setError(`Enter scores for Set 1 and Set 2.`)
          return
        }
        const a = Number(rawSetA)
        const b = Number(rawSetB)
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || a > 99 || b < 0 || b > 99) {
          setError('Set scores must be whole numbers between 0 and 99.')
          return
        }
        if (a === b) {
          setError(`Set ${i + 1} cannot end in a tie.`)
          return
        }
        if (a > b) setsA += 1
        else setsB += 1
        parsedSets.push({ a, b })
      }

      const raw3A = sets[2].a.trim()
      const raw3B = sets[2].b.trim()
      if (setsA === 1 && setsB === 1) {
        if (raw3A === '' || raw3B === '') {
          setError('Enter Set 3 scores to break the 1–1 tie.')
          return
        }
        const a = Number(raw3A)
        const b = Number(raw3B)
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || a > 99 || b < 0 || b > 99) {
          setError('Set scores must be whole numbers between 0 and 99.')
          return
        }
        if (a === b) {
          setError('Set 3 cannot end in a tie.')
          return
        }
        if (a > b) setsA += 1
        else setsB += 1
        parsedSets.push({ a, b })
      } else if (raw3A !== '' || raw3B !== '') {
        setError('Set 3 is only played if the match is tied 1–1.')
        return
      }

      if ((winnerSide === 'a' && setsA <= setsB) || (winnerSide === 'b' && setsB <= setsA)) {
        setError('Selected winner must win 2 sets.')
        return
      }

      setSubmitting(winnerSide)
      setError(null)
      try {
        await onSubmit({
          tournament_id: tournamentId,
          match_id: match.id,
          winner_side: winnerSide,
          score_a: setsA,
          score_b: setsB,
          set_scores: parsedSets,
          court_id: courtId || null,
        })
        onClose()
      } catch (cause) {
        setError(cause instanceof Error && cause.message ? cause.message : 'Could not save match score.')
      } finally {
        setSubmitting(null)
      }
      return
    }

    const rawA = scoreA.trim()
    const rawB = scoreB.trim()
    let parsedA: number | null = null
    let parsedB: number | null = null
    if ((rawA !== '') !== (rawB !== '')) {
      setError('Enter scores for both teams, or leave both blank.')
      return
    }
    if (rawA !== '' && rawB !== '') {
      parsedA = Number(rawA)
      parsedB = Number(rawB)
      if (!Number.isInteger(parsedA) || !Number.isInteger(parsedB) || parsedA < 0 || parsedA > 99 || parsedB < 0 || parsedB > 99) {
        setError('Scores must be whole numbers between 0 and 99.')
        return
      }
      if ((winnerSide === 'a' && parsedA <= parsedB) || (winnerSide === 'b' && parsedB <= parsedA)) {
        setError('Winning team score must be higher than the losing team score.')
        return
      }
    }

    setSubmitting(winnerSide)
    setError(null)
    try {
      await onSubmit({
        tournament_id: tournamentId,
        match_id: match.id,
        winner_side: winnerSide,
        score_a: parsedA,
        score_b: parsedB,
        court_id: courtId || null,
      })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Could not save match score.')
    } finally {
      setSubmitting(null)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="score-tournament-match-title"
        tabIndex={-1}
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-t-3xl bg-white p-4 space-y-3 sm:rounded-2xl sm:p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="score-tournament-match-title" className="text-title font-bold text-ink">
              Score {match.round_label}
            </h2>
            <p className="text-body text-slate-600">
              {teamALabel} vs {teamBLabel}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            disabled={Boolean(submitting)}
            onClick={onClose}
            aria-label="Close score dialog"
            className="control-feedback inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink"
          >
            <X size={20} aria-hidden />
          </button>
        </div>

        <label className="flex items-center gap-3 min-h-12 cursor-pointer">
          <input
            id="tour-score-walkover"
            type="checkbox"
            checked={isWalkover}
            onChange={(e) => setIsWalkover(e.target.checked)}
            className="h-5 w-5 rounded border-field accent-brand-700"
          />
          <span className="text-subtitle font-medium text-ink">
            Record as walkover (no score)
          </span>
        </label>

        {!isWalkover ? (
          isBestOf3 ? (
            <div className="space-y-2.5">
              {sets.map((set, idx) => (
                <div key={idx} className="rounded-xl border border-line p-2.5 space-y-1.5">
                  <p className="text-body font-semibold text-ink">
                    {idx === 2 ? 'Set 3 (if needed)' : `Set ${idx + 1}`}
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="label" htmlFor={`tour-set-${idx + 1}-a`}>
                        Set {idx + 1} Team A
                      </label>
                      <input
                        id={`tour-set-${idx + 1}-a`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={99}
                        placeholder="11"
                        className="input"
                        value={set.a}
                        onChange={(e) => updateSetScore(idx, 'a', e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="label" htmlFor={`tour-set-${idx + 1}-b`}>
                        Set {idx + 1} Team B
                      </label>
                      <input
                        id={`tour-set-${idx + 1}-b`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={99}
                        placeholder="8"
                        className="input"
                        value={set.b}
                        onChange={(e) => updateSetScore(idx, 'b', e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="tour-score-a">Team A score (optional)</label>
                <input
                  id="tour-score-a"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={99}
                  placeholder="11"
                  className="input"
                  value={scoreA}
                  onChange={(e) => setScoreA(e.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="tour-score-b">Team B score (optional)</label>
                <input
                  id="tour-score-b"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={99}
                  placeholder="7"
                  className="input"
                  value={scoreB}
                  onChange={(e) => setScoreB(e.target.value)}
                />
              </div>
            </div>
          )
        ) : null}

        {courts.length > 0 ? (
          <div>
            <label className="label" htmlFor="tour-score-court">Court</label>
            <select
              id="tour-score-court"
              className="input"
              value={courtId}
              onChange={(e) => setCourtId(e.target.value)}
            >
              <option value="">No court</option>
              {courts.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="text-body font-semibold text-red-700">{error}</p>
        ) : null}

        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            disabled={Boolean(submitting)}
            aria-busy={submitting === 'a'}
            onClick={() => void submitWinner('a')}
            className="btn-primary max-sm:w-full"
          >
            <Check size={18} aria-hidden />
            {submitting === 'a' ? 'Saving…' : `${teamALabel} won`}
          </button>
          <button
            type="button"
            disabled={Boolean(submitting)}
            aria-busy={submitting === 'b'}
            onClick={() => void submitWinner('b')}
            className="btn-secondary max-sm:w-full"
          >
            <Check size={18} aria-hidden />
            {submitting === 'b' ? 'Saving…' : `${teamBLabel} won`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
