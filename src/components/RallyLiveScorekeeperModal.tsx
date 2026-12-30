import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Play, RotateCcw, Undo2, X } from 'lucide-react'
import { api } from '../lib/api'
import { useModalDialog } from '../lib/useModalDialog'
import type {
  LiveScoringMode,
  MatchSide,
  RallyLivePointAction,
  RallyMatch,
  RallyPlayer,
  RallySnapshot,
} from '../types'
import { formatPickleballScoreCall } from '../types'

function teamLabel(ids: string[], map: Map<string, RallyPlayer>): string {
  return ids.map((id) => map.get(id)?.display_name ?? 'Player').join(' / ')
}

function isSetWon(a: number, b: number, target: number, winByTwo: boolean): boolean {
  if (Math.max(a, b) < target) return false
  return winByTwo ? Math.abs(a - b) >= 2 : a !== b
}

function serverOrdinal(serverNum: number): string {
  return serverNum === 2 ? '2nd server' : '1st server'
}

export function RallyLiveScorekeeperModal({
  open,
  match,
  players,
  teamSize,
  targetPoints,
  onClose,
  onSnapshotChange,
  onToast,
}: {
  open: boolean
  match: RallyMatch | null
  players: RallyPlayer[]
  teamSize: 1 | 2
  targetPoints: number
  onClose: () => void
  onSnapshotChange: (next: RallySnapshot) => void
  onToast: (message: string) => void
}) {
  const [scoringMode, setScoringMode] = useState<LiveScoringMode>('side_out')
  const [winByTwo, setWinByTwo] = useState(true)
  const [firstServe, setFirstServe] = useState<MatchSide>('a')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const matchId = match?.id ?? ''

  useEffect(() => {
    if (!open || !matchId) return
    setScoringMode(match?.live_scoring_mode ?? 'side_out')
    setWinByTwo(match?.live_win_by_two ?? true)
    setFirstServe(match?.live_serving_side ?? 'a')
    setBusy(null)
    setError(null)
    setConfirmReset(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, matchId])

  useModalDialog(open && Boolean(match), {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: () => {
      if (!busy) onClose()
    },
    lockScroll: true,
  })

  if (!open || !match) return null

  const playerMap = new Map(players.map((p) => [p.id, p]))
  const teamALabel = teamLabel(match.team_a_player_ids, playerMap)
  const teamBLabel = teamLabel(match.team_b_player_ids, playerMap)
  const started = Boolean(match.live_started_at)
  const mode: LiveScoringMode = match.live_scoring_mode ?? 'side_out'
  const useWinByTwo = match.live_win_by_two ?? true
  const scoreA = Number(match.live_score_a ?? 0)
  const scoreB = Number(match.live_score_b ?? 0)
  const servingSide: MatchSide = match.live_serving_side ?? 'a'
  const serverNum: 1 | 2 = (match.live_server_number ?? (mode === 'side_out' && teamSize === 2 ? 2 : 1)) as 1 | 2
  const historyCount = Number(match.live_history_count ?? 0)
  const showServerNum = mode === 'side_out' && teamSize === 2
  const scoreCall = formatPickleballScoreCall(scoreA, scoreB, servingSide, serverNum, showServerNum)
  const thresholdReached = started && isSetWon(scoreA, scoreB, targetPoints, useWinByTwo)

  async function runAction(key: string, fn: () => Promise<RallySnapshot>, fallback: string, toastMsg?: string) {
    if (busy) return
    setBusy(key)
    setError(null)
    try {
      const next = await fn()
      onSnapshotChange(next)
      if (toastMsg) onToast(toastMsg)
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : fallback)
    } finally {
      setBusy(null)
    }
  }

  async function handleStart() {
    if (!match) return
    await runAction(
      'start',
      () => api.startRallyLiveScoring(match.id, {
        scoring_mode: scoringMode,
        win_by_two: winByTwo,
        serving_side: firstServe,
      }),
      'Could not start live scoring.',
      'Live scoring started.',
    )
  }

  async function handlePoint(action: RallyLivePointAction) {
    if (!match || thresholdReached) return
    setConfirmReset(false)
    await runAction(
      `point-${action}`,
      () => api.recordRallyLivePoint(match.id, action),
      'Could not update live score.',
    )
  }

  async function handleUndo() {
    if (!match) return
    setConfirmReset(false)
    await runAction('undo', () => api.undoRallyLivePoint(match.id), 'Could not undo last point.')
  }

  async function handleReset() {
    if (!match) return
    await runAction('reset', () => api.resetRallyLiveScore(match.id), 'Could not reset score.', 'Live score reset.')
    setConfirmReset(false)
  }

  async function handleFinalize() {
    if (!match || busy) return
    setBusy('finish')
    setError(null)
    try {
      const next = await api.finalizeRallyLiveMatch(match.id)
      onSnapshotChange(next)
      onToast('Game saved and standings updated.')
      onClose()
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Could not finish game.')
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
          aria-label={`Serving · ${serverOrdinal(serverNum)}`}
          data-testid={`rally-server-${side}`}
        >
          Server {serverNum}
        </span>
      )
    }
    return (
      <span className="pill pill-ok text-caption font-bold" data-testid={`rally-server-${side}`}>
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
        aria-labelledby="rally-live-title"
        tabIndex={-1}
        className="play-dialog rounded-t-3xl sm:rounded-2xl"
      >
        <div className="play-dialog-head">
          <div>
            <h2 id="rally-live-title" className="text-title font-bold text-ink">
              {started ? 'Live scorekeeper' : 'Start live scorekeeper'}
            </h2>
            <p className="text-body text-muted">
              {match.court_name} · Round {match.round_number}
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
          {!started ? (
            <>
              <div className="rounded-2xl border border-line bg-slate-50/70 p-3 space-y-1">
                <p className="text-subtitle font-bold text-ink">{teamALabel}</p>
                <p className="text-caption font-semibold text-muted">vs</p>
                <p className="text-subtitle font-bold text-ink">{teamBLabel}</p>
              </div>

              <div className="space-y-2">
                <p id="rally-live-mode-label" className="label">Scoring style</p>
                <div className="segmented" role="group" aria-labelledby="rally-live-mode-label">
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

              <p className="text-body text-muted">
                Game to {targetPoints} points.{teamSize === 2 && scoringMode === 'side_out' ? ' Doubles starts on server 2 (0–0–2).' : ''}
              </p>

              <label className="flex min-h-12 cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={winByTwo}
                  onChange={(e) => setWinByTwo(e.target.checked)}
                  className="h-5 w-5 rounded border-field accent-brand-700"
                />
                <span className="text-subtitle font-medium text-ink">Win by 2 points</span>
              </label>

              <div className="space-y-2">
                <p id="rally-live-serve-label" className="label">First server</p>
                <div className="segmented" role="group" aria-labelledby="rally-live-serve-label">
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

              <button
                type="button"
                disabled={Boolean(busy)}
                aria-busy={busy === 'start'}
                onClick={() => void handleStart()}
                className="btn-primary min-h-14 w-full"
              >
                <Play size={18} aria-hidden />
                {busy === 'start' ? 'Starting…' : 'Start live scoring'}
              </button>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="pill bg-brand-900 text-white font-black tabular-nums" aria-label={`Score call ${scoreCall}`}>
                  Call: {scoreCall}
                </span>
                <span className="pill bg-slate-100 text-ink font-semibold">
                  {mode === 'side_out' ? `Side-out to ${targetPoints}` : `Rally to ${targetPoints}`}
                  {useWinByTwo ? ' · Win by 2' : ''}
                </span>
                {showServerNum ? (
                  <span className="text-caption font-semibold text-muted">
                    {serverOrdinal(serverNum)}
                  </span>
                ) : null}
              </div>

              <div className="grid grid-cols-2 gap-3" aria-label="Live game score">
                <div className={`rounded-2xl border-2 p-3 text-center space-y-1.5 ${servingSide === 'a' ? 'border-emerald-500 bg-emerald-50/40' : 'border-line bg-slate-50/80'}`}>
                  <p className="text-subtitle font-bold text-ink truncate" title={teamALabel}>
                    {teamALabel}
                  </p>
                  <p className="text-5xl font-black tabular-nums text-ink" data-testid="rally-live-score-a">
                    {scoreA}
                  </p>
                  <div className="min-h-8 flex items-center justify-center">
                    {serveBadge('a')}
                  </div>
                </div>

                <div className={`rounded-2xl border-2 p-3 text-center space-y-1.5 ${servingSide === 'b' ? 'border-emerald-500 bg-emerald-50/40' : 'border-line bg-slate-50/80'}`}>
                  <p className="text-subtitle font-bold text-ink truncate" title={teamBLabel}>
                    {teamBLabel}
                  </p>
                  <p className="text-5xl font-black tabular-nums text-ink" data-testid="rally-live-score-b">
                    {scoreB}
                  </p>
                  <div className="min-h-8 flex items-center justify-center">
                    {serveBadge('b')}
                  </div>
                </div>
              </div>

              {thresholdReached ? (
                <p className="notice notice-ok text-body font-semibold" role="status">
                  Game point reached — tap Finish &amp; save game below, or Undo to adjust.
                </p>
              ) : null}

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={Boolean(busy) || thresholdReached}
                  aria-busy={busy === 'point-rally_a'}
                  onClick={() => void handlePoint('rally_a')}
                  className="btn-primary min-h-20 flex-col gap-0.5 px-3 py-3 text-center"
                >
                  <span className="text-subtitle font-extrabold">
                    {mode === 'rally' || servingSide === 'a' ? `+1 ${teamALabel}` : `Rally won · ${teamALabel}`}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={Boolean(busy) || thresholdReached}
                  aria-busy={busy === 'point-rally_b'}
                  onClick={() => void handlePoint('rally_b')}
                  className="btn-primary min-h-20 flex-col gap-0.5 px-3 py-3 text-center"
                >
                  <span className="text-subtitle font-extrabold">
                    {mode === 'rally' || servingSide === 'b' ? `+1 ${teamBLabel}` : `Rally won · ${teamBLabel}`}
                  </span>
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={Boolean(busy) || thresholdReached}
                  onClick={() => void handlePoint('switch_serve')}
                  className="btn-secondary min-h-12 flex-1"
                >
                  Switch serve
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy) || historyCount === 0}
                  onClick={() => void handleUndo()}
                  className="btn-secondary min-h-12 flex-1"
                >
                  <Undo2 size={16} aria-hidden />
                  Undo
                </button>
              </div>

              {confirmReset ? (
                <div className="rounded-xl border border-line bg-slate-50 p-3 space-y-2">
                  <p className="text-body font-semibold text-ink">Reset this live score back to 0–0?</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => void handleReset()}
                      className="btn-primary min-h-12 flex-1"
                    >
                      Yes, reset
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => setConfirmReset(false)}
                      className="btn-secondary min-h-12 flex-1"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => setConfirmReset(true)}
                    className="btn-compact min-h-12"
                  >
                    <RotateCcw size={16} aria-hidden />
                    Reset score
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy) || scoreA === scoreB}
                    aria-busy={busy === 'finish'}
                    onClick={() => void handleFinalize()}
                    className="btn-primary min-h-14 flex-1"
                  >
                    <Check size={18} aria-hidden />
                    {busy === 'finish' ? 'Saving…' : 'Finish & save game'}
                  </button>
                </div>
              )}
            </>
          )}

          {error ? (
            <p role="alert" className="notice notice-error text-body font-semibold">{error}</p>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  )
}
