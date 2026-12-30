import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Play, RotateCcw, Star, Tv, Undo2, X } from 'lucide-react'
import { api } from '../lib/api'
import { useModalDialog } from '../lib/useModalDialog'
import type {
  Court,
  LeaderboardPlayerSummary,
  LivePointAction,
  LiveScoringMode,
  LiveTargetPoints,
  MatchSide,
  TournamentDetail,
  TournamentMatch,
  TournamentMatchFormat,
} from '../types'
import { formatPickleballScoreCall } from '../types'

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message : fallback
}

function playerLabel(player: Pick<LeaderboardPlayerSummary, 'full_name' | 'nickname'>) {
  return player.nickname?.trim() ? player.nickname.trim() : player.full_name
}

function teamDisplay(players: LeaderboardPlayerSummary[], fallbackName?: string | null) {
  if (players.length > 0) return players.map(playerLabel).join(' / ')
  return fallbackName?.trim() || 'Waiting on winner'
}

function isSetWon(a: number, b: number, target: number, winByTwo: boolean): boolean {
  const high = Math.max(a, b)
  if (high < target) return false
  return winByTwo ? Math.abs(a - b) >= 2 : a !== b
}

export function LiveScorekeeperModal({
  open,
  tournamentId,
  match,
  courts,
  teamSize,
  matchFormat = 'single_game',
  clubSlug,
  onClose,
  onDetailChange,
  onToast,
}: {
  open: boolean
  tournamentId: string
  match: TournamentMatch | null
  courts: Court[]
  teamSize: 1 | 2
  matchFormat?: TournamentMatchFormat
  clubSlug: string
  onClose: () => void
  onDetailChange: (updated: TournamentDetail) => Promise<void> | void
  onToast: (message: string) => void
}) {
  const [scoringMode, setScoringMode] = useState<LiveScoringMode>('side_out')
  const [targetPoints, setTargetPoints] = useState<LiveTargetPoints>(11)
  const [winByTwo, setWinByTwo] = useState(true)
  const [firstServe, setFirstServe] = useState<MatchSide>('a')
  const [courtId, setCourtId] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [confirmFinish, setConfirmFinish] = useState(false)

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  const matchId = match?.id ?? ''
  const matchStatus = match?.status ?? 'ready'
  const matchCourtId = match?.court_id ?? ''

  useEffect(() => {
    if (!open || !matchId) return
    setScoringMode(match?.status === 'playing' ? (match.live_scoring_mode ?? 'side_out') : 'side_out')
    setTargetPoints((match?.live_target_points ?? 11) as LiveTargetPoints)
    setWinByTwo(match?.live_win_by_two ?? true)
    setFirstServe(match?.live_serving_side ?? 'a')
    setCourtId(matchCourtId)
    setBusy(null)
    setError(null)
    setConfirmReset(false)
    setConfirmFinish(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, matchId, matchStatus])

  useModalDialog(open && Boolean(match), {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: () => {
      if (!busy) onClose()
    },
    lockScroll: true,
  })

  if (!open || !match) return null

  const teamALabel = teamDisplay(match.team_a_players, match.team_a_name)
  const teamBLabel = teamDisplay(match.team_b_players, match.team_b_name)
  const isPlaying = match.status === 'playing'
  const isBestOf3 = matchFormat === 'best_of_3'

  const mode = (match.live_scoring_mode ?? 'rally') as LiveScoringMode
  const target = (match.live_target_points ?? 11) as LiveTargetPoints
  const useWinByTwo = match.live_win_by_two ?? true
  const scoreA = Number(match.live_score_a ?? 0)
  const scoreB = Number(match.live_score_b ?? 0)
  const setNum = Number(match.live_set_number ?? 1)
  const setsA = Number(match.live_sets_a ?? 0)
  const setsB = Number(match.live_sets_b ?? 0)
  const completedSets = match.live_completed_sets ?? []
  const servingSide = match.live_serving_side ?? 'a'
  const serverNum = Number(match.live_server_number ?? (mode === 'side_out' && teamSize === 2 ? 2 : 1))
  const showServerNum = mode === 'side_out' && teamSize === 2
  const scoreCall = formatPickleballScoreCall(scoreA, scoreB, servingSide, (serverNum === 2 ? 2 : 1), showServerNum)
  const historyCount = Number(match.live_history_count ?? 0)
  const featured = Boolean(match.is_featured_on_tv)

  const currentSetWon = isPlaying && isSetWon(scoreA, scoreB, target, useWinByTwo)
  const projectedSetsA = setsA + (scoreA > scoreB ? 1 : 0)
  const projectedSetsB = setsB + (scoreB > scoreA ? 1 : 0)
  const canAdvanceSet =
    isPlaying &&
    isBestOf3 &&
    currentSetWon &&
    setNum < 3 &&
    projectedSetsA < 2 &&
    projectedSetsB < 2
  const thresholdReached =
    isPlaying &&
    currentSetWon &&
    (!isBestOf3 || projectedSetsA >= 2 || projectedSetsB >= 2)

  async function runAction(
    key: string,
    fn: () => Promise<TournamentDetail>,
    fallback: string,
    toastMsg?: string,
  ) {
    if (busy) return
    setBusy(key)
    setError(null)
    try {
      const updated = await fn()
      await onDetailChange(updated)
      if (toastMsg) onToast(toastMsg)
    } catch (cause) {
      setError(errorMessage(cause, fallback))
    } finally {
      setBusy(null)
    }
  }

  async function handleStart() {
    if (!match || typeof api.startLiveMatch !== 'function') return
    await runAction(
      'start',
      () =>
        api.startLiveMatch(
          {
            tournament_id: tournamentId,
            match_id: match.id,
            scoring_mode: scoringMode,
            target_points: targetPoints,
            win_by_two: winByTwo,
            serving_side: firstServe,
            court_id: courtId || null,
          },
          clubSlug,
        ),
      'Could not start live match.',
      'Live scorekeeper started.',
    )
  }

  async function handlePoint(action: LivePointAction) {
    if (!match || typeof api.recordLivePoint !== 'function') return
    if (action !== 'end_set' && currentSetWon) return
    setConfirmReset(false)
    setConfirmFinish(false)
    await runAction(
      `point-${action}`,
      () => api.recordLivePoint(tournamentId, match.id, action, clubSlug),
      'Could not update score.',
    )
  }

  async function handleUndo() {
    if (!match || typeof api.undoLivePoint !== 'function') return
    setConfirmReset(false)
    setConfirmFinish(false)
    await runAction(
      'undo',
      () => api.undoLivePoint(tournamentId, match.id, clubSlug),
      'Could not undo point.',
    )
  }

  async function handleToggleFeatured() {
    if (!match || typeof api.setFeaturedLiveMatch !== 'function') return
    await runAction(
      'feature',
      () => api.setFeaturedLiveMatch(tournamentId, match.id, !featured, clubSlug),
      'Could not update TV spotlight.',
      !featured ? 'Featured on TV scoreboard.' : 'Removed from TV spotlight.',
    )
  }

  async function handleReset() {
    if (!match || typeof api.resetLiveMatch !== 'function') return
    await runAction(
      'reset',
      () => api.resetLiveMatch(tournamentId, match.id, clubSlug),
      'Could not reset match.',
      'Live score reset.',
    )
    setConfirmReset(false)
  }

  async function handleFinalize() {
    if (!match || busy || typeof api.finalizeLiveMatch !== 'function') return
    setBusy('finish')
    setError(null)
    try {
      const updated = await api.finalizeLiveMatch(tournamentId, match.id, clubSlug)
      await onDetailChange(updated)
      onToast('Match finished and saved!')
      onClose()
    } catch (cause) {
      setError(errorMessage(cause, 'Could not finish match.'))
    } finally {
      setBusy(null)
    }
  }

  const serveBadge = (side: MatchSide) => {
    if (servingSide !== side) return null
    if (showServerNum) {
      return (
        <span
          className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-emerald-600 px-3 text-caption font-black tabular-nums text-white whitespace-nowrap"
          aria-label={`Serving · ${serverNum === 2 ? '2nd server' : '1st server'}`}
        >
          Server {serverNum}
        </span>
      )
    }
    return (
      <span className="pill pill-ok text-caption font-bold">
        Serving
      </span>
    )
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/55 sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="live-scorekeeper-title"
        tabIndex={-1}
        className="play-dialog rounded-t-3xl sm:rounded-2xl"
      >
        <div className="play-dialog-head">
          <div>
            <h2 id="live-scorekeeper-title" className="text-title font-bold text-ink">
              {isPlaying ? 'Live scorekeeper' : 'Start live scorekeeper'}
            </h2>
            <p className="text-body text-muted">
              {match.round_label}
              {match.court_name ? ` · ${match.court_name}` : ''}
              {isBestOf3 ? ' · Best of 3' : ''}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            disabled={Boolean(busy)}
            onClick={onClose}
            aria-label="Close live scorekeeper"
            className="control-feedback inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink"
          >
            <X size={20} aria-hidden />
          </button>
        </div>

        <div className="play-dialog-body space-y-4">
          {!isPlaying ? (
            <>
              <div className="rounded-2xl border border-line bg-slate-50/70 p-3 space-y-1">
                <p className="text-subtitle font-bold text-ink">{teamALabel}</p>
                <p className="text-caption font-semibold uppercase tracking-wide text-muted">vs</p>
                <p className="text-subtitle font-bold text-ink">{teamBLabel}</p>
              </div>

              <div className="space-y-2">
                <p id="live-mode-label" className="label">Scoring style</p>
                <div className="segmented" role="group" aria-labelledby="live-mode-label">
                  <button
                    type="button"
                    aria-pressed={scoringMode === 'side_out'}
                    onClick={() => setScoringMode('side_out')}
                  >
                    Side-out (official)
                  </button>
                  <button
                    type="button"
                    aria-pressed={scoringMode === 'rally'}
                    onClick={() => setScoringMode('rally')}
                  >
                    Rally scoring
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <p id="live-target-label" className="label">Target points</p>
                <div className="segmented" role="group" aria-labelledby="live-target-label">
                  {([11, 15, 21] as LiveTargetPoints[]).map((pts) => (
                    <button
                      key={pts}
                      type="button"
                      aria-pressed={targetPoints === pts}
                      onClick={() => setTargetPoints(pts)}
                    >
                      {pts} pts
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center gap-3 min-h-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={winByTwo}
                  onChange={(e) => setWinByTwo(e.target.checked)}
                  className="h-5 w-5 rounded border-field accent-brand-700"
                />
                <span className="text-subtitle font-medium text-ink">Win by 2 points</span>
              </label>

              <div className="space-y-2">
                <p id="live-serve-label" className="label">First server</p>
                <div className="segmented" role="group" aria-labelledby="live-serve-label">
                  <button
                    type="button"
                    aria-pressed={firstServe === 'a'}
                    onClick={() => setFirstServe('a')}
                  >
                    {teamALabel}
                  </button>
                  <button
                    type="button"
                    aria-pressed={firstServe === 'b'}
                    onClick={() => setFirstServe('b')}
                  >
                    {teamBLabel}
                  </button>
                </div>
              </div>

              {courts.length > 0 ? (
                <div>
                  <label className="label" htmlFor="live-start-court">Court (optional)</label>
                  <select
                    id="live-start-court"
                    className="input"
                    value={courtId}
                    onChange={(e) => setCourtId(e.target.value)}
                  >
                    <option value="">No court</option>
                    {courts.map((c) => (
                      <option
                        key={c.id}
                        value={c.id}
                        disabled={c.status === 'maintenance' && c.id !== courtId}
                      >
                        {c.status === 'maintenance' ? `${c.name} (out of service)` : c.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <button
                type="button"
                disabled={Boolean(busy)}
                aria-busy={busy === 'start'}
                onClick={() => void handleStart()}
                className="btn-primary min-h-14 w-full"
              >
                <Play size={18} aria-hidden />
                {busy === 'start' ? 'Starting…' : 'Start live match'}
              </button>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="pill bg-brand-900 text-white font-black tabular-nums" aria-label={`Score call ${scoreCall}`}>
                    Call: {scoreCall}
                  </span>
                  <span className="pill bg-slate-100 text-ink font-semibold">
                    {mode === 'side_out' ? `Side-out to ${target}` : `Rally to ${target}`}
                    {useWinByTwo ? ' · Win by 2' : ''}
                  </span>
                  {isBestOf3 ? (
                    <span className="pill pill-brand font-semibold">
                      Set {setNum} of 3 · Sets {setsA}–{setsB}
                    </span>
                  ) : null}
                </div>
                {typeof api.setFeaturedLiveMatch === 'function' ? (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    aria-pressed={featured}
                    aria-busy={busy === 'feature'}
                    onClick={() => void handleToggleFeatured()}
                    className={featured ? 'btn-primary' : 'btn-secondary'}
                  >
                    {featured ? <Star size={16} aria-hidden /> : <Tv size={16} aria-hidden />}
                    {featured ? 'Featured on TV' : 'Feature on TV'}
                  </button>
                ) : null}
              </div>

              <div className="grid grid-cols-2 gap-3" aria-label="Live match score">
                <div className="rounded-2xl border-2 border-line bg-slate-50/80 p-3 text-center space-y-1.5">
                  <p className="text-subtitle font-bold text-ink truncate" title={teamALabel}>
                    {teamALabel}
                  </p>
                  <p className="text-5xl font-black tabular-nums text-ink" data-testid="live-score-a">
                    {scoreA}
                  </p>
                  <div className="min-h-7 flex items-center justify-center">
                    {serveBadge('a')}
                  </div>
                </div>

                <div className="rounded-2xl border-2 border-line bg-slate-50/80 p-3 text-center space-y-1.5">
                  <p className="text-subtitle font-bold text-ink truncate" title={teamBLabel}>
                    {teamBLabel}
                  </p>
                  <p className="text-5xl font-black tabular-nums text-ink" data-testid="live-score-b">
                    {scoreB}
                  </p>
                  <div className="min-h-7 flex items-center justify-center">
                    {serveBadge('b')}
                  </div>
                </div>
              </div>

              {completedSets.length > 0 ? (
                <div className="flex flex-wrap gap-1.5" aria-label="Completed sets">
                  {completedSets.map((s, idx) => (
                    <span key={idx} className="pill bg-slate-100 text-slate-800 font-semibold tabular-nums">
                      Set {idx + 1}: {s.a}–{s.b}
                    </span>
                  ))}
                </div>
              ) : null}

              {canAdvanceSet ? (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  aria-busy={busy === 'point-end_set'}
                  onClick={() => void handlePoint('end_set')}
                  className="btn-primary w-full min-h-14"
                >
                  <Check size={18} aria-hidden />
                  End Set {setNum} &amp; start Set {setNum + 1}
                </button>
              ) : thresholdReached ? (
                <p className="notice notice-ok text-body font-semibold" role="status">
                  Match threshold reached — tap Finish &amp; save match below, or Undo point to adjust.
                </p>
              ) : null}

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={Boolean(busy) || currentSetWon}
                  aria-busy={busy === 'point-rally_a'}
                  onClick={() => void handlePoint('rally_a')}
                  className="btn-primary min-h-20 flex-col gap-0.5 px-3 py-3 text-center"
                >
                  <span className="text-title font-extrabold">
                    {mode === 'rally' || servingSide === 'a' ? `+1 ${teamALabel}` : `Rally won · ${teamALabel}`}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={Boolean(busy) || currentSetWon}
                  aria-busy={busy === 'point-rally_b'}
                  onClick={() => void handlePoint('rally_b')}
                  className="btn-primary min-h-20 flex-col gap-0.5 px-3 py-3 text-center"
                >
                  <span className="text-title font-extrabold">
                    {mode === 'rally' || servingSide === 'b' ? `+1 ${teamBLabel}` : `Rally won · ${teamBLabel}`}
                  </span>
                </button>
              </div>

              <div className="action-row">
                <button
                  type="button"
                  disabled={Boolean(busy) || historyCount === 0}
                  aria-busy={busy === 'undo'}
                  onClick={() => void handleUndo()}
                  className="btn-secondary"
                >
                  <Undo2 size={16} aria-hidden />
                  Undo point
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy) || currentSetWon}
                  aria-busy={busy === 'point-switch_serve'}
                  onClick={() => void handlePoint('switch_serve')}
                  className="btn-secondary"
                >
                  Switch serve
                </button>
                {mode === 'side_out' ? (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(busy) || currentSetWon}
                      onClick={() => void handlePoint('point_a')}
                      className="btn-compact"
                    >
                      +1 A
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busy) || currentSetWon}
                      onClick={() => void handlePoint('point_b')}
                      className="btn-compact"
                    >
                      +1 B
                    </button>
                  </>
                ) : null}
                {confirmReset ? (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      aria-busy={busy === 'reset'}
                      onClick={() => void handleReset()}
                      className="btn-primary btn-primary-danger"
                    >
                      Confirm reset
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => setConfirmReset(false)}
                      className="btn-secondary"
                    >
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setConfirmReset(true)
                      setConfirmFinish(false)
                    }}
                    className="btn-compact btn-compact-danger"
                  >
                    <RotateCcw size={14} aria-hidden />
                    Reset match
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        <div className="play-dialog-foot space-y-2">
          {error ? <p role="alert" className="text-body font-semibold text-red-700">{error}</p> : null}
          {isPlaying ? (
            confirmFinish ? (
              <div className="action-row">
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  aria-busy={busy === 'finish'}
                  onClick={() => void handleFinalize()}
                  className="btn-primary max-sm:w-full"
                >
                  <Check size={18} aria-hidden />
                  {busy === 'finish' ? 'Saving…' : 'Confirm final score'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => setConfirmFinish(false)}
                  className="btn-secondary"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => {
                  setConfirmFinish(true)
                  setConfirmReset(false)
                }}
                className="btn-primary min-h-14 w-full"
              >
                <Check size={18} aria-hidden />
                Finish &amp; save match
              </button>
            )
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  )
}
