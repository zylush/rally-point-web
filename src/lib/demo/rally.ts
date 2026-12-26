import type {
  CreateRallyMatchDraft,
  RallyConfigInput,
  RallyPlayer,
  RallySnapshot,
} from '../../types'
import { activeClubBySlug } from './access'
import { tidyName } from './account'
import { todayISO, uid } from './common'
import type { DemoDB } from './model'
import { canManageOpenPlayInDemo } from './openPlayExtras'
import { load, save } from './persistence'
import { applyRatedMatchOutcomeInDemo } from './playerStats'

function publicName(fullName?: string | null, nickname?: string | null, visibility?: string | null): string {
  if ((visibility ?? 'display_name') === 'hidden') return 'Anonymous player'
  const nick = tidyName(nickname)
  if (nick) return nick
  const full = tidyName(fullName)
  if (!full) return 'Player'
  const parts = full.split(' ')
  return parts.length <= 1 ? full : `${parts[0]} ${parts[parts.length - 1][0]}.`
}

function recomputeRallyStandings(db: DemoDB, rallySessionId: string) {
  const players = (db.rallyPlayers ?? []).filter((p) => p.rally_session_id === rallySessionId)
  const byId = new Map(players.map((p) => [p.id, p]))
  for (const p of players) {
    p.games_played = 0
    p.wins = 0
    p.losses = 0
    p.points_for = 0
    p.points_against = 0
    p.score_diff = 0
    p.win_streak = 0
    p.last_played_round = 0
  }
  const matches = (db.rallyMatches ?? [])
    .filter((m) => m.rally_session_id === rallySessionId && m.status === 'completed')
    .sort((a, b) => +new Date(a.completed_at ?? a.started_at) - +new Date(b.completed_at ?? b.started_at) || a.round_number - b.round_number)

  for (const m of matches) {
    const sa = Number(m.score_a ?? 0)
    const sb = Number(m.score_b ?? 0)
    for (const id of m.team_a_player_ids) {
      const p = byId.get(id)
      if (!p) continue
      p.games_played += 1
      p.wins += m.winner_side === 'a' ? 1 : 0
      p.losses += m.winner_side === 'b' ? 1 : 0
      p.points_for += sa
      p.points_against += sb
      p.score_diff = p.points_for - p.points_against
      p.win_streak = m.winner_side === 'a' ? p.win_streak + 1 : 0
      p.last_played_round = Math.max(p.last_played_round, m.round_number)
    }
    for (const id of m.team_b_player_ids) {
      const p = byId.get(id)
      if (!p) continue
      p.games_played += 1
      p.wins += m.winner_side === 'b' ? 1 : 0
      p.losses += m.winner_side === 'a' ? 1 : 0
      p.points_for += sb
      p.points_against += sa
      p.score_diff = p.points_for - p.points_against
      p.win_streak = m.winner_side === 'b' ? p.win_streak + 1 : 0
      p.last_played_round = Math.max(p.last_played_round, m.round_number)
    }
  }
}

function syncRosterInternal(db: DemoDB, rallySessionId: string, openPlayId: string, clubId: string) {
  db.rallyPlayers ??= []
  const existingRegIds = new Set(
    db.rallyPlayers.filter((p) => p.rally_session_id === rallySessionId && p.registration_id).map((p) => p.registration_id!),
  )
  const confirmed = (db.openPlayRegistrations ?? []).filter((r) => r.club_id === clubId && r.open_play_id === openPlayId && r.status === 'confirmed')
  for (const r of confirmed) {
    if (existingRegIds.has(r.id)) continue
    const member = r.member_id ? db.members.find((m) => m.id === r.member_id) : undefined
    const profile = member?.user_id ? db.profiles.find((p) => p.id === member.user_id) : undefined
    const vis = profile?.open_play_roster_visibility ?? 'display_name'
    const fullName = member?.full_name ?? r.guest_name ?? 'Walk-in guest'
    const ratingRow = profile
      ? (db.playerSeasonRatings ?? []).find((sr) => sr.user_id === profile.id)
      : undefined
    const rp: RallyPlayer = {
      id: uid('rp'),
      rally_session_id: rallySessionId,
      registration_id: r.id,
      member_id: r.member_id,
      user_id: member?.user_id ?? null,
      display_name: fullName,
      public_display_name: publicName(fullName, profile?.nickname, vis),
      photo_path: vis === 'hidden' ? null : (profile?.photo_path ?? null),
      photo_url: vis === 'hidden' ? null : (profile?.photo_path ?? null),
      skill_rating: ratingRow?.rating ?? 1200,
      is_active: true,
      games_played: 0,
      wins: 0,
      losses: 0,
      points_for: 0,
      points_against: 0,
      score_diff: 0,
      win_streak: 0,
      last_played_round: 0,
    }
    db.rallyPlayers.push(rp)
  }
}

