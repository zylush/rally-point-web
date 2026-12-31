import type {
  CreateRallyMatchDraft,
  LiveScoringMode,
  MatchSide,
  RallyConfigInput,
  RallyLivePointAction,
  RallyMatch,
  RallyPlayer,
  RallySnapshot,
  StartRallyLiveInput,
} from '../../types'
import {
  RALLY_MAX_COURT_COUNT,
  RALLY_MAX_TARGET_POINTS,
  RALLY_MIN_TARGET_POINTS,
  computePointRatio,
  pointRatioSortKey,
} from '../../types'
import { openPlayCourtIds } from '../openPlay'
import { evaluateRallyScore } from '../rallyRules'
import { activeClubBySlug } from './access'
import { tidyName } from './account'
import { todayISO, uid } from './common'
import type { DemoDB, DemoRallyMatch } from './model'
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

function syncRosterInternal(db: DemoDB, rallySessionId: string, openPlayId: string, clubId: string | null | undefined) {
  db.rallyPlayers ??= []
  const existingRegIds = new Set(
    db.rallyPlayers.filter((p) => p.rally_session_id === rallySessionId && p.registration_id).map((p) => p.registration_id!),
  )
  const confirmed = (db.openPlayRegistrations ?? []).filter((r) => (clubId ? r.club_id === clubId : !r.club_id) && r.open_play_id === openPlayId && r.status === 'confirmed')
  for (const r of confirmed) {
    if (existingRegIds.has(r.id)) continue
    const member = r.member_id ? db.members.find((m) => m.id === r.member_id) : undefined
    const profile = member?.user_id
      ? db.profiles.find((p) => p.id === member.user_id)
      : r.user_id
        ? db.profiles.find((p) => p.id === r.user_id)
        : undefined
    const vis = profile?.open_play_roster_visibility ?? 'display_name'
    const fullName = profile?.full_name ?? member?.full_name ?? r.guest_name ?? 'Walk-in guest'
    const ratingRow = profile
      ? (db.playerSeasonRatings ?? []).find((sr) => sr.user_id === profile.id)
      : undefined
    const rp: RallyPlayer = {
      id: uid('rp'),
      rally_session_id: rallySessionId,
      registration_id: r.id,
      member_id: r.member_id,
      user_id: member?.user_id ?? r.user_id ?? null,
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

function sanitizeRallyMatch(m: DemoRallyMatch): RallyMatch {
  const { live_history, ...rest } = m
  return {
    ...rest,
    live_scoring_mode: rest.live_scoring_mode ?? 'side_out',
    live_win_by_two: rest.live_win_by_two ?? true,
    live_score_a: Number(rest.live_score_a ?? 0),
    live_score_b: Number(rest.live_score_b ?? 0),
    live_serving_side: rest.live_serving_side ?? 'a',
    live_server_number: (rest.live_server_number ?? 2) as 1 | 2,
    live_history_count: Array.isArray(live_history) ? live_history.length : Number(rest.live_history_count ?? 0),
    live_started_at: rest.live_started_at ?? null,
    live_updated_at: rest.live_updated_at ?? null,
  }
}

function applyMatchScoreAndRatings(
  db: DemoDB,
  m: DemoRallyMatch,
  scoreA: number,
  scoreB: number,
  endedEarly = false,
) {
  const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
  if (!rs) return
  const target = m.target_points ?? rs.scoring_target ?? 11
  const winByTwo = m.live_win_by_two ?? rs.win_by_two ?? true
  const check = evaluateRallyScore(scoreA, scoreB, target, winByTwo)
  if (check.status === 'invalid' || check.status === 'tie') {
    throw new Error(check.message ?? 'Invalid score')
  }
  let markedEndedEarly = false
  if (check.status === 'below_target' || check.status === 'needs_margin') {
    if (!endedEarly) {
      throw new Error(check.message ?? 'Score does not meet winning condition yet')
    }
    markedEndedEarly = true
  }
  const wasPlaying = m.status === 'playing'
  m.status = 'completed'
  m.score_a = Math.round(scoreA)
  m.score_b = Math.round(scoreB)
  m.winner_side = check.winner!
  m.ended_early = markedEndedEarly
  m.completed_at = todayISO()
  recomputeRallyStandings(db, rs.id)

  if (rs.counts_for_rating && wasPlaying) {
    const players = db.rallyPlayers ?? []
    const usersA = m.team_a_player_ids.map((id) => players.find((p) => p.id === id)?.user_id).filter((u): u is string => Boolean(u))
    const usersB = m.team_b_player_ids.map((id) => players.find((p) => p.id === id)?.user_id).filter((u): u is string => Boolean(u))
    applyRatedMatchOutcomeInDemo(db, usersA, usersB, m.winner_side, rs.mode === 'king_of_the_court')
  }
}

function buildPayload(db: DemoDB, openPlayId: string, isPublic: boolean): RallySnapshot | null {
  const op = db.openPlays.find((x) => x.id === openPlayId)
  if (!op) return null
  const isPlayerHosted = Boolean(op.host_user_id)
  const club = op.club_id ? db.clubs.find((c) => c.id === op.club_id) : undefined
  if (!isPlayerHosted && !club) return null
  const hostedVenue = op.hosted_venue_id ? db.venues.find((v) => v.id === op.hosted_venue_id) : undefined
  const session = (db.rallySessions ?? []).find((s) => s.open_play_id === op.id) ?? null
  const courts = !isPlayerHosted && club
    ? db.courts
        .filter((c) => c.club_id === op.club_id && (!op.venue_id || c.venue_id === op.venue_id) && c.status !== 'maintenance')
        .map((c) => ({ id: c.id, name: c.name, status: c.status }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : []

  const players = session
    ? (db.rallyPlayers ?? [])
      .filter((p) => p.rally_session_id === session.id)
      .sort((a, b) =>
        b.wins - a.wins
        || b.score_diff - a.score_diff
        || pointRatioSortKey(b.points_for, b.points_against) - pointRatioSortKey(a.points_for, a.points_against)
        || b.points_for - a.points_for
        || a.games_played - b.games_played
        || a.display_name.localeCompare(b.display_name),
      )
      .map((p) => {
        const enriched = { ...p, point_ratio: computePointRatio(p.points_for, p.points_against) }
        return isPublic
          ? { ...enriched, registration_id: null, member_id: null, user_id: null, skill_rating: null, display_name: p.public_display_name }
          : enriched
      })
    : []

  const matches = session
    ? (db.rallyMatches ?? [])
      .filter((m) => m.rally_session_id === session.id && (!isPublic || m.status !== 'voided'))
      .sort((a, b) => (a.status === 'playing' ? 0 : 1) - (b.status === 'playing' ? 0 : 1) || +new Date(b.started_at) - +new Date(a.started_at))
      .map(sanitizeRallyMatch)
    : []

  return {
    club: isPlayerHosted
      ? { id: '', slug: '', name: op.custom_place_name || hostedVenue?.name || 'Community Open Play', logo_url: null }
      : { id: club!.id, slug: club!.slug, name: club!.name, logo_url: db.clubLogos?.[club!.id] ?? null },
    open_play_id: op.id,
    open_play_title: op.title,
    is_player_hosted: isPlayerHosted,
    start_at: op.start_at,
    end_at: op.end_at,
    session,
    open_play_court_ids: isPlayerHosted ? [] : openPlayCourtIds(op),
    available_courts: courts,
    players,
    matches,
  }
}

export const rallyOperations = {
  getRallyState(openPlayId: string): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found')
    if (!canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    return buildPayload(db, op.id, false)!
  },

  startOrUpdateRally(openPlayId: string, config: RallyConfigInput): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found')
    if (!canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    const countsForRating = op.host_user_id ? false : config.counts_for_rating
    const scoringTarget = Math.round(Number(config.scoring_target))
    if (!Number.isFinite(scoringTarget) || scoringTarget < RALLY_MIN_TARGET_POINTS || scoringTarget > RALLY_MAX_TARGET_POINTS) {
      throw new Error(`Points to win must be between ${RALLY_MIN_TARGET_POINTS} and ${RALLY_MAX_TARGET_POINTS}`)
    }
    const scoringMode: LiveScoringMode = config.scoring_mode ?? 'side_out'
    if (scoringMode !== 'side_out' && scoringMode !== 'rally') {
      throw new Error('Choose side-out or rally scoring')
    }
    const winByTwo = config.win_by_two ?? true
    const courtCount = Math.round(Number(config.court_count ?? Math.max(1, config.court_ids.length || 1)))
    if (!Number.isFinite(courtCount) || courtCount < 1 || courtCount > RALLY_MAX_COURT_COUNT) {
      throw new Error(`Number of courts must be between 1 and ${RALLY_MAX_COURT_COUNT}`)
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
        scoring_mode: scoringMode,
        scoring_target: scoringTarget,
        win_by_two: winByTwo,
        kotc_streak_cap: config.kotc_streak_cap,
        skill_balanced: config.skill_balanced,
        court_count: courtCount,
        court_ids: config.court_ids,
        status: 'live',
        counts_for_rating: countsForRating,
        started_at: todayISO(),
        ended_at: null,
      }
      db.rallySessions.push(rs)
    } else {
      rs.mode = config.mode
      rs.team_size = config.team_size
      rs.scoring_mode = scoringMode
      rs.scoring_target = scoringTarget
      rs.win_by_two = winByTwo
      rs.kotc_streak_cap = config.kotc_streak_cap
      rs.skill_balanced = config.skill_balanced
      rs.court_count = courtCount
      rs.court_ids = config.court_ids
      rs.counts_for_rating = countsForRating
      if (rs.status === 'completed') rs.status = 'live'
    }
    syncRosterInternal(db, rs.id, op.id, op.club_id)
    save(db)
    return buildPayload(db, op.id, false)!
  },

  syncRallyRoster(openPlayId: string): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found')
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
    if (!op || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    rp.is_active = isActive
    save(db)
    return buildPayload(db, op.id, false)!
  },

  createRallyMatches(openPlayId: string, drafts: CreateRallyMatchDraft[]): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found')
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
      const matchMode: LiveScoringMode = rs.scoring_mode ?? 'side_out'
      const matchWinByTwo = rs.win_by_two ?? true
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
        live_scoring_mode: matchMode,
        live_win_by_two: matchWinByTwo,
        live_score_a: 0,
        live_score_b: 0,
        live_serving_side: 'a',
        live_server_number: matchMode === 'side_out' && rs.team_size === 2 ? 2 : 1,
        live_history: [],
        live_history_count: 0,
        live_started_at: null,
        live_updated_at: null,
        target_points: rs.scoring_target,
        team_size: rs.team_size,
        ended_early: false,
      })
    }
    save(db)
    return buildPayload(db, op.id, false)!
  },

  recordRallyScore(matchId: string, scoreA: number, scoreB: number, endedEarly = false): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to score Rally matches')
    }
    if (m.status === 'voided') {
      throw new Error('Cannot score a voided match')
    }
    applyMatchScoreAndRatings(db, m, scoreA, scoreB, endedEarly)
    save(db)
    return buildPayload(db, op.id, false)!
  },

  startRallyLiveScoring(matchId: string, input: StartRallyLiveInput = {}): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to score Rally matches')
    }
    if (m.status !== 'playing') {
      throw new Error('Only an active game can start live scoring')
    }
    if (m.live_started_at && (Number(m.live_score_a ?? 0) > 0 || Number(m.live_score_b ?? 0) > 0)) {
      throw new Error('This game already has a live score. Reset it first to start again.')
    }
    const mode: LiveScoringMode = input.scoring_mode ?? m.live_scoring_mode ?? rs.scoring_mode ?? 'side_out'
    if (mode !== 'rally' && mode !== 'side_out') {
      throw new Error('Choose rally or side-out scoring')
    }
    const serve: MatchSide = input.serving_side ?? 'a'
    if (serve !== 'a' && serve !== 'b') {
      throw new Error('Choose Team A or Team B to serve first')
    }
    const matchTeamSize = m.team_size ?? rs.team_size
    const now = todayISO()
    m.live_scoring_mode = mode
    m.live_win_by_two = input.win_by_two ?? m.live_win_by_two ?? rs.win_by_two ?? true
    m.live_score_a = 0
    m.live_score_b = 0
    m.live_serving_side = serve
    m.live_server_number = mode === 'side_out' && matchTeamSize === 2 ? 2 : 1
    m.live_history = []
    m.live_started_at = now
    m.live_updated_at = now
    save(db)
    return buildPayload(db, op.id, false)!
  },

  recordRallyLivePoint(matchId: string, action: RallyLivePointAction): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to score Rally matches')
    }
    if (m.status !== 'playing' || !m.live_started_at) {
      throw new Error('Start live scoring before updating the score')
    }
    if (!['rally_a', 'rally_b', 'point_a', 'point_b', 'switch_serve'].includes(action)) {
      throw new Error('Unknown live score action')
    }

    let a = Number(m.live_score_a ?? 0)
    let b = Number(m.live_score_b ?? 0)
    let serve: MatchSide = m.live_serving_side ?? 'a'
    let server: 1 | 2 = (m.live_server_number ?? 1) as 1 | 2
    const mode: LiveScoringMode = m.live_scoring_mode ?? 'side_out'
    const history = (m.live_history ?? []).slice()
    const snapshot = { a, b, serving_side: serve, server_number: server }

    const matchTeamSize = m.team_size ?? rs.team_size
    if (action === 'rally_a') {
      if (mode === 'rally') {
        a += 1
        serve = 'a'
        server = 1
      } else if (serve === 'a') {
        a += 1
      } else if (matchTeamSize === 2 && server === 1) {
        server = 2
      } else {
        serve = 'a'
        server = 1
      }
    } else if (action === 'rally_b') {
      if (mode === 'rally') {
        b += 1
        serve = 'b'
        server = 1
      } else if (serve === 'b') {
        b += 1
      } else if (matchTeamSize === 2 && server === 1) {
        server = 2
      } else {
        serve = 'b'
        server = 1
      }
    } else if (action === 'point_a') {
      a += 1
    } else if (action === 'point_b') {
      b += 1
    } else if (action === 'switch_serve') {
      if (mode === 'side_out' && matchTeamSize === 2) {
        if (serve === 'a' && server === 1) server = 2
        else if (serve === 'a' && server === 2) { serve = 'b'; server = 1 }
        else if (serve === 'b' && server === 1) server = 2
        else { serve = 'a'; server = 1 }
      } else {
        serve = serve === 'a' ? 'b' : 'a'
        server = 1
      }
    }

    if (a > 99 || b > 99) {
      throw new Error('Scores must be between 0 and 99')
    }

    history.push(snapshot)
    if (history.length > 200) history.shift()

    m.live_score_a = a
    m.live_score_b = b
    m.live_serving_side = serve
    m.live_server_number = server
    m.live_history = history
    m.live_updated_at = todayISO()
    save(db)
    return buildPayload(db, op.id, false)!
  },

  undoRallyLivePoint(matchId: string): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to score Rally matches')
    }
    if (m.status !== 'playing' || !m.live_started_at) {
      throw new Error('Start live scoring before undoing a point')
    }
    const history = (m.live_history ?? []).slice()
    const prev = history.pop()
    if (!prev) throw new Error('Nothing to undo')
    m.live_score_a = prev.a
    m.live_score_b = prev.b
    m.live_serving_side = prev.serving_side
    m.live_server_number = prev.server_number
    m.live_history = history
    m.live_updated_at = todayISO()
    save(db)
    return buildPayload(db, op.id, false)!
  },

  resetRallyLiveScore(matchId: string): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to score Rally matches')
    }
    if (m.status !== 'playing') {
      throw new Error('Only an active game can reset live scoring')
    }
    const matchTeamSize = m.team_size ?? rs.team_size
    m.live_score_a = 0
    m.live_score_b = 0
    m.live_server_number = (m.live_scoring_mode ?? 'side_out') === 'side_out' && matchTeamSize === 2 ? 2 : 1
    m.live_history = []
    m.live_updated_at = todayISO()
    save(db)
    return buildPayload(db, op.id, false)!
  },

  finalizeRallyLiveMatch(matchId: string, endedEarly = false): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to score Rally matches')
    }
    if (m.status !== 'playing' || !m.live_started_at) {
      throw new Error('Start live scoring before finishing this game')
    }
    const sa = Number(m.live_score_a ?? 0)
    const sb = Number(m.live_score_b ?? 0)
    if (sa === sb) throw new Error('Games cannot end in a tie')
    applyMatchScoreAndRatings(db, m, sa, sb, endedEarly)
    save(db)
    return buildPayload(db, op.id, false)!
  },

  voidRallyMatch(matchId: string): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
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
    if (!op) throw new Error('Open play session not found')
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

  publicRallyWatch(clubSlug: string | null | undefined, openPlayId: string): RallySnapshot | null {
    const db = load()
    if (!clubSlug) {
      const op = db.openPlays.find(
        (x) =>
          x.id === openPlayId
          && Boolean(x.host_user_id)
          && (x.is_published ?? true)
          && !x.hidden_by_platform
          && x.status !== 'cancelled'
          && (!x.hosted_venue_id || (x.venue_approval_status ?? 'approved') === 'approved'),
      )
      if (!op) return null
      return buildPayload(db, op.id, true)
    }
    const club = activeClubBySlug(db, clubSlug)
    if (!club) return null
    const op = db.openPlays.find((x) => x.club_id === club.id && x.id === openPlayId && (x.is_published ?? true) && x.status !== 'cancelled')
    if (!op) return null
    return buildPayload(db, op.id, true)
  },
}
