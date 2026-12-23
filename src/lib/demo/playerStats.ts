import type {
  PlayerRecentMatch,
  PlayerSeasonRating,
  PlayerStatsSnapshot,
  PublicPlayerProfile,
  UpdatePlayerProfileInput,
} from '../../types'
import { isPlatformSuperadmin } from './access'
import { tidyName } from './account'
import { todayISO } from './common'
import type { DemoDB } from './model'
import { load, save } from './persistence'

export function currentSeasonKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date)
  const y = parts.find((p) => p.type === 'year')?.value ?? String(date.getFullYear())
  const m = Number(parts.find((p) => p.type === 'month')?.value ?? (date.getMonth() + 1))
  const q = Math.floor((m - 1) / 3) + 1
  return `${y}-Q${q}`
}

function isoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  const weekNo = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`
}

function grantBadge(db: DemoDB, userId: string, badge_code: string, label: string, description: string) {
  db.playerBadges ??= []
  if (db.playerBadges.some((b) => b.user_id === userId && b.badge_code === badge_code)) return
  db.playerBadges.push({ user_id: userId, badge_code, label, description, earned_at: todayISO() })
}

export function applyRatedMatchOutcomeInDemo(
  db: DemoDB,
  teamAUserIds: string[],
  teamBUserIds: string[],
  winnerSide: 'a' | 'b',
  isKotc = false,
  playedAt = new Date(),
) {
  db.playerSeasonRatings ??= []
  const season = currentSeasonKey(playedAt)
  const week = isoWeekKey(playedAt)
  const prevWeek = isoWeekKey(new Date(playedAt.getTime() - 7 * 86400000))

  const getOrCreate = (userId: string): PlayerSeasonRating => {
    let row = db.playerSeasonRatings!.find((r) => r.user_id === userId && r.season_key === season)
    if (!row) {
      row = {
        user_id: userId,
        season_key: season,
        rating: 1200,
        games_played: 0,
        wins: 0,
        losses: 0,
        is_rated: false,
        current_win_streak: 0,
        best_win_streak: 0,
        weekly_play_streak: 0,
        best_weekly_streak: 0,
        last_played_week: null,
        updated_at: todayISO(),
      }
      db.playerSeasonRatings!.push(row)
    }
    return row
  }

  const rowsA = teamAUserIds.map(getOrCreate)
  const rowsB = teamBUserIds.map(getOrCreate)
  const avgA = rowsA.length ? rowsA.reduce((sum, r) => sum + r.rating, 0) / rowsA.length : 1200
  const avgB = rowsB.length ? rowsB.reduce((sum, r) => sum + r.rating, 0) / rowsB.length : 1200
  const expA = 1 / (1 + Math.pow(10, (avgB - avgA) / 400))

  const updateRow = (r: PlayerSeasonRating, won: boolean, exp: number) => {
    const k = r.games_played < 10 ? 32 : 20
    r.rating = Math.round((r.rating + k * ((won ? 1 : 0) - exp)) * 100) / 100
    r.games_played += 1
    r.wins += won ? 1 : 0
    r.losses += won ? 0 : 1
    r.is_rated = r.games_played >= 10
    r.current_win_streak = won ? r.current_win_streak + 1 : 0
    r.best_win_streak = Math.max(r.best_win_streak, r.current_win_streak)
    r.weekly_play_streak = r.last_played_week === week
      ? r.weekly_play_streak
      : r.last_played_week === prevWeek
        ? r.weekly_play_streak + 1
        : 1
    r.best_weekly_streak = Math.max(r.best_weekly_streak, r.weekly_play_streak)
    r.last_played_week = week
    r.updated_at = todayISO()

    grantBadge(db, r.user_id, 'first_game', 'First Rally', 'Completed your first rated game')
    if (r.games_played >= 10) grantBadge(db, r.user_id, 'rated_10', 'Officially Rated', 'Played 10 games in a season')
    if (r.current_win_streak >= 5) grantBadge(db, r.user_id, 'hot_streak_5', 'Hot Streak', 'Won 5 games in a row')
    if (r.weekly_play_streak >= 4) grantBadge(db, r.user_id, 'weekly_streak_4', 'Regular', 'Played 4 consecutive weeks')
    if (isKotc && won) grantBadge(db, r.user_id, 'kotc_winner', 'Court Royalty', 'Won a King of the Court match')
    const clubs = new Set(db.members.filter((m) => m.user_id === r.user_id).map((m) => m.club_id))
    if (clubs.size >= 2) grantBadge(db, r.user_id, 'multi_club', 'Court Explorer', 'Active at 2 or more clubs')
  }

  for (const r of rowsA) updateRow(r, winnerSide === 'a', expA)
  for (const r of rowsB) updateRow(r, winnerSide === 'b', 1 - expA)
}

function buildStats(db: DemoDB, userId: string, includeRating: boolean, includeHistory: boolean): PlayerStatsSnapshot {
  const season = currentSeasonKey()
  let current: PlayerSeasonRating | null = null
  let past: PlayerSeasonRating[] = []

  if (includeRating) {
    const all = (db.playerSeasonRatings ?? []).filter((r) => r.user_id === userId)
    current = all.find((r) => r.season_key === season) ?? {
      user_id: userId,
      season_key: season,
      rating: 1200,
      games_played: 0,
      wins: 0,
      losses: 0,
      is_rated: false,
      current_win_streak: 0,
      best_win_streak: 0,
      weekly_play_streak: 0,
      best_weekly_streak: 0,
      updated_at: todayISO(),
    }
    past = all.filter((r) => r.season_key !== season).sort((a, b) => b.season_key.localeCompare(a.season_key))
  }

  const badges = (db.playerBadges ?? [])
    .filter((b) => b.user_id === userId)
    .map(({ badge_code, label, description, earned_at }) => ({ badge_code, label, description, earned_at }))
    .sort((a, b) => b.earned_at.localeCompare(a.earned_at))

  let recent_matches: PlayerRecentMatch[] = []
  if (includeHistory) {
    const myPlayers = (db.rallyPlayers ?? []).filter((p) => p.user_id === userId)
    recent_matches = (db.rallyMatches ?? [])
      .filter((m) => m.status === 'completed' && myPlayers.some((p) => p.rally_session_id === m.rally_session_id && (m.team_a_player_ids.includes(p.id) || m.team_b_player_ids.includes(p.id))))
      .sort((a, b) => +new Date(b.completed_at ?? b.started_at) - +new Date(a.completed_at ?? a.started_at))
      .slice(0, 15)
      .map((m) => {
        const rp = myPlayers.find((p) => p.rally_session_id === m.rally_session_id && (m.team_a_player_ids.includes(p.id) || m.team_b_player_ids.includes(p.id)))!
        const rs = (db.rallySessions ?? []).find((s) => s.id === m.rally_session_id)
        const op = rs ? db.openPlays.find((x) => x.id === rs.open_play_id) : undefined
        const club = op ? db.clubs.find((c) => c.id === op.club_id) : undefined
        const onA = m.team_a_player_ids.includes(rp.id)
        return {
          match_id: m.id,
          club_name: club?.name ?? 'Club',
          event_title: op?.title ?? 'Open Play',
          score_a: m.score_a ?? null,
          score_b: m.score_b ?? null,
          won: (onA && m.winner_side === 'a') || (!onA && m.winner_side === 'b'),
          played_at: m.completed_at ?? m.started_at,
        }
      })
  }

  return { current_season: current, past_seasons: past, badges, recent_matches }
}

function publicName(fullName?: string | null, nickname?: string | null, visibility?: string | null): string {
  if ((visibility ?? 'display_name') === 'hidden') return 'Anonymous player'
  const nick = tidyName(nickname)
  if (nick) return nick
  const full = tidyName(fullName)
  if (!full) return 'Player'
  const parts = full.split(' ')
  return parts.length <= 1 ? full : `${parts[0]} ${parts[parts.length - 1][0]}.`
}

export const playerStatsOperations = {
  updateMyPlayerProfile(userId: string, input: UpdatePlayerProfileInput) {
    const db = load()
    const profile = db.profiles.find((p) => p.id === userId)
    if (!profile) throw new Error('Account not found')
    const label = tidyName(input.skill_rating_label) || null
    if (label && label.length > 20) throw new Error('Skill rating label is limited to 20 characters')
    const bio = input.bio?.trim() || null
    if (bio && bio.length > 200) throw new Error('Bio is limited to 200 characters')
    profile.self_skill_level = input.self_skill_level ?? null
    profile.skill_rating_label = label
    profile.bio = bio
    profile.show_rating_publicly = Boolean(input.show_rating_publicly)
    profile.show_match_history_publicly = Boolean(input.show_match_history_publicly)
    save(db)
  },

  getMyPlayerStats(): PlayerStatsSnapshot {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    return buildStats(db, userId, true, true)
  },

  getPublicPlayerProfile(userId: string): PublicPlayerProfile | null {
    const db = load()
    const profile = db.profiles.find((p) => p.id === userId)
    if (!profile) return null
    if (isPlatformSuperadmin(db, userId)) return null
    const isAnon = (profile.open_play_roster_visibility ?? 'display_name') === 'hidden'
    const showRating = profile.show_rating_publicly !== false
    const showHistory = profile.show_match_history_publicly !== false
    return {
      user_id: profile.id,
      display_name: publicName(profile.full_name, profile.nickname, profile.open_play_roster_visibility),
      photo_path: isAnon ? null : (profile.photo_path ?? null),
      photo_url: isAnon ? null : (profile.photo_path ?? null),
      is_anonymous: isAnon,
      self_skill_level: profile.self_skill_level ?? null,
      skill_rating_label: profile.skill_rating_label ?? null,
      bio: isAnon ? null : (profile.bio ?? null),
      show_rating_publicly: showRating,
      show_match_history_publicly: showHistory,
      stats: buildStats(db, profile.id, showRating, showHistory),
    }
  },
}
