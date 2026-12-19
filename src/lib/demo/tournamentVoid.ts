import type { DemoDB, DemoTournamentMatch } from './model'

export function refreshEventStatusInDb(db: DemoDB, clubId: string, eventId: string | null | undefined) {
  if (!eventId) return
  const event = (db.clubTournamentEvents ?? []).find((e) => e.id === eventId && e.club_id === clubId)
  if (!event || event.status === 'cancelled') return

  const divisions = (db.clubTournaments ?? []).filter(
    (t) => t.club_id === clubId && t.event_id === eventId && t.status !== 'cancelled',
  )
  const total = divisions.length
  const live = divisions.filter((t) => t.status === 'live').length
  const setup = divisions.filter((t) => t.status === 'setup').length
  const completed = divisions.filter((t) => t.status === 'completed').length

  if (total === 0) {
    event.status = 'cancelled'
  } else if (live > 0 || (completed > 0 && setup > 0)) {
    event.status = 'live'
  } else if (completed === total) {
    event.status = 'completed'
  } else {
    event.status = 'setup'
  }
  event.updated_at = new Date().toISOString()
}

function clearMatchSide(match: DemoTournamentMatch, side: 'a' | 'b' | null | undefined) {
  if (side === 'a') {
    match.team_a_id = null
    match.team_a_player_ids = []
    match.team_a_entry_ids = []
  } else {
    match.team_b_id = null
    match.team_b_player_ids = []
    match.team_b_entry_ids = []
  }
  match.status = 'pending'
}

export function voidTournamentMatchInDb(db: DemoDB, clubId: string, tm: DemoTournamentMatch) {
  const matches = db.clubTournamentMatches ?? []
  const tournament = (db.clubTournaments ?? []).find((t) => t.id === tm.tournament_id && t.club_id === clubId)
  if (!tournament) return

  if (tournament.format === 'random_queue' || tournament.format === 'king_of_the_court') {
    tm.status = 'voided'
    tm.club_match_id = null
    return
  }

  if (
    tournament.format === 'pools_knockout'
    && (tm.stage ?? 'main') === 'pool'
    && matches.some(
      (m) =>
        m.club_id === clubId
        && m.tournament_id === tournament.id
        && (m.stage === 'main' || m.stage === 'third_place')
        && m.status !== 'voided',
    )
  ) {
    throw new Error('Cannot undo a pool match after the knockout bracket has started')
  }

  if (
    tournament.format === 'swiss'
    && matches.some(
      (m) =>
        m.club_id === clubId
        && m.tournament_id === tournament.id
        && m.round_number > tm.round_number
        && m.status !== 'voided',
    )
  ) {
    throw new Error('Cannot undo a Swiss match after the next round has been drawn')
  }

  if (tm.next_match_id) {
    const nextMatch = matches.find((nm) => nm.id === tm.next_match_id && nm.club_id === clubId)
    if (nextMatch) {
      if (nextMatch.status === 'completed') {
        throw new Error('Cannot void a bracket match after the next round has been played')
      }
      if (tm.stage === 'grand_finals') {
        nextMatch.status = 'pending'
        nextMatch.team_a_id = null
        nextMatch.team_b_id = null
        nextMatch.team_a_player_ids = []
        nextMatch.team_b_player_ids = []
        nextMatch.team_a_entry_ids = []
        nextMatch.team_b_entry_ids = []
      } else {
        clearMatchSide(nextMatch, tm.next_match_side)
      }
    }
  }

  if (tm.loser_next_match_id) {
    const loserNext = matches.find((lm) => lm.id === tm.loser_next_match_id && lm.club_id === clubId)
    if (loserNext) {
      if (loserNext.status === 'completed') {
        throw new Error('Cannot void a match after the next losers or bronze match has been played')
      }
      if (loserNext.status === 'bye' && loserNext.next_match_id) {
        const downstream = matches.find((dm) => dm.id === loserNext.next_match_id && dm.club_id === clubId)
        if (downstream) {
          if (downstream.status === 'completed') {
            throw new Error('Cannot void a match after the next losers match has been played')
          }
          clearMatchSide(downstream, loserNext.next_match_side)
        }
      }
      clearMatchSide(loserNext, tm.loser_next_match_side)
      loserNext.winner_side = null
      loserNext.completed_at = null
    }
  }

  if (tournament.status === 'completed') {
    tournament.status = 'live'
    tournament.completed_at = null
  }

  tm.status = 'ready'
  tm.winner_side = null
  tm.score_a = null
  tm.score_b = null
  tm.set_scores = null
  tm.is_walkover = false
  tm.club_match_id = null
  tm.completed_at = null
  tm.live_score_a = 0
  tm.live_score_b = 0
  tm.live_set_number = 1
  tm.live_sets_a = 0
  tm.live_sets_b = 0
  tm.live_completed_sets = []
  tm.live_history = []
  tm.live_started_at = null
  tm.live_updated_at = null
  tm.live_scorer_id = null
  tm.is_featured_on_tv = false

  refreshEventStatusInDb(db, clubId, tournament.event_id)
}
