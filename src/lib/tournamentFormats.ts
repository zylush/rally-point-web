import type { TournamentFormat, TournamentMatchFormat } from '../types'

export const TOURNAMENT_FORMAT_LABEL: Record<TournamentFormat, string> = {
  single_elimination: 'Single elimination',
  double_elimination: 'Double elimination',
  round_robin: 'Round robin',
  pools_knockout: 'Pools → Knockout',
  swiss: 'Swiss',
  random_queue: 'Random queue',
  king_of_the_court: 'King of the Court',
}

export function isStructuredTeamFormat(format: TournamentFormat): boolean {
  return (
    format === 'single_elimination'
    || format === 'double_elimination'
    || format === 'round_robin'
    || format === 'pools_knockout'
    || format === 'swiss'
  )
}

export function isQueueLikeFormat(format: TournamentFormat): boolean {
  return format === 'random_queue' || format === 'king_of_the_court'
}

export function formatTournamentType(
  format: TournamentFormat,
  teamSize: 1 | 2,
  matchFormat?: TournamentMatchFormat,
): string {
  const mode = TOURNAMENT_FORMAT_LABEL[format] ?? format
  const team = teamSize === 1 ? 'Singles' : 'Doubles'
  return matchFormat === 'best_of_3' ? `${mode} · ${team} · Best of 3` : `${mode} · ${team}`
}