function buildPayload(db: DemoDB, openPlayId: string, isPublic: boolean): RallySnapshot | null {
  const op = db.openPlays.find((x) => x.id === openPlayId)
  if (!op || !op.club_id) return null
  const club = db.clubs.find((c) => c.id === op.club_id)
  if (!club) return null
  const session = (db.rallySessions ?? []).find((s) => s.open_play_id === op.id) ?? null
  const courts = db.courts
    .filter((c) => c.club_id === op.club_id && (!op.venue_id || c.venue_id === op.venue_id) && c.status !== 'maintenance')
    .map((c) => ({ id: c.id, name: c.name, status: c.status }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const players = session
    ? (db.rallyPlayers ?? [])
      .filter((p) => p.rally_session_id === session.id)
      .sort((a, b) => b.wins - a.wins || b.score_diff - a.score_diff || b.points_for - a.points_for || a.games_played - b.games_played || a.display_name.localeCompare(b.display_name))
      .map((p) => isPublic
        ? { ...p, registration_id: null, member_id: null, user_id: null, skill_rating: null, display_name: p.public_display_name }
        : { ...p })
    : []

  const matches = session
    ? (db.rallyMatches ?? [])
      .filter((m) => m.rally_session_id === session.id && (!isPublic || m.status !== 'voided'))
      .sort((a, b) => (a.status === 'playing' ? 0 : 1) - (b.status === 'playing' ? 0 : 1) || +new Date(b.started_at) - +new Date(a.started_at))
    : []

  return {
    club: { id: club.id, slug: club.slug, name: club.name, logo_url: db.clubLogos?.[club.id] ?? null },
    open_play_id: op.id,
    open_play_title: op.title,
    start_at: op.start_at,
    end_at: op.end_at,
    session,
    available_courts: courts,
    players,
    matches,
  }
}

export const rallyOperations = {
  getRallyState(openPlayId: string): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op || !op.club_id) throw new Error('Open play session not found')
    if (!canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    return buildPayload(db, op.id, false)!
  },

  startOrUpdateRally(openPlayId: string, config: RallyConfigInput): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op || !op.club_id) throw new Error('Open play session not found')
    if (!canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    db.rallySessions ??= []
    let rs = db.rallySessions.find((s) => s.open_play_id === op.id)
    if (!rs) {
      rs = {
        id: uid('rs'),
        club_id: op.club_id,
        open_play_id: op.id,
        mode: config.mode,
        team_size: config.team_size,
        scoring_target: config.scoring_target,
        kotc_streak_cap: config.kotc_streak_cap,
        skill_balanced: config.skill_balanced,
        court_ids: config.court_ids,
        status: 'live',
        counts_for_rating: config.counts_for_rating,
        started_at: todayISO(),
        ended_at: null,
      }
      db.rallySessions.push(rs)
    } else {
      rs.mode = config.mode
      rs.team_size = config.team_size
      rs.scoring_target = config.scoring_target
      rs.kotc_streak_cap = config.kotc_streak_cap
      rs.skill_balanced = config.skill_balanced
      rs.court_ids = config.court_ids
      rs.counts_for_rating = config.counts_for_rating
      if (rs.status === 'completed') rs.status = 'live'
    }
    syncRosterInternal(db, rs.id, op.id, op.club_id)
    save(db)
    return buildPayload(db, op.id, false)!
  },

  syncRallyRoster(openPlayId: string): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op || !op.club_id) throw new Error('Open play session not found')
    if (!canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    const rs = (db.rallySessions ?? []).find((s) => s.open_play_id === op.id)
    if (!rs) throw new Error('Start Rally first')
    syncRosterInternal(db, rs.id, op.id, op.club_id)
    save(db)
    return buildPayload(db, op.id, false)!
  },

  toggleRallyPlayer(rallyPlayerId: string, isActive: boolean): RallySnapshot {
    const db = load()
    const rp = (db.rallyPlayers ?? []).find((p) => p.id === rallyPlayerId)
    if (!rp) throw new Error('Player not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === rp.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    rp.is_active = isActive
    save(db)
    return buildPayload(db, op.id, false)!
  },

  createRallyMatches(openPlayId: string, drafts: CreateRallyMatchDraft[]): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op || !op.club_id) throw new Error('Open play session not found')
    if (!canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    const rs = (db.rallySessions ?? []).find((s) => s.open_play_id === op.id)
    if (!rs) throw new Error('Start Rally first')
    if (rs.status !== 'live') throw new Error('Rally session has ended; restart settings to add more games')
    db.rallyMatches ??= []
    const nextRound = Math.max(0, ...db.rallyMatches.filter((m) => m.rally_session_id === rs.id).map((m) => m.round_number)) + 1
    const sessionPlayerIds = new Set((db.rallyPlayers ?? []).filter((p) => p.rally_session_id === rs.id).map((p) => p.id))
    for (const d of drafts) {
      if (d.court_id) {
        const court = db.courts.find((c) => c.id === d.court_id && c.club_id === op.club_id)
        if (!court || court.status === 'maintenance') {
          throw new Error('Match court must belong to this club and be available')
        }
      }
      if (d.team_a_player_ids.length !== rs.team_size || d.team_b_player_ids.length !== rs.team_size) {
        throw new Error(`Each team must have exactly ${rs.team_size} player(s)`)
      }
      const allIds = [...d.team_a_player_ids, ...d.team_b_player_ids]
      if (new Set(allIds).size !== allIds.length) {
        throw new Error('Players cannot appear twice in the same match')
      }
      if (!allIds.every((id) => sessionPlayerIds.has(id))) {
        throw new Error('All match players must belong to this Rally session')
      }
      db.rallyMatches.push({
        id: uid('rm'),
        rally_session_id: rs.id,
        round_number: d.round_number ?? nextRound,
        court_id: d.court_id ?? null,
        court_name: d.court_name,
        status: 'playing',
        team_a_player_ids: d.team_a_player_ids,
        team_b_player_ids: d.team_b_player_ids,
        score_a: null,
        score_b: null,
        winner_side: null,
        started_at: todayISO(),
        completed_at: null,
      })
    }
    save(db)
    return buildPayload(db, op.id, false)!
  },

  recordRallyScore(matchId: string, scoreA: number, scoreB: number): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to score Rally matches')
    }
    if (m.status === 'voided') {
      throw new Error('Cannot score a voided match')
    }
    if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB) || scoreA < 0 || scoreB < 0 || scoreA > 99 || scoreB > 99) {
      throw new Error('Scores must be between 0 and 99')
    }
    if (scoreA === scoreB) throw new Error('Games cannot end in a tie')
    const wasPlaying = m.status === 'playing'
    m.status = 'completed'
    m.score_a = Math.round(scoreA)
    m.score_b = Math.round(scoreB)
    m.winner_side = scoreA > scoreB ? 'a' : 'b'
    m.completed_at = todayISO()
    recomputeRallyStandings(db, rs.id)

    if (rs.counts_for_rating && wasPlaying) {
      const players = db.rallyPlayers ?? []
      const usersA = m.team_a_player_ids.map((id) => players.find((p) => p.id === id)?.user_id).filter((u): u is string => Boolean(u))
      const usersB = m.team_b_player_ids.map((id) => players.find((p) => p.id === id)?.user_id).filter((u): u is string => Boolean(u))
      applyRatedMatchOutcomeInDemo(db, usersA, usersB, m.winner_side, rs.mode === 'king_of_the_court')
    }

    save(db)
    return buildPayload(db, op.id, false)!
  },

  voidRallyMatch(matchId: string): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to void Rally matches')
    }
    m.status = 'voided'
    recomputeRallyStandings(db, rs.id)
    save(db)
    return buildPayload(db, op.id, false)!
  },

  endRallySession(openPlayId: string): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op || !op.club_id) throw new Error('Open play session not found')
    if (!canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to end this Rally session')
    }
    const rs = (db.rallySessions ?? []).find((s) => s.open_play_id === op.id)
    if (rs) {
      rs.status = 'completed'
      rs.ended_at = todayISO()
    }
    save(db)
    return buildPayload(db, op.id, false)!
  },

  publicRallyWatch(clubSlug: string, openPlayId: string): RallySnapshot | null {
    const db = load()
    const club = activeClubBySlug(db, clubSlug)
    if (!club) return null
    const op = db.openPlays.find((x) => x.club_id === club.id && x.id === openPlayId && (x.is_published ?? true) && x.status !== 'cancelled')
    if (!op) return null
    return buildPayload(db, op.id, true)
  },
}
