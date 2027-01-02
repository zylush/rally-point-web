import type {
  AddRallyPlayerInput,
  CreateRallyMatchDraft,
  LiveScoringMode,
  MatchSide,
  OpenPlayRegistration,
  RallyAttendanceStatus,
  RallyAuditAction,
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

function registrationHasPaid(r?: OpenPlayRegistration): boolean {
  if (!r) return false
  const fee = Number(r.fee_amount ?? 0)
  if (fee <= 0) return false
  return Boolean(
    r.transaction_id
    || r.payment_submitted_at
    || (r.is_walk_in && r.door_payment_method && r.door_payment_method !== 'comped'),
  )
}

function isPlayerInActiveMatch(db: DemoDB, rallySessionId: string, rallyPlayerId: string): boolean {
  return (db.rallyMatches ?? []).some(
    (m) =>
      m.rally_session_id === rallySessionId
      && m.status === 'playing'
      && (m.team_a_player_ids.includes(rallyPlayerId) || m.team_b_player_ids.includes(rallyPlayerId)),
  )
}

function logRallyAudit(
  db: DemoDB,
  rallySessionId: string,
  action: RallyAuditAction,
  rallyPlayerId: string | null,
  matchId: string | null,
  details: Record<string, unknown>,
) {
  db.rallyAuditLog ??= []
  const actor = db.sessionUserId ? db.profiles.find((p) => p.id === db.sessionUserId)?.full_name ?? null : null
  db.rallyAuditLog.unshift({
    id: uid('ral'),
    rally_session_id: rallySessionId,
    action,
    rally_player_id: rallyPlayerId,
    match_id: matchId,
    actor_name: actor,
    details,
    created_at: todayISO(),
  })
  if (db.rallyAuditLog.length > 200) db.rallyAuditLog.length = 200
}

function syncRosterInternal(db: DemoDB, rallySessionId: string, openPlayId: string, clubId: string, logChanges = false) {
  db.rallyPlayers ??= []
  const regs = (db.openPlayRegistrations ?? []).filter((r) => r.club_id === clubId && r.open_play_id === openPlayId)
  const regById = new Map(regs.map((r) => [r.id, r]))
  const existingByReg = new Map(
    db.rallyPlayers
      .filter((p) => p.rally_session_id === rallySessionId && p.registration_id)
      .map((p) => [p.registration_id!, p]),
  )

  for (const r of regs) {
    if (r.status !== 'confirmed') continue
    const existing = existingByReg.get(r.id)
    const nextStatus: RallyAttendanceStatus = r.checked_in_at ? 'checked_in' : 'offline'
    const member = r.member_id ? db.members.find((m) => m.id === r.member_id) : undefined
    const profile = member?.user_id ? db.profiles.find((p) => p.id === member.user_id) : undefined
    const vis = profile?.open_play_roster_visibility ?? 'display_name'
    const fullName = (member?.full_name ?? tidyName(r.guest_name)) || 'Walk-in guest'
    if (!existing) {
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
        is_active: nextStatus === 'checked_in',
        attendance_status: nextStatus,
        checked_in_at: r.checked_in_at ?? null,
        checked_out_at: null,
        removed_at: null,
        removed_reason: null,
        is_guest: !r.member_id,
        has_paid: registrationHasPaid(r),
        fee_amount: Number(r.fee_amount ?? 0),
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
      if (logChanges) {
        logRallyAudit(db, rallySessionId, 'player_added', rp.id, null, {
          display_name: rp.display_name,
          attendance_status: nextStatus,
          source: 'door_desk',
        })
      }
    } else {
      const prevStatus: RallyAttendanceStatus = existing.attendance_status ?? (existing.is_active ? 'checked_in' : 'offline')
      existing.attendance_status = nextStatus
      existing.is_active = nextStatus === 'checked_in'
      existing.checked_in_at = r.checked_in_at ?? null
      if (prevStatus === 'checked_in' && nextStatus === 'offline') {
        existing.checked_out_at = todayISO()
      }
      existing.removed_at = null
      existing.removed_reason = null
      existing.has_paid = registrationHasPaid(r)
      existing.fee_amount = Number(r.fee_amount ?? 0)
      if (!existing.member_id && r.guest_name && tidyName(r.guest_name) && existing.display_name !== tidyName(r.guest_name)) {
        const clean = tidyName(r.guest_name)
        existing.display_name = clean
        existing.public_display_name = publicName(clean, null, 'display_name')
      }
      if (logChanges && prevStatus !== nextStatus) {
        logRallyAudit(db, rallySessionId, nextStatus === 'checked_in' ? 'checked_in' : 'checked_out', existing.id, null, {
          display_name: existing.display_name,
          from_status: prevStatus,
          to_status: nextStatus,
          in_active_match: isPlayerInActiveMatch(db, rallySessionId, existing.id),
          source: 'door_desk',
        })
      }
    }
  }

  for (const rp of db.rallyPlayers.filter((p) => p.rally_session_id === rallySessionId && p.registration_id)) {
    const r = regById.get(rp.registration_id!)
    if (r && r.status !== 'confirmed' && rp.attendance_status !== 'removed') {
      rp.attendance_status = 'removed'
      rp.is_active = false
      rp.removed_at = rp.removed_at ?? r.updated_at ?? todayISO()
      rp.removed_reason = rp.removed_reason ?? r.decision_reason ?? 'Cancelled'
      if (logChanges) {
        logRallyAudit(db, rallySessionId, 'player_removed', rp.id, null, {
          display_name: rp.display_name,
          reason: rp.removed_reason,
          had_paid: registrationHasPaid(r),
          fee_amount: Number(r.fee_amount ?? 0),
          in_active_match: isPlayerInActiveMatch(db, rallySessionId, rp.id),
          source: 'registration_change',
        })
      }
    }
  }
}

export function syncRallyFromRegistrationInDemo(db: DemoDB, openPlayId: string, clubId: string) {
  const rs = (db.rallySessions ?? []).find((s) => s.open_play_id === openPlayId && s.status !== 'completed')
  if (!rs) return
  syncRosterInternal(db, rs.id, openPlayId, clubId, true)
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
  if (!op || !op.club_id) return null
  const club = db.clubs.find((c) => c.id === op.club_id)
  if (!club) return null
  const session = (db.rallySessions ?? []).find((s) => s.open_play_id === op.id) ?? null
  const courts = db.courts
    .filter((c) => c.club_id === op.club_id && (!op.venue_id || c.venue_id === op.venue_id) && c.status !== 'maintenance')
    .map((c) => ({ id: c.id, name: c.name, status: c.status }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const regById = new Map((db.openPlayRegistrations ?? []).filter((r) => r.open_play_id === op.id).map((r) => [r.id, r]))
  const players = session
    ? (db.rallyPlayers ?? [])
      .filter((p) => p.rally_session_id === session.id)
      .filter((p) => !isPublic || (p.attendance_status ?? (p.is_active ? 'checked_in' : 'offline')) !== 'removed' || p.games_played > 0)
      .sort((a, b) => {
        const aRemovedZero = a.attendance_status === 'removed' && a.games_played === 0 ? 1 : 0
        const bRemovedZero = b.attendance_status === 'removed' && b.games_played === 0 ? 1 : 0
        return aRemovedZero - bRemovedZero
          || b.wins - a.wins
          || b.score_diff - a.score_diff
          || pointRatioSortKey(b.points_for, b.points_against) - pointRatioSortKey(a.points_for, a.points_against)
          || b.points_for - a.points_for
          || a.games_played - b.games_played
          || a.display_name.localeCompare(b.display_name)
      })
      .map((p) => {
        const reg = p.registration_id ? regById.get(p.registration_id) : undefined
        const status: RallyAttendanceStatus = p.attendance_status ?? (p.is_active ? 'checked_in' : 'offline')
        const enriched: RallyPlayer = {
          ...p,
          attendance_status: status,
          is_active: status === 'checked_in',
          is_guest: !p.member_id,
          has_paid: isPublic ? false : registrationHasPaid(reg),
          fee_amount: isPublic ? null : Number(reg?.fee_amount ?? 0),
          point_ratio: computePointRatio(p.points_for, p.points_against),
        }
        return isPublic
          ? {
            ...enriched,
            registration_id: null,
            member_id: null,
            user_id: null,
            skill_rating: null,
            checked_in_at: null,
            checked_out_at: null,
            removed_at: null,
            removed_reason: null,
            display_name: p.public_display_name,
          }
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
    club: { id: club.id, slug: club.slug, name: club.name, logo_url: db.clubLogos?.[club.id] ?? null },
    open_play_id: op.id,
    open_play_title: op.title,
    start_at: op.start_at,
    end_at: op.end_at,
    session,
    open_play_court_ids: openPlayCourtIds(op),
    available_courts: courts,
    players,
    matches,
    audit_log: isPublic || !session
      ? []
      : (db.rallyAuditLog ?? [])
        .filter((a) => a.rally_session_id === session.id)
        .slice(0, 50)
        .map(({ rally_session_id: _rs, ...rest }) => rest),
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
        counts_for_rating: config.counts_for_rating,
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

  setRallyPlayerAttendance(rallyPlayerId: string, status: 'checked_in' | 'offline'): RallySnapshot {
    const db = load()
    const rp = (db.rallyPlayers ?? []).find((p) => p.id === rallyPlayerId)
    if (!rp) throw new Error('Player not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === rp.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    const prevStatus: RallyAttendanceStatus = rp.attendance_status ?? (rp.is_active ? 'checked_in' : 'offline')
    if (prevStatus === 'removed') {
      throw new Error('Removed players cannot be checked in; add them again first')
    }
    if (prevStatus === status) {
      return buildPayload(db, op.id, false)!
    }
    const inMatch = isPlayerInActiveMatch(db, rs.id, rp.id)
    const nowIso = todayISO()
    rp.attendance_status = status
    rp.is_active = status === 'checked_in'
    if (status === 'checked_in') {
      rp.checked_in_at = nowIso
    } else {
      rp.checked_in_at = null
      rp.checked_out_at = nowIso
    }
    if (rp.registration_id) {
      const reg = (db.openPlayRegistrations ?? []).find((r) => r.id === rp.registration_id && r.status === 'confirmed')
      if (reg) {
        reg.checked_in_at = status === 'checked_in' ? nowIso : null
        reg.updated_at = nowIso
      }
    }
    logRallyAudit(db, rs.id, status === 'checked_in' ? 'checked_in' : 'checked_out', rp.id, null, {
      display_name: rp.display_name,
      from_status: prevStatus,
      to_status: status,
      in_active_match: inMatch,
      source: 'rally',
    })
    save(db)
    return buildPayload(db, op.id, false)!
  },

  toggleRallyPlayer(rallyPlayerId: string, isActive: boolean): RallySnapshot {
    return this.setRallyPlayerAttendance(rallyPlayerId, isActive ? 'checked_in' : 'offline')
  },

  addRallyPlayer(openPlayId: string, input: AddRallyPlayerInput): RallySnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op || !op.club_id) throw new Error('Open play session not found')
    if (!canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    const rs = (db.rallySessions ?? []).find((s) => s.open_play_id === op.id)
    if (!rs) throw new Error('Start Rally first')
    if (rs.status === 'completed') throw new Error('Rally session has ended; restart settings to add players')
    const guestName = input.guest_name ? tidyName(input.guest_name) : ''
    if (Boolean(input.member_id) === Boolean(guestName)) {
      throw new Error('Pick a club member or enter a guest name')
    }
    db.openPlayRegistrations ??= []
    let memberName: string | undefined
    if (input.member_id) {
      const m = db.members.find((row) => row.club_id === op.club_id && row.id === input.member_id)
      if (!m) throw new Error('Member not found in this club')
      memberName = m.full_name
      const activeStatuses = new Set(['holding', 'awaiting_confirmation', 'confirmed', 'waitlisted', 'offered'])
      if (db.openPlayRegistrations.some((r) => r.open_play_id === op.id && r.member_id === m.id && activeStatuses.has(r.status))) {
        throw new Error('This player already has a spot or waitlist entry in this session')
      }
    }
    const occupied = db.openPlayRegistrations.filter((r) => r.open_play_id === op.id && (r.status === 'confirmed' || r.status === 'holding' || r.status === 'awaiting_confirmation')).length
    const isOver = occupied >= op.capacity
    if (isOver && !input.allow_over_capacity) {
      throw new Error('Session is full. Turn on "Seat past capacity" to add a player.')
    }
    const paymentMethod = input.payment_method ?? 'comped'
    const amount = paymentMethod === 'comped' ? 0 : Math.round(Math.max(0, Number(input.amount ?? op.fee ?? 0)) * 100) / 100
    const nowIso = todayISO()
    let txId: string | null = null
    if (amount > 0) {
      txId = uid('tx')
      db.transactions.unshift({
        id: txId,
        club_id: op.club_id,
        venue_id: op.venue_id ?? null,
        verification_status: 'unverified',
        member_id: input.member_id ?? null,
        amount,
        service_fee: 0,
        type: 'walk_in',
        description: `Open play walk-in: ${op.title} · ${memberName ?? guestName} (${paymentMethod})`,
        created_at: nowIso,
        created_by: db.sessionUserId ?? undefined,
      })
    }
    const checkedIn = input.checked_in ?? true
    const reg: OpenPlayRegistration = {
      id: uid('opr'),
      club_id: op.club_id,
      venue_id: op.venue_id ?? null,
      open_play_id: op.id,
      member_id: input.member_id ?? null,
      guest_name: guestName || null,
      is_walk_in: true,
      is_over_capacity: isOver,
      door_payment_method: paymentMethod,
      checked_in_at: checkedIn ? nowIso : null,
      status: 'confirmed',
      fee_amount: amount,
      platform_fee_php: 0,
      confirmed_at: nowIso,
      transaction_id: txId,
      created_at: nowIso,
      updated_at: nowIso,
    }
    db.openPlayRegistrations.push(reg)
    syncRosterInternal(db, rs.id, op.id, op.club_id, true)
    save(db)
    return buildPayload(db, op.id, false)!
  },

  editRallyPlayer(rallyPlayerId: string, displayName: string): RallySnapshot {
    const db = load()
    const clean = tidyName(displayName)
    if (clean.length < 1 || clean.length > 80) {
      throw new Error('Player name must be between 1 and 80 characters')
    }
    const rp = (db.rallyPlayers ?? []).find((p) => p.id === rallyPlayerId)
    if (!rp) throw new Error('Player not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === rp.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    if (rp.display_name === clean) {
      return buildPayload(db, op.id, false)!
    }
    const oldName = rp.display_name
    const profile = rp.user_id ? db.profiles.find((p) => p.id === rp.user_id) : undefined
    rp.display_name = clean
    rp.public_display_name = publicName(clean, profile?.nickname, profile?.open_play_roster_visibility ?? 'display_name')
    if (!rp.member_id && rp.registration_id) {
      const reg = (db.openPlayRegistrations ?? []).find((r) => r.id === rp.registration_id)
      if (reg) {
        reg.guest_name = clean
        reg.updated_at = todayISO()
      }
    }
    logRallyAudit(db, rs.id, 'player_edited', rp.id, null, {
      old_name: oldName,
      new_name: clean,
      source: 'rally',
    })
    save(db)
    return buildPayload(db, op.id, false)!
  },

  removeRallyPlayer(rallyPlayerId: string, reason?: string | null): RallySnapshot {
    const db = load()
    const rp = (db.rallyPlayers ?? []).find((p) => p.id === rallyPlayerId)
    if (!rp) throw new Error('Player not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === rp.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    if (rp.attendance_status === 'removed') {
      return buildPayload(db, op.id, false)!
    }
    const cleanReason = tidyName(reason) || 'Removed by host'
    const inMatch = isPlayerInActiveMatch(db, rs.id, rp.id)
    const nowIso = todayISO()
    let hadPaid = false
    let feeAmount = 0
    if (rp.registration_id) {
      const reg = (db.openPlayRegistrations ?? []).find((r) => r.id === rp.registration_id)
      if (reg) {
        hadPaid = registrationHasPaid(reg)
        feeAmount = Number(reg.fee_amount ?? 0)
        reg.status = 'cancelled'
        reg.decision_reason = cleanReason
        reg.waitlist_position = null
        reg.hold_expires_at = null
        reg.offer_expires_at = null
        reg.checked_in_at = null
        reg.updated_at = nowIso
      }
    }
    rp.attendance_status = 'removed'
    rp.is_active = false
    rp.removed_at = nowIso
    rp.removed_reason = cleanReason
    logRallyAudit(db, rs.id, 'player_removed', rp.id, null, {
      display_name: rp.display_name,
      reason: cleanReason,
      had_paid: hadPaid,
      fee_amount: feeAmount,
      in_active_match: inMatch,
      source: 'rally',
    })
    save(db)
    return buildPayload(db, op.id, false)!
  },

  swapRallyMatchPlayer(
    matchId: string,
    outPlayerId: string,
    inPlayerId: string,
    markOutOffline = false,
  ): RallySnapshot {
    const db = load()
    const m = (db.rallyMatches ?? []).find((x) => x.id === matchId)
    if (!m) throw new Error('Match not found')
    const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
    const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to run Rally for this session')
    }
    if (m.status !== 'playing') {
      throw new Error('Players can only be swapped during an active game')
    }
    const side: 'a' | 'b' | null = m.team_a_player_ids.includes(outPlayerId)
      ? 'a'
      : m.team_b_player_ids.includes(outPlayerId)
        ? 'b'
        : null
    if (!side) throw new Error('Outgoing player is not in this game')
    if (outPlayerId === inPlayerId) return buildPayload(db, op.id, false)!

    const rpOut = (db.rallyPlayers ?? []).find((p) => p.id === outPlayerId && p.rally_session_id === rs.id)
    const rpIn = (db.rallyPlayers ?? []).find((p) => p.id === inPlayerId && p.rally_session_id === rs.id)
    if (!rpIn) throw new Error('Replacement player must belong to this Rally session')
    const inStatus: RallyAttendanceStatus = rpIn.attendance_status ?? (rpIn.is_active ? 'checked_in' : 'offline')
    if (inStatus !== 'checked_in') {
      throw new Error('Replacement player must be Checked in')
    }
    if (m.team_a_player_ids.includes(inPlayerId) || m.team_b_player_ids.includes(inPlayerId)) {
      throw new Error('Replacement player is already in this game')
    }
    const busyElsewhere = (db.rallyMatches ?? []).some(
      (om) =>
        om.rally_session_id === rs.id
        && om.status === 'playing'
        && om.id !== m.id
        && (om.team_a_player_ids.includes(inPlayerId) || om.team_b_player_ids.includes(inPlayerId)),
    )
    if (busyElsewhere) {
      throw new Error('Replacement player is already in another active game')
    }

    if (side === 'a') {
      m.team_a_player_ids = m.team_a_player_ids.map((id) => (id === outPlayerId ? inPlayerId : id))
    } else {
      m.team_b_player_ids = m.team_b_player_ids.map((id) => (id === outPlayerId ? inPlayerId : id))
    }

    if (markOutOffline && rpOut && (rpOut.attendance_status ?? (rpOut.is_active ? 'checked_in' : 'offline')) === 'checked_in') {
      const nowIso = todayISO()
      rpOut.attendance_status = 'offline'
      rpOut.is_active = false
      rpOut.checked_in_at = null
      rpOut.checked_out_at = nowIso
      if (rpOut.registration_id) {
        const reg = (db.openPlayRegistrations ?? []).find((r) => r.id === rpOut.registration_id && r.status === 'confirmed')
        if (reg) {
          reg.checked_in_at = null
          reg.updated_at = nowIso
        }
      }
    }

    logRallyAudit(db, rs.id, 'player_swapped', rpIn.id, m.id, {
      court_name: m.court_name,
      side,
      out_player_id: outPlayerId,
      out_player_name: rpOut?.display_name ?? 'Player',
      in_player_id: inPlayerId,
      in_player_name: rpIn.display_name,
      marked_out_offline: markOutOffline,
    })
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
    const sessionPlayers = new Map((db.rallyPlayers ?? []).filter((p) => p.rally_session_id === rs.id).map((p) => [p.id, p]))
    const busyPlayerIds = new Set<string>()
    for (const m of db.rallyMatches) {
      if (m.rally_session_id === rs.id && m.status === 'playing') {
        for (const pid of m.team_a_player_ids) busyPlayerIds.add(pid)
        for (const pid of m.team_b_player_ids) busyPlayerIds.add(pid)
      }
    }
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
      if (!allIds.every((id) => sessionPlayers.has(id))) {
        throw new Error('All match players must belong to this Rally session')
      }
      if (allIds.some((id) => {
        const p = sessionPlayers.get(id)!
        const st = p.attendance_status ?? (p.is_active ? 'checked_in' : 'offline')
        return st !== 'checked_in'
      })) {
        throw new Error('Offline or removed players cannot be placed in a new game')
      }
      if (allIds.some((id) => busyPlayerIds.has(id))) {
        throw new Error('A player is already in an active game')
      }
      for (const pid of allIds) busyPlayerIds.add(pid)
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
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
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
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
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
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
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
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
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
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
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
    if (!rs || !op || !op.club_id || !canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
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
