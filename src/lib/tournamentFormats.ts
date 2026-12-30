import type { TournamentFormat, TournamentMatchFormat, TournamentRegistration } from '../types'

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

export function registrationStatusMeta(
  reg: Pick<TournamentRegistration, 'status' | 'is_free_agent' | 'waitlist_position'>,
): {
  label: string
  className: string
} {
  if (reg.status === 'confirmed') return { label: 'Registered & confirmed', className: 'pill-ok' }
  if (reg.status === 'pending_partner') {
    return reg.is_free_agent
      ? { label: 'Free agent — waiting to be paired', className: 'pill-brand' }
      : { label: 'Waiting for partner', className: 'pill-brand' }
  }
  if (reg.status === 'pending_payment') return { label: 'Place held — pay now', className: 'pill-warn' }
  if (reg.status === 'awaiting_confirmation') return { label: 'Payment sent — waiting for club', className: 'pill-brand' }
  if (reg.status === 'offered') return { label: 'Place offered — claim now', className: 'pill-brand' }
  if (reg.status === 'waitlisted') {
    return {
      label: `Waitlist #${reg.waitlist_position ?? 1}`,
      className: 'pill-warn',
    }
  }
  if (reg.status === 'expired') return { label: 'Time ran out', className: 'bg-slate-200 text-slate-800' }
  if (reg.status === 'rejected') return { label: 'Declined', className: 'pill-warn' }
  return { label: 'Cancelled', className: 'bg-slate-200 text-slate-800' }
}

export function myRegistrationStatusLabel(
  reg: Pick<TournamentRegistration, 'status' | 'is_free_agent' | 'waitlist_position'>,
): string {
  return registrationStatusMeta(reg).label
}

export function myRegistrationStatusClass(
  reg: Pick<TournamentRegistration, 'status' | 'is_free_agent' | 'waitlist_position'>,
): string {
  return registrationStatusMeta(reg).className
}
