import type {
  LiveScoringMode,
  MatchSide,
  RallyCourtOption,
  RallyMatch,
  RallySession,
} from '../types'
import { RALLY_MAX_COURT_COUNT } from '../types'

export interface RallyMatchRules {
  scoringMode: LiveScoringMode
  targetPoints: number
  winByTwo: boolean
  teamSize: 1 | 2
}

export type RallyScoreCheckStatus = 'valid_win' | 'needs_margin' | 'below_target' | 'tie' | 'invalid'

export interface RallyScoreCheckResult {
  status: RallyScoreCheckStatus
  winner: MatchSide | null
  message?: string
}

/**
 * Resolves the effective rules for a Rally match, preferring the rules
 * snapshotted on the match row so running games keep the rules they started with.
 */
export function resolveMatchRules(
  match: Pick<RallyMatch, 'live_scoring_mode' | 'live_win_by_two' | 'target_points' | 'team_size'>,
  session?: Pick<RallySession, 'scoring_mode' | 'scoring_target' | 'win_by_two' | 'team_size'> | null,
): RallyMatchRules {
  const scoringMode: LiveScoringMode = match.live_scoring_mode ?? session?.scoring_mode ?? 'side_out'
  const rawTarget = match.target_points ?? session?.scoring_target ?? 11
  const targetPoints = Number.isFinite(rawTarget) && rawTarget >= 1 ? Math.round(rawTarget) : 11
  const winByTwo = match.live_win_by_two ?? session?.win_by_two ?? true
  const rawSize = match.team_size ?? session?.team_size ?? 2
  const teamSize: 1 | 2 = rawSize === 1 ? 1 : 2
  return { scoringMode, targetPoints, winByTwo, teamSize }
}

/** Evaluates a final score against a match's target points and win-by-1 / win-by-2 rule. */
export function evaluateRallyScore(
  scoreA: number,
  scoreB: number,
  targetPoints: number,
  winByTwo: boolean,
): RallyScoreCheckResult {
  if (
    !Number.isInteger(scoreA)
    || !Number.isInteger(scoreB)
    || scoreA < 0
    || scoreB < 0
    || scoreA > 99
    || scoreB > 99
  ) {
    return { status: 'invalid', winner: null, message: 'Enter whole scores between 0 and 99.' }
  }
  if (scoreA === scoreB) {
    return { status: 'tie', winner: null, message: 'Games cannot end in a tie.' }
  }
  const winner: MatchSide = scoreA > scoreB ? 'a' : 'b'
  const hi = Math.max(scoreA, scoreB)
  const diff = Math.abs(scoreA - scoreB)
  if (hi < targetPoints) {
    return {
      status: 'below_target',
      winner,
      message: `Neither team reached ${targetPoints} points yet (${scoreA}–${scoreB}). Save as Ended early? The higher score wins.`,
    }
  }
  if (winByTwo && diff < 2) {
    return {
      status: 'needs_margin',
      winner,
      message: `This game is Win by 2 to ${targetPoints} — ${scoreA}–${scoreB} needs a 2-point lead to finish normally. Save as Ended early?`,
    }
  }
  return { status: 'valid_win', winner }
}

/** Returns true when a score completes the game under its target and win-by rules. */
export function isRallyGameWon(
  scoreA: number,
  scoreB: number,
  targetPoints: number,
  winByTwo: boolean,
): boolean {
  return evaluateRallyScore(scoreA, scoreB, targetPoints, winByTwo).status === 'valid_win'
}

/** Short plain-English badge summary for a game's rules. */
export function formatRallyRuleSummary(
  rules: Pick<RallyMatchRules, 'scoringMode' | 'targetPoints' | 'winByTwo'>,
): string {
  const modeLabel = rules.scoringMode === 'rally' ? 'Rally' : 'Side-out'
  const marginLabel = rules.winByTwo ? 'Win by 2' : 'Win by 1'
  return `${modeLabel} · To ${rules.targetPoints} · ${marginLabel}`
}

/**
 * Returns the court list to hand to the matchmaker:
 * - Selected venue courts when specific venue courts are picked.
 * - Virtual labels ("Court 1", "Court 2", ...) when the venue has no courts listed
 *   or when Open floor mode is active (no specific venue courts selected).
 */
export function buildRallyCourtList(
  availableCourts: RallyCourtOption[],
  selectedCourtIds: string[],
  courtCount: number,
): RallyCourtOption[] {
  const safeCount = Math.max(1, Math.min(Math.round(courtCount || 1), RALLY_MAX_COURT_COUNT))
  if (availableCourts.length === 0 || selectedCourtIds.length === 0) {
    return Array.from({ length: safeCount }, (_, i) => ({
      id: '',
      name: `Court ${i + 1}`,
      status: 'available',
    }))
  }
  const picked = availableCourts.filter((c) => selectedCourtIds.includes(c.id))
  if (picked.length > 0) return picked
  return Array.from({ length: safeCount }, (_, i) => ({
    id: '',
    name: `Court ${i + 1}`,
    status: 'available',
  }))
}
