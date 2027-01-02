import type { CreateRallyMatchDraft, RallyCourtOption, RallyMatch, RallyMode, RallyPlayer } from '../types'

interface GenerateInput {
  mode: RallyMode
  teamSize: 1 | 2
  courts: RallyCourtOption[]
  players: RallyPlayer[]
  matches: RallyMatch[]
  skillBalanced?: boolean
  kotcStreakCap?: number
}

const rating = (player: RallyPlayer) => player.skill_rating ?? 1200

function isPlayerCheckedIn(player: RallyPlayer): boolean {
  return player.attendance_status ? player.attendance_status === 'checked_in' : player.is_active
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`
}

function buildHistoryCounts(matches: RallyMatch[]): {
  partners: Map<string, number>
  opponents: Map<string, number>
} {
  const partners = new Map<string, number>()
  const opponents = new Map<string, number>()
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)

  for (const m of matches) {
    if (m.status === 'voided') continue
    if (m.team_a_player_ids.length === 2) {
      bump(partners, pairKey(m.team_a_player_ids[0], m.team_a_player_ids[1]))
    }
    if (m.team_b_player_ids.length === 2) {
      bump(partners, pairKey(m.team_b_player_ids[0], m.team_b_player_ids[1]))
    }
    for (const a of m.team_a_player_ids) {
      for (const b of m.team_b_player_ids) {
        bump(opponents, pairKey(a, b))
      }
    }
  }
  return { partners, opponents }
}

function pickBestDoublesSplit(
  four: RallyPlayer[],
  partners: Map<string, number>,
  opponents: Map<string, number>,
  skillBalanced: boolean,
): { teamA: string[]; teamB: string[] } {
  const splits: [number[], number[]][] = [
    [[0, 1], [2, 3]],
    [[0, 2], [1, 3]],
    [[0, 3], [1, 2]],
  ]
  let best = splits[0]
  let bestCost = Number.POSITIVE_INFINITY

  for (const [ia, ib] of splits) {
    const a0 = four[ia[0]]
    const a1 = four[ia[1]]
    const b0 = four[ib[0]]
    const b1 = four[ib[1]]
    let cost = 0
    cost += (partners.get(pairKey(a0.id, a1.id)) ?? 0) * 5
    cost += (partners.get(pairKey(b0.id, b1.id)) ?? 0) * 5
    for (const p of [a0, a1]) {
      for (const q of [b0, b1]) {
        cost += (opponents.get(pairKey(p.id, q.id)) ?? 0) * 2
      }
    }
    if (skillBalanced) {
      const avgA = (rating(a0) + rating(a1)) / 2
      const avgB = (rating(b0) + rating(b1)) / 2
      cost += Math.abs(avgA - avgB) / 50
    }
    if (cost < bestCost) {
      bestCost = cost
      best = [ia, ib]
    }
  }

  return {
    teamA: best[0].map((i) => four[i].id),
    teamB: best[1].map((i) => four[i].id),
  }
}

/**
 * Generates fair, varied next matches for all open courts.
 * - Fair rotation: prioritizes lowest games_played & oldest last_played_round,
 *   then minimizes repeat partners (w=5), repeat opponents (w=2), and optional skill imbalance.
 * - King of the Court: keeps the winning team from a court's last completed game if
 *   still active, not busy on another court, and under `kotcStreakCap`.
 */
export function generateNextRallyMatches({
  mode,
  teamSize,
  courts,
  players,
  matches,
  skillBalanced = false,
  kotcStreakCap = 3,
}: GenerateInput): CreateRallyMatchDraft[] {
  const needed = teamSize * 2
  const busyCourts = new Set<string>()
  const busyPlayers = new Set<string>()

  let maxRound = 0
  for (const m of matches) {
    if (m.round_number > maxRound) maxRound = m.round_number
    if (m.status === 'playing') {
      if (m.court_id) busyCourts.add(m.court_id)
      else busyCourts.add(`name:${m.court_name}`)
      for (const pid of m.team_a_player_ids) busyPlayers.add(pid)
      for (const pid of m.team_b_player_ids) busyPlayers.add(pid)
    }
  }
  const nextRound = maxRound + 1

  const openCourts = courts.filter((c) => !busyCourts.has(c.id) && !busyCourts.has(`name:${c.name}`))
  if (openCourts.length === 0) return []

  const playerMap = new Map(players.map((p) => [p.id, p]))
  const activePool = () =>
    players
      .filter((p) => isPlayerCheckedIn(p) && !busyPlayers.has(p.id))
      .sort((a, b) =>
        a.games_played - b.games_played
        || a.last_played_round - b.last_played_round
        || a.wins - b.wins
        || a.display_name.localeCompare(b.display_name),
      )

  const { partners, opponents } = buildHistoryCounts(matches)
  const drafts: CreateRallyMatchDraft[] = []

  for (const court of openCourts) {
    // King of the Court: keep court winners if eligible
    if (mode === 'king_of_the_court') {
      const lastOnCourt = matches
        .filter((m) => m.status === 'completed' && (m.court_id ? m.court_id === court.id : m.court_name === court.name))
        .sort((a, b) => +new Date(b.completed_at ?? b.started_at) - +new Date(a.completed_at ?? a.started_at))[0]

      if (lastOnCourt && lastOnCourt.winner_side) {
        const winnerIds = lastOnCourt.winner_side === 'a' ? lastOnCourt.team_a_player_ids : lastOnCourt.team_b_player_ids
        const winners = winnerIds.map((id) => playerMap.get(id)).filter((p): p is RallyPlayer => Boolean(p))
        const winnersCanStay = winners.length === teamSize
          && winners.every((p) => isPlayerCheckedIn(p) && !busyPlayers.has(p.id) && p.win_streak < kotcStreakCap)

        if (winnersCanStay) {
          winners.forEach((p) => busyPlayers.add(p.id))
          const challengers = activePool().slice(0, teamSize)
          if (challengers.length === teamSize) {
            challengers.forEach((p) => busyPlayers.add(p.id))
            drafts.push({
              round_number: nextRound,
              court_id: court.id,
              court_name: court.name,
              team_a_player_ids: winners.map((p) => p.id),
              team_b_player_ids: challengers.map((p) => p.id),
            })
            continue
          }
          // Not enough challengers — release winners back into pool
          winners.forEach((p) => busyPlayers.delete(p.id))
        }
      }
    }

    const pool = activePool()
    if (pool.length < needed) break
    const group = pool.slice(0, needed)
    group.forEach((p) => busyPlayers.add(p.id))

    if (teamSize === 1) {
      drafts.push({
        round_number: nextRound,
        court_id: court.id,
        court_name: court.name,
        team_a_player_ids: [group[0].id],
        team_b_player_ids: [group[1].id],
      })
    } else {
      const split = pickBestDoublesSplit(group, partners, opponents, skillBalanced)
      drafts.push({
        round_number: nextRound,
        court_id: court.id,
        court_name: court.name,
        team_a_player_ids: split.teamA,
        team_b_player_ids: split.teamB,
      })
    }
  }

  return drafts
}
