import type {
  AddEventDivisionInput,
  CheckoutPaymentMethod,
  Club,
  CreateEventCategoryInput,
  CreateTournamentEventDivisionInput,
  CreateTournamentEventInput,
  ResetTournamentBracketInput,
  TournamentCategorySummary,
  UpdateEventCategoryInput,
  UpdateEventDivisionInput,
  CreateTournamentInput,
  LeaderboardEntry,
  LeaderboardPlayerSummary,
  LivePointAction,
  LiveScoringMode,
  LiveTargetPoints,
  Member,
  MyTournamentRegistration,
  PublicClubLiveScoreboard,
  PublicLiveScoreboardMatch,
  PublicTournamentEventSummary,
  PublicTournamentFilter,
  PublicTournamentSummary,
  RegisterForTournamentInput,
  ScoreTournamentMatchInput,
  StartLiveMatchInput,
  SubstituteTournamentPlayerInput,
  TournamentDetail,
  TournamentEntry,
  TournamentEventDetail,
  TournamentEventSummary,
  TournamentFeeMode,
  TournamentFormat,
  TournamentMatch,
  TournamentMatchFormat,
  TournamentMatchStage,
  TournamentPoolStandings,
  TournamentRegistration,
  TournamentRegistrationDecision,
  TournamentRegistrationDecisionResult,
  TournamentRegistrationResult,
  TournamentRegistrationStatus,
  TournamentScorerStaff,
  TournamentSetScore,
  TournamentSummary,
  TournamentTeam,
  TournamentTeamMode,
  TournamentTeamStanding,
  UpdateTournamentEventInput,
  UpdateTournamentRegistrationSettingsInput,
  UpdateTournamentShareSettingsInput,
  UpsertTournamentTeamInput,
} from '../../types'
import { computePointRatio, DEFAULT_WAITLIST_OFFER_MINUTES, EVENT_HOLD_MINUTES, fmtDateTime, pointRatioSortKey } from '../../types'
import { getPlatformScopeClubId } from '../clubContext'
import { activeClub, clubRoleFor } from './access'
import { todayISO, uid } from './common'
import {
  activePublicClubBySlug,
  canScoreTournament,
  leaderboardOperations,
  tidyText,
  toPlayerSummary,
} from './leaderboard'
import type {
  DemoClubMatch,
  DemoDB,
  DemoLiveMatchSnapshot,
  DemoTournament,
  DemoTournamentCategory,
  DemoTournamentEntry,
  DemoTournamentEvent,
  DemoTournamentMatch,
  DemoTournamentPlayer,
  DemoTournamentRegistration,
  DemoTournamentTeam,
} from './model'
import { load, save } from './persistence'
import { audit, findClub, isClubHidden, requirePlatform } from './platform'
import { refreshEventStatusInDb, voidTournamentMatchInDb } from './tournamentVoid'

const STATUS_ORDER: Record<DemoTournament['status'], number> = {
  live: 0,
  setup: 1,
  completed: 2,
  cancelled: 3,
}

function liveMatchFields(m: DemoTournamentMatch) {
  return {
    live_scoring_mode: (m.live_scoring_mode ?? 'rally') as LiveScoringMode,
    live_target_points: (m.live_target_points ?? 11) as LiveTargetPoints,
    live_win_by_two: m.live_win_by_two ?? true,
    live_score_a: Number(m.live_score_a ?? 0),
    live_score_b: Number(m.live_score_b ?? 0),
    live_set_number: Number(m.live_set_number ?? 1),
    live_sets_a: Number(m.live_sets_a ?? 0),
    live_sets_b: Number(m.live_sets_b ?? 0),
    live_completed_sets: (m.live_completed_sets ?? []).map((s) => ({ a: Number(s.a), b: Number(s.b) })),
    live_serving_side: (m.live_serving_side ?? 'a') as 'a' | 'b',
    live_server_number: (m.live_server_number ?? 2) as 1 | 2,
    live_history_count: (m.live_history ?? []).length,
    live_started_at: m.live_started_at ?? null,
    live_updated_at: m.live_updated_at ?? null,
    is_featured_on_tv: Boolean(m.is_featured_on_tv),
  }
}

const VALID_FORMATS: TournamentFormat[] = [
  'single_elimination',
  'double_elimination',
  'round_robin',
  'pools_knockout',
  'swiss',
  'random_queue',
  'king_of_the_court',
]

function clampLimit(limit: number | undefined, fallback: number, max: number) {
  const n = Number.isFinite(limit) ? Math.trunc(limit!) : fallback
  return Math.min(Math.max(n, 1), max)
}

function resolveSuperadminScopedClub(db: DemoDB): Club {
  const clubId = getPlatformScopeClubId()
  if (!clubId) throw new Error('Select a club first')
  const club = findClub(db, clubId)
  if (!club.is_active) throw new Error('Club not found')
  return club
}

function auditIfSuperadmin(
  db: DemoDB,
  action: string,
  clubId: string,
  details: Record<string, unknown> = {},
) {
  if (isPlatformSuperadmin(db, db.sessionUserId)) {
    audit(db, db.sessionUserId!, action, clubId, details)
  }
}

function resolveTournamentViewer(db: DemoDB): {
  club: Club
  isAdminView: boolean
  isSuperadmin: boolean
  userId: string
} {
  if (!db.sessionUserId) throw new Error('Sign in to view club tournaments')
  if (isPlatformSuperadmin(db, db.sessionUserId)) {
    const club = resolveSuperadminScopedClub(db)
    return { club, isAdminView: true, isSuperadmin: true, userId: db.sessionUserId }
  }
  const club = activeClub(db)
  if (!club) throw new Error('Sign in to view club tournaments')
  const role = clubRoleFor(db, db.sessionUserId, club.id)
  if (!role) throw new Error('You do not belong to this club')
  return { club, isAdminView: role === 'admin', isSuperadmin: false, userId: db.sessionUserId }
}

function requireClubAdmin(db: DemoDB, auditAction?: string, details?: Record<string, unknown>) {
  if (isPlatformSuperadmin(db, db.sessionUserId)) {
    const club = resolveSuperadminScopedClub(db)
    if (auditAction) audit(db, db.sessionUserId!, auditAction, club.id, details ?? {})
    return club
  }
  const club = activeClub(db)
  if (!club || !db.sessionUserId || clubRoleFor(db, db.sessionUserId, club.id) !== 'admin') {
    throw new Error('Only club admins can manage tournaments')
  }
  return club
}

function requireClubStaffOrAdmin(db: DemoDB) {
  if (isPlatformSuperadmin(db, db.sessionUserId)) {
    const club = resolveSuperadminScopedClub(db)
    return { club, role: 'admin' as const }
  }
  const club = activeClub(db)
  const role = club && db.sessionUserId ? clubRoleFor(db, db.sessionUserId, club.id) : null
  if (!club || !db.sessionUserId || (role !== 'staff' && role !== 'admin')) {
    throw new Error('Club staff or admin access required')
  }
  return { club, role }
}

function isPlatformSuperadmin(db: DemoDB, userId: string | null) {
  if (!userId) return false
  return (db.platformRoles ?? []).some((r) => r.user_id === userId && r.role === 'superadmin')
}

function ensureClubPlayerMember(db: DemoDB, clubId: string, userId: string | null): string {
  if (!userId) throw new Error('Please sign in to register')
  if (isPlatformSuperadmin(db, userId)) {
    throw new Error('Platform accounts cannot register for club tournaments')
  }
  const club = db.clubs.find((c) => c.id === clubId && c.is_active)
  const acct = db.clubAccounts.find((a) => a.club_id === clubId && a.status === 'active')
  if (!club || !acct) throw new Error('This club is not accepting registrations')

  const existing = db.members.find((m) => m.club_id === clubId && m.user_id === userId)
  if (existing) {
    if (existing.status === 'suspended') throw new Error('Your club membership is currently on hold')
    return existing.id
  }

  const profile = db.profiles.find((p) => p.id === userId)
  if (!profile) throw new Error('Your profile is not ready yet')

  const codeSuffix = Math.random().toString(16).slice(2, 10).toUpperCase().padEnd(8, '0')
  const created: Member = {
    id: uid('mem'),
    club_id: clubId,
    user_id: userId,
    member_code: `BR-${codeSuffix}`,
    full_name: profile.full_name,
    email: profile.email,
    phone: profile.phone,
    membership_type: null,
    status: 'active',
    join_date: todayISO().slice(0, 10),
    expiry_date: null,
    qr_token: `q_${uid('').slice(0, 20)}`,
    created_at: todayISO(),
  }
  db.members.push(created)
  return created.id
}

function registrationIsTeamSlot(t: DemoTournament): boolean {
  return (
    t.team_size === 2
    && (t.team_mode ?? 'random_pairs') === 'fixed'
    && ['single_elimination', 'double_elimination', 'round_robin', 'pools_knockout', 'swiss'].includes(t.format)
  )
}

function confirmedSlotCount(db: DemoDB, t: DemoTournament): number {
  if (registrationIsTeamSlot(t)) {
    return (db.clubTournamentTeams ?? []).filter((tt) => tt.club_id === t.club_id && tt.tournament_id === t.id).length
  }
  return (db.clubTournamentEntries ?? []).filter((e) => e.club_id === t.club_id && e.tournament_id === t.id).length
}

function occupiedSlotCount(db: DemoDB, t: DemoTournament, nowMs = Date.now()): number {
  const confirmed = confirmedSlotCount(db, t)
  const pending = (db.clubTournamentRegistrations ?? []).filter((r) => {
    if (r.club_id !== t.club_id || r.tournament_id !== t.id) return false
    if (r.status === 'awaiting_confirmation') return true
    if (r.status === 'pending_payment') return !r.hold_expires_at || new Date(r.hold_expires_at).getTime() > nowMs
    if (r.status === 'offered') return !r.offer_expires_at || new Date(r.offer_expires_at).getTime() > nowMs
    return false
  }).length
  return confirmed + pending
}

function notifyTournamentMember(db: DemoDB, clubId: string, venueId: string | null, memberId: string | null | undefined, title: string, body: string) {
  if (!memberId) return
  const member = db.members.find((m) => m.club_id === clubId && m.id === memberId)
  if (!member?.user_id) return
  db.notifications.unshift({
    id: uid('n'),
    club_id: clubId,
    venue_id: venueId ?? null,
    user_id: member.user_id,
    title,
    body,
    read: false,
    created_at: todayISO(),
  })
}

function renumberTournamentWaitlist(db: DemoDB, tournamentId: string) {
  const list = (db.clubTournamentRegistrations ?? [])
    .filter((r) => r.tournament_id === tournamentId && r.status === 'waitlisted')
    .sort((a, b) => (a.waitlist_position ?? 999999) - (b.waitlist_position ?? 999999)
      || a.created_at.localeCompare(b.created_at)
      || a.id.localeCompare(b.id))
  list.forEach((r, idx) => { r.waitlist_position = idx + 1 })
}

function sweepTournamentRegistrations(db: DemoDB, t: DemoTournament, nowMs = Date.now()): boolean {
  const regs = db.clubTournamentRegistrations ?? []
  let changed = false

  for (const r of regs) {
    if (r.tournament_id !== t.id) continue
    const holdExpired = r.status === 'pending_payment' && r.hold_expires_at && new Date(r.hold_expires_at).getTime() <= nowMs
    const offerExpired = r.status === 'offered' && r.offer_expires_at && new Date(r.offer_expires_at).getTime() <= nowMs
    if (holdExpired || offerExpired) {
      r.status = 'expired'
      r.hold_expires_at = null
      r.offer_expires_at = null
      r.waitlist_position = null
      r.updated_at = new Date(nowMs).toISOString()
      notifyTournamentMember(db, t.club_id, t.venue_id, r.member_id, 'Tournament hold expired', `Your time to claim or pay for ${t.title} ran out, so the place was released.`)
      notifyTournamentMember(db, t.club_id, t.venue_id, r.partner_member_id, 'Tournament hold expired', `Your team's time to claim or pay for ${t.title} ran out, so the place was released.`)
      changed = true
    }
  }

  const deadlineOk = !t.registration_closes_at || nowMs <= new Date(t.registration_closes_at).getTime()
  const openForOffer = t.status === 'setup' && (t.is_published ?? true) && Boolean(t.registration_open) && deadlineOk
  if (openForOffer) {
    while (t.max_entries == null || occupiedSlotCount(db, t, nowMs) < t.max_entries) {
      const next = regs
        .filter((r) => r.tournament_id === t.id && r.status === 'waitlisted')
        .sort((a, b) => (a.waitlist_position ?? 999999) - (b.waitlist_position ?? 999999)
          || a.created_at.localeCompare(b.created_at)
          || a.id.localeCompare(b.id))[0]
      if (!next) break
      const base = computeRegistrationFee(t, Boolean(next.partner_member_id))
      const plat = Math.max(0, Number(t.platform_fee_php ?? 0))
      const total = base + plat
      if (total === 0) {
        next.status = 'confirmed'
        next.fee_amount = 0
        next.platform_fee_php = 0
        next.confirmed_at = new Date(nowMs).toISOString()
        next.waitlist_position = null
        next.hold_expires_at = null
        next.offer_expires_at = null
        next.updated_at = new Date(nowMs).toISOString()
        materializeConfirmedRegistration(db, next)
        notifyTournamentMember(db, t.club_id, t.venue_id, next.member_id, 'You are in for the tournament!', `A place opened in ${t.title} and your entry is now confirmed.`)
        notifyTournamentMember(db, t.club_id, t.venue_id, next.partner_member_id, 'You are in for the tournament!', `A place opened in ${t.title} and your team entry is now confirmed.`)
        changed = true
      } else {
        const offerMins = t.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES
        const defaultCap = nowMs + offerMins * 60000
        const closeMs = t.registration_closes_at ? new Date(t.registration_closes_at).getTime() : defaultCap
        const startMs = t.scheduled_at ? new Date(t.scheduled_at).getTime() : defaultCap
        const expMs = Math.min(defaultCap, closeMs, startMs)
        if (expMs <= nowMs) break
        next.status = 'offered'
        next.fee_amount = total
        next.platform_fee_php = plat
        next.offer_expires_at = new Date(expMs).toISOString()
        next.hold_expires_at = null
        next.waitlist_position = null
        next.updated_at = new Date(nowMs).toISOString()
        notifyTournamentMember(db, t.club_id, t.venue_id, next.member_id, 'Place offered for tournament', `A place opened in ${t.title}. Open the link to claim and pay before ${fmtDateTime(next.offer_expires_at)} PH.`)
        notifyTournamentMember(db, t.club_id, t.venue_id, next.partner_member_id, 'Place offered for tournament', `A place opened in ${t.title}. Open the link to claim and pay before ${fmtDateTime(next.offer_expires_at)} PH.`)
        changed = true
      }
    }
  }

  renumberTournamentWaitlist(db, t.id)
  return changed
}

function manilaTodayDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function requireTournamentEligibility(db: DemoDB, t: DemoTournament, userId: string): string {
  const eligibility = t.eligibility ?? 'everyone'
  if (eligibility === 'members_only') {
    const member = db.members.find((m) => m.club_id === t.club_id && m.user_id === userId)
    if (!member) throw new Error('This event is for active club members only')
    if (member.status === 'suspended') throw new Error('Your club membership is currently on hold')
    if (member.status !== 'active' || !member.membership_type || !member.expiry_date || member.expiry_date.slice(0, 10) < manilaTodayDate()) {
      throw new Error('This event is for active club members only')
    }
    return member.id
  }
  return ensureClubPlayerMember(db, t.club_id, userId)
}

function computeRegistrationFee(t: DemoTournament, hasPartner: boolean): number {
  const mode = t.fee_mode ?? 'free'
  const fee = t.entry_fee_php ?? 0
  if (mode === 'free' || fee <= 0) return 0
  if (mode === 'per_team') return fee
  return hasPartner ? Number((fee * 2).toFixed(2)) : fee
}

function nextWaitlistPosition(db: DemoDB, tournamentId: string): number {
  return (db.clubTournamentRegistrations ?? [])
    .filter((r) => r.tournament_id === tournamentId && r.status === 'waitlisted')
    .reduce((max, r) => Math.max(max, r.waitlist_position ?? 0), 0) + 1
}

function generateInviteCode(db: DemoDB): string {
  const used = new Set((db.clubTournamentRegistrations ?? []).map((r) => r.invite_code).filter(Boolean))
  for (let i = 0; i < 10; i += 1) {
    const code = `TM-${Math.random().toString(16).slice(2, 12).toUpperCase().padEnd(10, '0')}`
    if (!used.has(code)) return code
  }
  return `TM-${uid('').slice(0, 6).toUpperCase()}`
}

function materializeConfirmedRegistration(db: DemoDB, reg: DemoTournamentRegistration) {
  const t = (db.clubTournaments ?? []).find((row) => row.id === reg.tournament_id && row.club_id === reg.club_id)
  if (!t) throw new Error('Tournament not found')
  ensureTournamentEntriesMigrated(db)

  const upsertEntry = (memberId: string): DemoTournamentEntry => {
    const found = db.clubTournamentEntries!.find(
      (e) => e.club_id === t.club_id && e.tournament_id === t.id && e.member_id === memberId,
    )
    if (found) return found
    const nextSeed = db.clubTournamentEntries!
      .filter((e) => e.club_id === t.club_id && e.tournament_id === t.id)
      .reduce((max, e) => Math.max(max, e.seed_order), 0) + 1
    if (db.clubTournamentEntries!.filter((e) => e.tournament_id === t.id).length >= 64) {
      throw new Error('A tournament can have at most 64 players')
    }
    const created: DemoTournamentEntry = {
      id: uid('tentry'),
      club_id: t.club_id,
      tournament_id: t.id,
      member_id: memberId,
      guest_name: null,
      seed_order: nextSeed,
      is_active: true,
      created_at: todayISO(),
    }
    db.clubTournamentEntries!.push(created)
    return created
  }

  const e1 = upsertEntry(reg.member_id)
  const e2 = reg.partner_member_id ? upsertEntry(reg.partner_member_id) : null
  syncLegacyPlayersFromEntries(db, t.club_id, t.id)

  if (registrationIsTeamSlot(t) && e2) {
    const hasTeam = (db.clubTournamentTeams ?? []).some(
      (tt) =>
        tt.club_id === t.club_id
        && tt.tournament_id === t.id
        && (tt.entry_1_id === e1.id || tt.entry_2_id === e1.id || tt.entry_1_id === e2.id || tt.entry_2_id === e2.id),
    )
    if (!hasTeam) {
      const nextSeed = (db.clubTournamentTeams ?? [])
        .filter((tt) => tt.club_id === t.club_id && tt.tournament_id === t.id)
        .reduce((max, tt) => Math.max(max, tt.seed), 0) + 1
      const name = tidyText(reg.team_name) || `${entryDisplayName(db, t.club_id, e1)} / ${entryDisplayName(db, t.club_id, e2)}`.slice(0, 160)
      db.clubTournamentTeams!.push({
        id: uid('tteam'),
        club_id: t.club_id,
        tournament_id: t.id,
        seed: nextSeed,
        name,
        player_1_id: reg.member_id,
        player_2_id: reg.partner_member_id,
        entry_1_id: e1.id,
        entry_2_id: e2.id,
        pool_label: null,
        is_withdrawn: false,
        created_at: todayISO(),
      })
    }
  }
}

function dematerializeRegistration(db: DemoDB, reg: DemoTournamentRegistration) {
  const t = (db.clubTournaments ?? []).find((row) => row.id === reg.tournament_id && row.club_id === reg.club_id)
  if (!t || t.status !== 'setup') return
  const hasMatches = (db.clubTournamentMatches ?? []).some(
    (m) => m.club_id === t.club_id && m.tournament_id === t.id,
  )
  if (hasMatches) {
    throw new Error('Withdrawals cannot remove confirmed entries after the draw has been generated')
  }
  const e1 = (db.clubTournamentEntries ?? []).find(
    (e) => e.club_id === t.club_id && e.tournament_id === t.id && e.member_id === reg.member_id,
  )
  const e2 = reg.partner_member_id
    ? (db.clubTournamentEntries ?? []).find(
        (e) => e.club_id === t.club_id && e.tournament_id === t.id && e.member_id === reg.partner_member_id,
      )
    : undefined
  const rmEntryIds = new Set([e1?.id, e2?.id].filter((id): id is string => Boolean(id)))

  db.clubTournamentTeams = (db.clubTournamentTeams ?? []).filter(
    (tt) =>
      !(tt.club_id === t.club_id && tt.tournament_id === t.id && ((tt.entry_1_id && rmEntryIds.has(tt.entry_1_id)) || (tt.entry_2_id && rmEntryIds.has(tt.entry_2_id)))),
  )
  db.clubTournamentEntries = (db.clubTournamentEntries ?? []).filter(
    (e) => !(e.club_id === t.club_id && e.tournament_id === t.id && rmEntryIds.has(e.id)),
  )
  syncLegacyPlayersFromEntries(db, t.club_id, t.id)
}

function toRegistrationSummary(db: DemoDB, reg: DemoTournamentRegistration): TournamentRegistration {
  const m1 = db.members.find((m) => m.club_id === reg.club_id && m.id === reg.member_id)
  const m2 = reg.partner_member_id
    ? db.members.find((m) => m.club_id === reg.club_id && m.id === reg.partner_member_id)
    : undefined
  return {
    id: reg.id,
    club_id: reg.club_id,
    tournament_id: reg.tournament_id,
    member_id: reg.member_id,
    member_name: m1?.full_name ?? 'Player',
    member_code: m1?.member_code ?? '',
    partner_member_id: reg.partner_member_id,
    partner_name: m2?.full_name ?? null,
    partner_code: m2?.member_code ?? null,
    team_name: reg.team_name,
    is_free_agent: reg.is_free_agent,
    invite_code: reg.invite_code,
    status: reg.status,
    fee_amount: Number(reg.fee_amount),
    platform_fee_php: Number(reg.platform_fee_php ?? 0),
    hold_expires_at: reg.hold_expires_at ?? null,
    offer_expires_at: reg.offer_expires_at ?? null,
    confirm_by: reg.confirm_by ?? null,
    payment_method_id: reg.payment_method_id,
    payment_reference: reg.payment_reference,
    payment_proof_path: reg.payment_proof_path ?? null,
    payment_submitted_at: reg.payment_submitted_at,
    confirmed_at: reg.confirmed_at,
    decision_reason: reg.decision_reason,
    transaction_id: reg.transaction_id,
    waitlist_position: reg.waitlist_position,
    created_at: reg.created_at,
    updated_at: reg.updated_at,
  }
}

const REG_STATUS_PRIORITY: Record<TournamentRegistrationStatus, number> = {
  awaiting_confirmation: 0,
  pending_payment: 1,
  offered: 2,
  pending_partner: 3,
  waitlisted: 4,
  confirmed: 5,
  rejected: 6,
  expired: 7,
  cancelled: 8,
}

function sortRegistrations(list: DemoTournamentRegistration[]): DemoTournamentRegistration[] {
  return list.slice().sort((a, b) =>
    REG_STATUS_PRIORITY[a.status] - REG_STATUS_PRIORITY[b.status]
    || (a.waitlist_position ?? 999999) - (b.waitlist_position ?? 999999)
    || a.created_at.localeCompare(b.created_at),
  )
}

function requireTournamentScorer(db: DemoDB, tournamentId: string) {
  if (isPlatformSuperadmin(db, db.sessionUserId)) {
    const club = resolveSuperadminScopedClub(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    audit(db, db.sessionUserId!, 'tournament.match_operate', club.id, { tournament_id: tournamentId })
    return { club, tournament }
  }
  const club = activeClub(db)
  if (
    !club
    || !db.sessionUserId
    || !tournamentId
    || !canScoreTournament(db, club.id, db.sessionUserId, tournamentId)
  ) {
    throw new Error('Only club admins and designated scorers can score this tournament')
  }
  const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
  if (!tournament) throw new Error('Tournament not found')
  return { club, tournament }
}

/** Backfill entries/teams/matches from legacy clubTournamentPlayers for older DemoDB snapshots. */
function ensureTournamentEntriesMigrated(db: DemoDB) {
  db.clubTournamentEvents = db.clubTournamentEvents ?? []
  db.clubTournamentEntries = db.clubTournamentEntries ?? []
  db.clubTournamentPlayers = db.clubTournamentPlayers ?? []
  db.clubTournamentTeams = db.clubTournamentTeams ?? []
  db.clubTournamentMatches = db.clubTournamentMatches ?? []
  db.clubTournamentRegistrations = db.clubTournamentRegistrations ?? []

  const existingByKey = new Map<string, DemoTournamentEntry>()
  for (const e of db.clubTournamentEntries) {
    if (e.member_id) existingByKey.set(`${e.tournament_id}:${e.member_id}`, e)
  }

  for (const tp of db.clubTournamentPlayers) {
    const key = `${tp.tournament_id}:${tp.member_id}`
    if (!existingByKey.has(key)) {
      const created: DemoTournamentEntry = {
        id: uid('tentry'),
        club_id: tp.club_id,
        tournament_id: tp.tournament_id,
        member_id: tp.member_id,
        guest_name: null,
        seed_order: tp.seed_order,
        is_active: true,
        created_at: tp.created_at,
      }
      db.clubTournamentEntries.push(created)
      existingByKey.set(key, created)
    }
  }

  for (const team of db.clubTournamentTeams) {
    if (!team.entry_1_id && team.player_1_id) {
      team.entry_1_id = existingByKey.get(`${team.tournament_id}:${team.player_1_id}`)?.id ?? null
    }
    if (!team.entry_2_id && team.player_2_id) {
      team.entry_2_id = existingByKey.get(`${team.tournament_id}:${team.player_2_id}`)?.id ?? null
    }
  }

  for (const m of db.clubTournamentMatches) {
    if ((!m.team_a_entry_ids || m.team_a_entry_ids.length === 0) && m.team_a_player_ids.length > 0) {
      m.team_a_entry_ids = m.team_a_player_ids
        .map((mid) => existingByKey.get(`${m.tournament_id}:${mid}`)?.id)
        .filter((id): id is string => Boolean(id))
    }
    if ((!m.team_b_entry_ids || m.team_b_entry_ids.length === 0) && m.team_b_player_ids.length > 0) {
      m.team_b_entry_ids = m.team_b_player_ids
        .map((mid) => existingByKey.get(`${m.tournament_id}:${mid}`)?.id)
        .filter((id): id is string => Boolean(id))
    }
  }
}

function syncLegacyPlayersFromEntries(db: DemoDB, clubId: string, tournamentId: string) {
  const memberEntries = (db.clubTournamentEntries ?? []).filter(
    (e) => e.club_id === clubId && e.tournament_id === tournamentId && e.member_id,
  )
  const others = (db.clubTournamentPlayers ?? []).filter(
    (p) => !(p.club_id === clubId && p.tournament_id === tournamentId),
  )
  const rebuilt: DemoTournamentPlayer[] = memberEntries.map((e) => ({
    club_id: clubId,
    tournament_id: tournamentId,
    member_id: e.member_id!,
    seed_order: e.seed_order,
    created_at: e.created_at,
  }))
  db.clubTournamentPlayers = [...others, ...rebuilt]
}

function entryDisplayName(db: DemoDB, clubId: string, entry: DemoTournamentEntry): string {
  if (entry.member_id) {
    const p = toPlayerSummary(db, clubId, entry.member_id)
    return p.nickname?.trim() ? p.nickname.trim() : p.full_name
  }
  return entry.guest_name?.trim() || 'Guest'
}

function toEntrySummary(db: DemoDB, clubId: string, entry: DemoTournamentEntry): TournamentEntry {
  if (entry.member_id) {
    const base = toPlayerSummary(db, clubId, entry.member_id)
    return {
      entry_id: entry.id,
      member_id: entry.member_id,
      guest_name: null,
      is_guest: false,
      is_active: entry.is_active,
      seed_order: entry.seed_order,
      full_name: base.full_name,
      nickname: base.nickname ?? null,
      photo_path: base.photo_path ?? null,
      photo_url: base.photo_url ?? null,
    }
  }
  return {
    entry_id: entry.id,
    member_id: null,
    guest_name: entry.guest_name,
    is_guest: true,
    is_active: entry.is_active,
    seed_order: entry.seed_order,
    full_name: entry.guest_name ?? 'Guest',
    nickname: null,
    photo_path: null,
    photo_url: null,
  }
}

function toCompatPlayerSummary(db: DemoDB, clubId: string, entry: DemoTournamentEntry): LeaderboardPlayerSummary {
  const full = toEntrySummary(db, clubId, entry)
  return {
    member_id: full.member_id ?? full.entry_id,
    entry_id: full.entry_id,
    guest_name: full.guest_name,
    is_guest: full.is_guest,
    is_active: full.is_active,
    full_name: full.full_name,
    nickname: full.nickname,
    photo_path: full.photo_path,
    photo_url: full.photo_url,
  }
}

function roundLabel(
  format: TournamentFormat,
  stage: TournamentMatchStage,
  poolLabel: string | null | undefined,
  round: number,
  totalRounds: number,
  matchOrder: number,
): string {
  if (format === 'random_queue' || stage === 'queue') return `Game ${matchOrder}`
  if (format === 'king_of_the_court' || stage === 'kotc') return `Court King #${matchOrder}`
  if (stage === 'third_place') return 'Bronze Match'
  if (stage === 'grand_finals') return 'Grand Finals'
  if (stage === 'grand_finals_reset') return 'Grand Finals (Reset)'
  if (stage === 'pool') return `Pool ${poolLabel ?? 'A'} · Rd ${round}`
  if (stage === 'round_robin') return `Round Robin · Rd ${round}`
  if (stage === 'swiss') return `Swiss · Rd ${round}`
  if (stage === 'winners') {
    if (round >= totalRounds) return 'Winners Finals'
    if (round === totalRounds - 1 && totalRounds >= 2) return 'Winners Semis'
    return `Winners R${round}`
  }
  if (stage === 'losers') {
    if (round >= totalRounds) return 'Losers Finals'
    return `Losers R${Math.max(round - 100, 1)}`
  }
  if (round >= totalRounds) return 'Finals'
  if (round === totalRounds - 1 && totalRounds >= 2) return 'Semifinals'
  if (round === totalRounds - 2 && totalRounds >= 3) return 'Quarterfinals'
  return `Round ${round}`
}

function shuffle<T>(items: readonly T[]): T[] {
  const copy = items.slice()
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

function buildSeedOrder(bracketSize: number): number[] {
  let order = [1, 2]
  while (order.length < bracketSize) {
    const nextSize = order.length * 2
    const next: number[] = []
    for (const seed of order) {
      next.push(seed, nextSize + 1 - seed)
    }
    order = next
  }
  return order
}

function entryListDisplayName(db: DemoDB, clubId: string, entries: DemoTournamentEntry[]): string {
  return entries.map((e) => entryDisplayName(db, clubId, e)).join(' / ').slice(0, 160)
}

function matchPointsForSide(m: DemoTournamentMatch, side: 'a' | 'b'): { pf: number; pa: number } {
  if (m.status === 'bye' || m.is_walkover) return { pf: 0, pa: 0 }
  if (Array.isArray(m.set_scores) && m.set_scores.length > 0) {
    let pf = 0
    let pa = 0
    for (const s of m.set_scores) {
      pf += side === 'a' ? s.a : s.b
      pa += side === 'a' ? s.b : s.a
    }
    return { pf, pa }
  }
  const a = m.score_a ?? 0
  const b = m.score_b ?? 0
  return side === 'a' ? { pf: a, pa: b } : { pf: b, pa: a }
}

function computeStandings(db: DemoDB, tournament: DemoTournament): LeaderboardEntry[] {
  const entries = (db.clubTournamentEntries ?? [])
    .filter((row) => row.club_id === tournament.club_id && row.tournament_id === tournament.id)
  const entryById = new Map(entries.map((e) => [e.id, e]))
  const completed = (db.clubTournamentMatches ?? [])
    .filter((m) => m.club_id === tournament.club_id && m.tournament_id === tournament.id && m.status === 'completed')
    .slice()
    .sort((a, b) =>
      (b.completed_at ?? b.created_at).localeCompare(a.completed_at ?? a.created_at)
      || b.match_order - a.match_order
      || b.id.localeCompare(a.id),
    )

  const stats = new Map<string, { wins: number; losses: number; pf: number; pa: number; diff: number; outcomes: boolean[] }>()
  for (const e of entries) {
    stats.set(e.id, { wins: 0, losses: 0, pf: 0, pa: 0, diff: 0, outcomes: [] })
  }

  const record = (entryId: string, won: boolean, pf: number, pa: number) => {
    const cur = stats.get(entryId) ?? { wins: 0, losses: 0, pf: 0, pa: 0, diff: 0, outcomes: [] }
    if (won) cur.wins += 1
    else cur.losses += 1
    cur.pf += pf
    cur.pa += pa
    cur.diff += pf - pa
    cur.outcomes.push(won)
    stats.set(entryId, cur)
  }

  for (const m of completed) {
    const ptsA = matchPointsForSide(m, 'a')
    const aIds = m.team_a_entry_ids ?? []
    const bIds = m.team_b_entry_ids ?? []
    for (const id of aIds) record(id, m.winner_side === 'a', ptsA.pf, ptsA.pa)
    for (const id of bIds) record(id, m.winner_side === 'b', ptsA.pa, ptsA.pf)
  }

  const rows: LeaderboardEntry[] = []
  for (const [entryId, stat] of stats.entries()) {
    const entry = entryById.get(entryId)
    if (!entry) continue
    const summary = toCompatPlayerSummary(db, tournament.club_id, entry)
    const gamesPlayed = stat.wins + stat.losses
    let streak = 0
    if (stat.outcomes.length > 0) {
      const first = stat.outcomes[0]
      let len = 0
      for (const out of stat.outcomes) {
        if (out !== first) break
        len += 1
      }
      streak = first ? len : -len
    }
    rows.push({
      ...summary,
      rank: 0,
      points: stat.wins * 3 + stat.losses,
      wins: stat.wins,
      losses: stat.losses,
      games_played: gamesPlayed,
      win_pct: gamesPlayed === 0 ? 0 : Math.round((stat.wins * 100) / gamesPlayed),
      points_for: stat.pf,
      points_against: stat.pa,
      score_diff: stat.diff,
      point_ratio: computePointRatio(stat.pf, stat.pa),
      streak,
    })
  }

  rows.sort((a, b) =>
    b.wins - a.wins
    || b.score_diff - a.score_diff
    || pointRatioSortKey(b.points_for ?? 0, b.points_against ?? 0) - pointRatioSortKey(a.points_for ?? 0, a.points_against ?? 0)
    || (b.points_for ?? 0) - (a.points_for ?? 0)
    || b.games_played - a.games_played
    || a.full_name.toLowerCase().localeCompare(b.full_name.toLowerCase())
    || (a.entry_id ?? a.member_id).localeCompare(b.entry_id ?? b.member_id),
  )
  rows.forEach((entry, index) => {
    entry.rank = index + 1
  })
  return rows
}

function computeTeamStandings(
  db: DemoDB,
  tournament: DemoTournament,
  poolLabel: string | null = null,
): TournamentTeamStanding[] {
  const entries = (db.clubTournamentEntries ?? []).filter(
    (e) => e.club_id === tournament.club_id && e.tournament_id === tournament.id,
  )
  const entryById = new Map(entries.map((e) => [e.id, e]))
  const teams = (db.clubTournamentTeams ?? []).filter(
    (tt) =>
      tt.club_id === tournament.club_id
      && tt.tournament_id === tournament.id
      && (poolLabel == null || tt.pool_label === poolLabel),
  )

  const matches = (db.clubTournamentMatches ?? []).filter(
    (m) =>
      m.club_id === tournament.club_id
      && m.tournament_id === tournament.id
      && (poolLabel == null || ((m.stage ?? 'main') === 'pool' && m.pool_label === poolLabel))
      && (m.status === 'completed' || (m.status === 'bye' && m.stage === 'swiss' && m.team_a_id)),
  )

  interface TeamAccum {
    team: DemoTournamentTeam
    wins: number
    losses: number
    byes: number
    gamesPlayed: number
    pf: number
    pa: number
  }

  const accums = new Map<string, TeamAccum>()
  for (const team of teams) {
    accums.set(team.id, {
      team,
      wins: 0,
      losses: 0,
      byes: 0,
      gamesPlayed: 0,
      pf: 0,
      pa: 0,
    })
  }

  for (const m of matches) {
    if (m.status === 'bye' && m.team_a_id) {
      const acc = accums.get(m.team_a_id)
      if (acc) {
        acc.wins += 1
        acc.byes += 1
      }
      continue
    }
    if (m.status !== 'completed' || !m.team_a_id || !m.team_b_id) continue
    const accA = accums.get(m.team_a_id)
    const accB = accums.get(m.team_b_id)
    const ptsA = matchPointsForSide(m, 'a')
    if (accA) {
      accA.gamesPlayed += 1
      if (m.winner_side === 'a') accA.wins += 1
      else accA.losses += 1
      accA.pf += ptsA.pf
      accA.pa += ptsA.pa
    }
    if (accB) {
      accB.gamesPlayed += 1
      if (m.winner_side === 'b') accB.wins += 1
      else accB.losses += 1
      accB.pf += ptsA.pa
      accB.pa += ptsA.pf
    }
  }

  const list = [...accums.values()]

  list.sort((a, b) =>
    Number(Boolean(a.team.is_withdrawn)) - Number(Boolean(b.team.is_withdrawn))
    || b.wins - a.wins
    || (b.pf - b.pa) - (a.pf - a.pa)
    || pointRatioSortKey(b.pf, b.pa) - pointRatioSortKey(a.pf, a.pa)
    || b.pf - a.pf
    || a.team.seed - b.team.seed
    || a.team.id.localeCompare(b.team.id),
  )

  return list.map((acc, idx) => {
    const players: TournamentEntry[] = [acc.team.entry_1_id, acc.team.entry_2_id]
      .filter((id): id is string => Boolean(id))
      .map((id) => entryById.get(id))
      .filter((e): e is DemoTournamentEntry => Boolean(e))
      .map((e) => toEntrySummary(db, tournament.club_id, e))

    return {
      rank: idx + 1,
      team_id: acc.team.id,
      seed: acc.team.seed,
      name: acc.team.name,
      pool_label: acc.team.pool_label ?? null,
      is_withdrawn: Boolean(acc.team.is_withdrawn),
      wins: acc.wins,
      losses: acc.losses,
      byes: acc.byes,
      games_played: acc.gamesPlayed,
      win_pct: acc.gamesPlayed === 0 ? 0 : Math.round((acc.wins * 100) / acc.gamesPlayed),
      points_for: acc.pf,
      points_against: acc.pa,
      score_diff: acc.pf - acc.pa,
      point_ratio: computePointRatio(acc.pf, acc.pa),
      points: acc.wins * 3 + acc.losses,
      players,
    }
  })
}

function buildSummary(db: DemoDB, tournament: DemoTournament): TournamentSummary {
  ensureTournamentEntriesMigrated(db)
  const venue = tournament.venue_id
    ? db.venues.find((v) => v.id === tournament.venue_id && v.club_id === tournament.club_id)
    : undefined
  const playerCount = (db.clubTournamentEntries ?? []).filter(
    (row) => row.club_id === tournament.club_id && row.tournament_id === tournament.id,
  ).length
  const teams = (db.clubTournamentTeams ?? []).filter(
    (row) => row.club_id === tournament.club_id && row.tournament_id === tournament.id,
  )
  const matches = (db.clubTournamentMatches ?? []).filter(
    (m) => m.club_id === tournament.club_id && m.tournament_id === tournament.id,
  )

  let championLabel: string | null = null
  if (tournament.status === 'completed') {
    if (tournament.format === 'single_elimination' || tournament.format === 'pools_knockout') {
      const finals = matches.find(
        (m) => (m.stage ?? 'main') === 'main' && !m.next_match_id && m.status === 'completed',
      )
      if (finals) {
        const winTeamId = finals.winner_side === 'a' ? finals.team_a_id : finals.team_b_id
        championLabel = teams.find((t) => t.id === winTeamId)?.name ?? null
      }
    } else if (tournament.format === 'double_elimination') {
      const reset = matches.find((m) => m.stage === 'grand_finals_reset' && m.status === 'completed')
      const gf = reset ?? matches.find((m) => m.stage === 'grand_finals' && m.status === 'completed')
      if (gf) {
        const winTeamId = gf.winner_side === 'a' ? gf.team_a_id : gf.team_b_id
        championLabel = teams.find((t) => t.id === winTeamId)?.name ?? null
      }
    } else if (tournament.format === 'round_robin' || tournament.format === 'swiss') {
      const teamStandings = computeTeamStandings(db, tournament, null)
      if (teamStandings[0] && (teamStandings[0].games_played > 0 || teamStandings[0].byes > 0)) {
        championLabel = teamStandings[0].name
      }
    } else {
      const standings = computeStandings(db, tournament)
      if (standings[0] && standings[0].games_played > 0) {
        championLabel = standings[0].nickname?.trim() || standings[0].full_name
      }
    }
  }

  const regs = (db.clubTournamentRegistrations ?? []).filter(
    (r) => r.club_id === tournament.club_id && r.tournament_id === tournament.id,
  )

  const category = tournament.category_id
    ? (db.clubTournamentCategories ?? []).find(
        (c) => c.club_id === tournament.club_id && c.event_id === tournament.event_id && c.id === tournament.category_id,
      )
    : undefined

  return {
    id: tournament.id,
    club_id: tournament.club_id,
    event_id: tournament.event_id ?? null,
    category_id: tournament.category_id ?? null,
    category_name: category?.name ?? null,
    category_order: category?.sort_order ?? null,
    division_label: tournament.division_label ?? null,
    division_order: tournament.division_order ?? 1,
    venue_id: tournament.venue_id,
    venue_name: venue?.name ?? null,
    title: tournament.title,
    format: tournament.format,
    team_size: tournament.team_size,
    team_mode: tournament.team_mode ?? 'random_pairs',
    match_format: tournament.match_format ?? 'single_game',
    pool_count: tournament.pool_count ?? null,
    qualifiers_per_pool: tournament.qualifiers_per_pool ?? null,
    has_third_place: Boolean(tournament.has_third_place),
    swiss_rounds: tournament.swiss_rounds ?? null,
    kotc_win_streak_cap: tournament.kotc_win_streak_cap ?? null,
    is_published: tournament.is_published ?? true,
    eligibility: tournament.eligibility ?? 'everyone',
    platform_fee_php: Number(tournament.platform_fee_php ?? 0),
    waitlist_offer_minutes: tournament.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES,
    registration_open: Boolean(tournament.registration_open),
    registration_opens_at: tournament.registration_opens_at ?? null,
    registration_closes_at: tournament.registration_closes_at ?? null,
    max_entries: tournament.max_entries ?? null,
    entry_fee_php: Number(tournament.entry_fee_php ?? 0),
    fee_mode: tournament.fee_mode ?? 'free',
    waitlist_enabled: tournament.waitlist_enabled !== false,
    allow_free_agents: tournament.allow_free_agents !== false,
    confirmed_slots: confirmedSlotCount(db, tournament),
    occupied_slots: occupiedSlotCount(db, tournament),
    spots_left: tournament.max_entries == null ? null : Math.max(tournament.max_entries - occupiedSlotCount(db, tournament), 0),
    waitlist_count: regs.filter((r) => r.status === 'waitlisted').length,
    pending_payment_count: regs.filter((r) => r.status === 'pending_payment' || r.status === 'awaiting_confirmation' || r.status === 'offered').length,
    free_agent_count: regs.filter((r) => r.is_free_agent && r.status === 'pending_partner').length,
    status: tournament.status,
    counts_for_leaderboard: tournament.counts_for_leaderboard,
    scheduled_at: tournament.scheduled_at,
    notes: tournament.notes,
    started_at: tournament.started_at,
    completed_at: tournament.completed_at,
    created_at: tournament.created_at,
    player_count: playerCount,
    team_count: teams.length,
    active_matches: matches.filter((m) => m.status === 'ready' || m.status === 'playing').length,
    completed_matches: matches.filter((m) => m.status === 'completed').length,
    total_matches: matches.filter((m) => m.status !== 'bye' && m.status !== 'voided').length,
    has_match_results: matches.some((m) => m.status === 'playing' || m.status === 'completed'),
    champion_label: championLabel,
  }
}


function ensureEventCategoriesMigrated(db: DemoDB) {
  db.clubTournamentCategories = db.clubTournamentCategories ?? []
  db.clubTournamentAuditEvents = db.clubTournamentAuditEvents ?? []
  for (const ev of db.clubTournamentEvents ?? []) {
    let cats = db.clubTournamentCategories.filter((c) => c.club_id === ev.club_id && c.event_id === ev.id)
    if (cats.length === 0) {
      const defCat: DemoTournamentCategory = {
        id: uid('tcat'),
        club_id: ev.club_id,
        event_id: ev.id,
        name: 'General',
        description: null,
        sort_order: 1,
        created_by: ev.created_by ?? null,
        created_at: ev.created_at,
        updated_at: ev.updated_at,
      }
      db.clubTournamentCategories.push(defCat)
      cats = [defCat]
    }
    const defaultCat = cats.slice().sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at))[0]
    for (const t of db.clubTournaments ?? []) {
      if (t.club_id === ev.club_id && t.event_id === ev.id && !t.category_id) {
        t.category_id = defaultCat.id
      }
    }
  }
}

function ensureDemoCategory(
  db: DemoDB,
  clubId: string,
  eventId: string,
  rawName?: string | null,
  rawDescription?: string | null,
  sortOrder?: number | null,
): DemoTournamentCategory {
  db.clubTournamentCategories = db.clubTournamentCategories ?? []
  const name = tidyText(rawName) || 'General'
  if (name.length > 80) throw new Error('Category name must be 1 to 80 characters')
  const description = tidyText(rawDescription) || null
  if (description && description.length > 200) throw new Error('Category description is limited to 200 characters')
  const existing = db.clubTournamentCategories.find(
    (c) => c.club_id === clubId && c.event_id === eventId && c.name.toLowerCase() === name.toLowerCase(),
  )
  if (existing) return existing
  const maxOrder = db.clubTournamentCategories
    .filter((c) => c.club_id === clubId && c.event_id === eventId)
    .reduce((m, c) => Math.max(m, c.sort_order), 0)
  const now = todayISO()
  const cat: DemoTournamentCategory = {
    id: uid('tcat'),
    club_id: clubId,
    event_id: eventId,
    name,
    description,
    sort_order: sortOrder && sortOrder >= 1 ? sortOrder : maxOrder + 1,
    created_by: db.sessionUserId,
    created_at: now,
    updated_at: now,
  }
  db.clubTournamentCategories.push(cat)
  return cat
}

function tournamentHasMatchResultsInDb(db: DemoDB, clubId: string, tournamentId: string): boolean {
  return (db.clubTournamentMatches ?? []).some(
    (m) => m.club_id === clubId && m.tournament_id === tournamentId && (m.status === 'playing' || m.status === 'completed'),
  )
}

function recordDemoTournamentAudit(
  db: DemoDB,
  clubId: string,
  eventId: string | null,
  tournamentId: string | null,
  action: string,
  reason: string | null,
  metadata: Record<string, unknown> = {},
) {
  db.clubTournamentAuditEvents = db.clubTournamentAuditEvents ?? []
  db.clubTournamentAuditEvents.push({
    id: uid('taudit'),
    club_id: clubId,
    event_id: eventId,
    tournament_id: tournamentId,
    action,
    reason: tidyText(reason) || null,
    actor_user_id: db.sessionUserId,
    metadata,
    created_at: todayISO(),
  })
  auditIfSuperadmin(db, `tournament.${action}`, clubId, {
    ...(eventId ? { event_id: eventId } : {}),
    ...(tournamentId ? { tournament_id: tournamentId } : {}),
    ...(reason ? { reason } : {}),
    ...metadata,
  })
}

function buildEventCategories(
  db: DemoDB,
  event: DemoTournamentEvent,
  opts: { includeCancelled: boolean; publishedOnly?: boolean },
): TournamentCategorySummary[] {
  ensureEventCategoriesMigrated(db)
  const cats = (db.clubTournamentCategories ?? [])
    .filter((c) => c.club_id === event.club_id && c.event_id === event.id)
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))

  return cats
    .map((cat) => {
      const divs = (db.clubTournaments ?? [])
        .filter((t) =>
          t.club_id === event.club_id
          && t.event_id === event.id
          && t.category_id === cat.id
          && (opts.includeCancelled || t.status !== 'cancelled')
          && (!opts.publishedOnly || (t.is_published ?? true)),
        )
        .slice()
        .sort((a, b) => (a.division_order ?? 1) - (b.division_order ?? 1) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
        .map((t) => buildSummary(db, t))

      return {
        id: cat.id,
        club_id: cat.club_id,
        event_id: cat.event_id,
        name: cat.name,
        description: cat.description ?? null,
        sort_order: cat.sort_order,
        created_at: cat.created_at,
        updated_at: cat.updated_at,
        division_count: divs.length,
        total_players: divs.reduce((sum, d) => sum + d.player_count, 0),
        divisions: divs,
      }
    })
    .filter((cat) => !opts.publishedOnly || cat.divisions.length > 0)
}

function buildEventSummary(
  db: DemoDB,
  event: DemoTournamentEvent,
  { publishedOnly = false }: { publishedOnly?: boolean } = {},
): TournamentEventSummary {
  ensureTournamentEntriesMigrated(db)
  ensureEventCategoriesMigrated(db)
  const venue = event.venue_id
    ? db.venues.find((v) => v.id === event.venue_id && v.club_id === event.club_id)
    : undefined
  const divisions = (db.clubTournaments ?? []).filter(
    (t) => t.club_id === event.club_id && t.event_id === event.id && t.status !== 'cancelled'
      && (!publishedOnly || (t.is_published ?? true)),
  )
  const divIds = new Set(divisions.map((d) => d.id))
  const totalPlayers = (db.clubTournamentEntries ?? []).filter(
    (e) => e.club_id === event.club_id && divIds.has(e.tournament_id),
  ).length
  return {
    id: event.id,
    club_id: event.club_id,
    venue_id: event.venue_id,
    venue_name: venue?.name ?? null,
    title: event.title,
    scheduled_at: event.scheduled_at,
    notes: event.notes,
    status: event.status,
    created_at: event.created_at,
    updated_at: event.updated_at,
    category_count: publishedOnly
      ? new Set(divisions.map((d) => d.category_id).filter(Boolean)).size
      : (db.clubTournamentCategories ?? []).filter((c) => c.club_id === event.club_id && c.event_id === event.id).length,
    division_count: divisions.length,
    total_players: totalPlayers,
  }
}

function buildDetail(
  db: DemoDB,
  club: Club,
  tournament: DemoTournament,
  opts: { myMemberId: string | null; canScore: boolean; canManage: boolean; includeAdmin: boolean; publishedOnly?: boolean },
): TournamentDetail {
  ensureTournamentEntriesMigrated(db)
  const entryRows = (db.clubTournamentEntries ?? [])
    .filter((row) => row.club_id === club.id && row.tournament_id === tournament.id)
    .slice()
    .sort((a, b) => a.seed_order - b.seed_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))

  const entryById = new Map(entryRows.map((e) => [e.id, e]))
  const entries = entryRows.map((e) => toEntrySummary(db, club.id, e))
  const players = entryRows.map((e) => toCompatPlayerSummary(db, club.id, e))

  const teamRows = (db.clubTournamentTeams ?? [])
    .filter((row) => row.club_id === club.id && row.tournament_id === tournament.id)
    .slice()
    .sort((a, b) => a.seed - b.seed)

  const teamById = new Map(teamRows.map((t) => [t.id, t]))

  const teams: TournamentTeam[] = teamRows.map((t) => {
    const eIds = [t.entry_1_id, t.entry_2_id].filter((id): id is string => Boolean(id))
    return {
      id: t.id,
      seed: t.seed,
      name: t.name,
      pool_label: t.pool_label ?? null,
      is_withdrawn: Boolean(t.is_withdrawn),
      entry_ids: eIds,
      players: eIds
        .map((id) => entryById.get(id))
        .filter((e): e is DemoTournamentEntry => Boolean(e))
        .map((e) => toCompatPlayerSummary(db, club.id, e)),
    }
  })

  const visibleMatches = (db.clubTournamentMatches ?? [])
    .filter((m) => m.club_id === club.id && m.tournament_id === tournament.id && m.status !== 'voided')
    .slice()
    .sort((a, b) => a.round_number - b.round_number || a.match_order - b.match_order)

  const mainRounds = visibleMatches
    .filter((m) => (m.stage ?? 'main') === 'main' || m.stage === 'winners')
    .map((m) => m.round_number)
  const allRounds = visibleMatches.map((m) => m.round_number)
  const totalMainRounds = Math.max(1, ...(mainRounds.length > 0 ? mainRounds : allRounds))
  const totalLoserRounds = Math.max(
    1,
    ...visibleMatches.filter((m) => m.stage === 'losers').map((m) => m.round_number),
  )

  const matches: TournamentMatch[] = visibleMatches.map((m) => {
    const teamA = m.team_a_id ? teamById.get(m.team_a_id) : undefined
    const teamB = m.team_b_id ? teamById.get(m.team_b_id) : undefined
    const court = m.court_id ? db.courts.find((c) => c.id === m.court_id && c.club_id === club.id) : undefined
    const stage = (m.stage ?? 'main') as TournamentMatchStage
    const totalForLabel = stage === 'losers' ? totalLoserRounds : totalMainRounds
    const aEntryIds = m.team_a_entry_ids ?? []
    const bEntryIds = m.team_b_entry_ids ?? []

    return {
      id: m.id,
      tournament_id: m.tournament_id,
      round_number: m.round_number,
      match_order: m.match_order,
      round_label: roundLabel(tournament.format, stage, m.pool_label, m.round_number, totalForLabel, m.match_order),
      stage,
      pool_label: m.pool_label ?? null,
      court_id: m.court_id,
      court_name: court?.name ?? null,
      team_a_id: m.team_a_id,
      team_b_id: m.team_b_id,
      team_a_name: teamA?.name ?? null,
      team_b_name: teamB?.name ?? null,
      team_a_seed: teamA?.seed ?? null,
      team_b_seed: teamB?.seed ?? null,
      team_a_players: aEntryIds
        .map((id) => entryById.get(id))
        .filter((e): e is DemoTournamentEntry => Boolean(e))
        .map((e) => toCompatPlayerSummary(db, club.id, e)),
      team_b_players: bEntryIds
        .map((id) => entryById.get(id))
        .filter((e): e is DemoTournamentEntry => Boolean(e))
        .map((e) => toCompatPlayerSummary(db, club.id, e)),
      status: m.status,
      winner_side: m.winner_side,
      score_a: m.score_a,
      score_b: m.score_b,
      set_scores: m.set_scores ?? null,
      is_walkover: Boolean(m.is_walkover),
      match_meta: m.match_meta ?? {},
      next_match_id: m.next_match_id,
      next_match_side: m.next_match_side,
      loser_next_match_id: m.loser_next_match_id ?? null,
      loser_next_match_side: m.loser_next_match_side ?? null,
      club_match_id: m.club_match_id,
      completed_at: m.completed_at,
      created_at: m.created_at,
      ...liveMatchFields(m),
    }
  })

  const poolLabels = [...new Set(teamRows.map((t) => t.pool_label).filter((p): p is string => Boolean(p)))].sort()
  const poolStandings: TournamentPoolStandings[] = tournament.format === 'pools_knockout'
    ? poolLabels.map((label) => ({
        pool_label: label,
        standings: computeTeamStandings(db, tournament, label),
      }))
    : []

  let scorers: TournamentScorerStaff[] = []
  if (opts.includeAdmin) {
    const clubScorers = new Set(
      (db.leaderboardScorers ?? []).filter((s) => s.club_id === club.id).map((s) => s.user_id),
    )
    const tourScorers = new Set(
      (db.clubTournamentScorers ?? [])
        .filter((s) => s.club_id === club.id && s.tournament_id === tournament.id)
        .map((s) => s.user_id),
    )
    scorers = db.clubRoles
      .filter((r) => r.club_id === club.id && r.role === 'staff' && r.is_active)
      .map((r) => {
        const prof = db.profiles.find((p) => p.id === r.user_id)
        const isClubScorer = clubScorers.has(r.user_id)
        return {
          user_id: r.user_id,
          full_name: prof?.full_name ?? 'Staff',
          email: prof?.email ?? '',
          is_club_scorer: isClubScorer,
          can_score: isClubScorer || tourScorers.has(r.user_id),
        }
      })
      .sort((a, b) => a.full_name.toLowerCase().localeCompare(b.full_name.toLowerCase()) || a.user_id.localeCompare(b.user_id))
  }

  const parentEvent = tournament.event_id
    ? (db.clubTournamentEvents ?? []).find((e) => e.id === tournament.event_id && e.club_id === club.id)
    : undefined

  const myRegistrationRow = opts.myMemberId
    ? (db.clubTournamentRegistrations ?? [])
        .filter(
          (r) =>
            r.club_id === club.id
            && r.tournament_id === tournament.id
            && (r.member_id === opts.myMemberId || r.partner_member_id === opts.myMemberId)
            && r.status !== 'cancelled',
        )
        .slice()
        .sort((a, b) => {
          const aClosed = a.status === 'rejected' || a.status === 'expired' ? 1 : 0
          const bClosed = b.status === 'rejected' || b.status === 'expired' ? 1 : 0
          if (aClosed !== bClosed) return aClosed - bClosed
          return b.updated_at.localeCompare(a.updated_at) || b.created_at.localeCompare(a.created_at)
        })[0]
    : undefined

  // Payment QR details are ONLY shown to club admins/managers or the signed-in
  // registrant actively in pending_payment or offered status.
  const canSeePaymentMethods = opts.includeAdmin || Boolean(
    opts.myMemberId
    && myRegistrationRow
    && (myRegistrationRow.status === 'pending_payment' || myRegistrationRow.status === 'offered')
    && myRegistrationRow.fee_amount > 0,
  )
  const paymentMethods: CheckoutPaymentMethod[] = canSeePaymentMethods
    ? (db.clubPaymentMethods ?? [])
        .filter((pm) => pm.club_id === club.id && pm.is_active)
        .slice()
        .sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at))
        .map((pm) => ({
          id: pm.id,
          label: pm.label,
          account_name: pm.account_name,
          account_number: pm.account_number,
          qr_url: pm.qr_url,
        }))
    : []

  const registrations: TournamentRegistration[] = opts.includeAdmin
    ? sortRegistrations(
        (db.clubTournamentRegistrations ?? []).filter(
          (r) => r.club_id === club.id && r.tournament_id === tournament.id,
        ),
      ).map((r) => toRegistrationSummary(db, r))
    : []

  return {
    club: { id: club.id, slug: club.slug, name: club.name },
    event: parentEvent ? buildEventSummary(db, parentEvent, opts) : null,
    tournament: buildSummary(db, tournament),
    players,
    entries,
    teams,
    matches,
    standings: computeStandings(db, tournament),
    team_standings: computeTeamStandings(db, tournament, null),
    pool_standings: poolStandings,
    scorers,
    my_member_id: opts.myMemberId,
    my_registration: myRegistrationRow ? toRegistrationSummary(db, myRegistrationRow) : null,
    payment_methods: paymentMethods,
    registrations,
    can_score: opts.canScore,
    can_manage: opts.canManage,
  }
}

function teamArrays(team: DemoTournamentTeam): { memberIds: string[]; entryIds: string[] } {
  const memberIds = [team.player_1_id, team.player_2_id].filter((id): id is string => Boolean(id))
  const entryIds = [team.entry_1_id, team.entry_2_id].filter((id): id is string => Boolean(id))
  return { memberIds, entryIds }
}

function ensureTeamsForDrawInDb(db: DemoDB, tournament: DemoTournament): DemoTournamentTeam[] {
  const clubId = tournament.club_id
  const mode: TournamentTeamMode = tournament.team_mode ?? 'random_pairs'
  const entries = (db.clubTournamentEntries ?? [])
    .filter((e) => e.club_id === clubId && e.tournament_id === tournament.id && e.is_active)
    .slice()
    .sort((a, b) => a.seed_order - b.seed_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))

  if (mode === 'fixed') {
    let existing = (db.clubTournamentTeams ?? [])
      .filter((t) => t.club_id === clubId && t.tournament_id === tournament.id)
      .slice()
      .sort((a, b) => a.seed - b.seed || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))

    if (existing.length === 0) {
      if (tournament.team_size === 1) {
        const createdAt = todayISO()
        existing = entries.map((entry, idx) => ({
          id: uid('tteam'),
          club_id: clubId,
          tournament_id: tournament.id,
          seed: idx + 1,
          name: entryDisplayName(db, clubId, entry).slice(0, 160),
          player_1_id: entry.member_id,
          player_2_id: null,
          entry_1_id: entry.id,
          entry_2_id: null,
          pool_label: null,
          is_withdrawn: false,
          created_at: createdAt,
        }))
        db.clubTournamentTeams!.push(...existing)
      } else {
        throw new Error('Create doubles teams before generating the draw, or switch to random pairs')
      }
    }

    existing.forEach((team, idx) => {
      team.seed = idx + 1
    })
    const active = existing.filter((t) => !t.is_withdrawn)
    if (active.length < 2) throw new Error('Need at least 2 teams to generate the draw')
    if (active.length > 32) throw new Error('Brackets support up to 32 teams')
    return active
  }

  // Random pairs mode
  const shuffled = shuffle(entries)
  if (tournament.team_size === 1 && shuffled.length < 2) {
    throw new Error('Add at least 2 players to create a singles bracket')
  }
  if (tournament.team_size === 2 && (shuffled.length < 4 || shuffled.length % 2 !== 0)) {
    throw new Error('Doubles brackets need an even number of players (at least 4)')
  }
  const teamCount = shuffled.length / tournament.team_size
  if (teamCount > 32) {
    throw new Error('Brackets support up to 32 teams')
  }

  db.clubTournamentTeams = (db.clubTournamentTeams ?? []).filter(
    (t) => !(t.club_id === clubId && t.tournament_id === tournament.id),
  )

  const createdAt = todayISO()
  const teams: DemoTournamentTeam[] = []
  for (let i = 0; i < teamCount; i++) {
    const e1 = shuffled[i * tournament.team_size]
    const e2 = tournament.team_size === 2 ? shuffled[i * 2 + 1] : null
    const pairEntries = e2 ? [e1, e2] : [e1]
    const team: DemoTournamentTeam = {
      id: uid('tteam'),
      club_id: clubId,
      tournament_id: tournament.id,
      seed: i + 1,
      name: entryListDisplayName(db, clubId, pairEntries),
      player_1_id: e1.member_id,
      player_2_id: e2 ? e2.member_id : null,
      entry_1_id: e1.id,
      entry_2_id: e2 ? e2.id : null,
      pool_label: null,
      is_withdrawn: false,
      created_at: createdAt,
    }
    teams.push(team)
  }
  db.clubTournamentTeams!.push(...teams)
  return teams
}

function buildSingleElimStageInDb(
  db: DemoDB,
  tournament: DemoTournament,
  teams: DemoTournamentTeam[],
  startRound = 1,
  stage: TournamentMatchStage = 'main',
  hasThirdPlace = false,
) {
  const clubId = tournament.club_id
  const teamCount = teams.length
  if (teamCount < 2 || teamCount > 32) {
    throw new Error('Knockout brackets support 2 to 32 teams')
  }
  let bracketSize = 2
  let totalRounds = 1
  while (bracketSize < teamCount) {
    bracketSize *= 2
    totalRounds += 1
  }
  const seedOrder = buildSeedOrder(bracketSize)
  const createdAt = todayISO()
  const newMatches: DemoTournamentMatch[] = []
  const byId = new Map<string, DemoTournamentMatch>()

  let thirdPlaceId: string | null = null
  if (hasThirdPlace && teamCount >= 4 && totalRounds >= 2) {
    thirdPlaceId = uid('tmatch')
    const bronzeRow: DemoTournamentMatch = {
      id: thirdPlaceId,
      club_id: clubId,
      tournament_id: tournament.id,
      round_number: startRound + totalRounds - 1,
      match_order: 2,
      stage: 'third_place',
      pool_label: null,
      court_id: null,
      team_a_id: null,
      team_b_id: null,
      team_a_player_ids: [],
      team_b_player_ids: [],
      team_a_entry_ids: [],
      team_b_entry_ids: [],
      status: 'pending',
      winner_side: null,
      score_a: null,
      score_b: null,
      set_scores: null,
      is_walkover: false,
      match_meta: {},
      next_match_id: null,
      next_match_side: null,
      loser_next_match_id: null,
      loser_next_match_side: null,
      club_match_id: null,
      recorded_by: null,
      completed_at: null,
      created_at: createdAt,
    }
    newMatches.push(bronzeRow)
    byId.set(thirdPlaceId, bronzeRow)
  }

  let nextRoundIds: string[] = []
  for (let roundOffset = totalRounds; roundOffset >= 1; roundOffset--) {
    const round = startRound + roundOffset - 1
    const matchCount = 2 ** (totalRounds - roundOffset)
    const currentRoundIds: string[] = []

    for (let m = 1; m <= matchCount; m++) {
      const nextMatchId = roundOffset === totalRounds ? null : nextRoundIds[Math.floor((m - 1) / 2)]
      const nextSide = roundOffset === totalRounds ? null : m % 2 === 1 ? 'a' : 'b'
      const loserNextId = thirdPlaceId && roundOffset === totalRounds - 1 ? thirdPlaceId : null
      const loserNextSide = loserNextId ? (m === 1 ? 'a' : 'b') : null
      const matchId = uid('tmatch')

      if (roundOffset === 1) {
        const seedA = seedOrder[(m - 1) * 2]
        const seedB = seedOrder[(m - 1) * 2 + 1]
        const teamA = teams[seedA - 1]
        const teamAArr = teamArrays(teamA)
        const teamB = seedB <= teamCount ? teams[seedB - 1] : undefined

        if (teamB) {
          const teamBArr = teamArrays(teamB)
          const row: DemoTournamentMatch = {
            id: matchId,
            club_id: clubId,
            tournament_id: tournament.id,
            round_number: round,
            match_order: m,
            stage,
            pool_label: null,
            court_id: null,
            team_a_id: teamA.id,
            team_b_id: teamB.id,
            team_a_player_ids: teamAArr.memberIds,
            team_b_player_ids: teamBArr.memberIds,
            team_a_entry_ids: teamAArr.entryIds,
            team_b_entry_ids: teamBArr.entryIds,
            status: 'ready',
            winner_side: null,
            score_a: null,
            score_b: null,
            set_scores: null,
            is_walkover: false,
            match_meta: {},
            next_match_id: nextMatchId,
            next_match_side: nextSide,
            loser_next_match_id: loserNextId,
            loser_next_match_side: loserNextSide,
            club_match_id: null,
            recorded_by: null,
            completed_at: null,
            created_at: createdAt,
          }
          newMatches.push(row)
          byId.set(matchId, row)
        } else {
          const row: DemoTournamentMatch = {
            id: matchId,
            club_id: clubId,
            tournament_id: tournament.id,
            round_number: round,
            match_order: m,
            stage,
            pool_label: null,
            court_id: null,
            team_a_id: teamA.id,
            team_b_id: null,
            team_a_player_ids: teamAArr.memberIds,
            team_b_player_ids: [],
            team_a_entry_ids: teamAArr.entryIds,
            team_b_entry_ids: [],
            status: 'bye',
            winner_side: 'a',
            score_a: null,
            score_b: null,
            set_scores: null,
            is_walkover: false,
            match_meta: {},
            next_match_id: nextMatchId,
            next_match_side: nextSide,
            loser_next_match_id: null,
            loser_next_match_side: null,
            club_match_id: null,
            recorded_by: null,
            completed_at: createdAt,
            created_at: createdAt,
          }
          newMatches.push(row)
          byId.set(matchId, row)
          if (nextMatchId) {
            const target = byId.get(nextMatchId)
            if (target) {
              if (nextSide === 'a') {
                target.team_a_id = teamA.id
                target.team_a_player_ids = [...teamAArr.memberIds]
                target.team_a_entry_ids = [...teamAArr.entryIds]
              } else {
                target.team_b_id = teamA.id
                target.team_b_player_ids = [...teamAArr.memberIds]
                target.team_b_entry_ids = [...teamAArr.entryIds]
              }
            }
          }
        }
      } else {
        const row: DemoTournamentMatch = {
          id: matchId,
          club_id: clubId,
          tournament_id: tournament.id,
          round_number: round,
          match_order: m,
          stage,
          pool_label: null,
          court_id: null,
          team_a_id: null,
          team_b_id: null,
          team_a_player_ids: [],
          team_b_player_ids: [],
          team_a_entry_ids: [],
          team_b_entry_ids: [],
          status: 'pending',
          winner_side: null,
          score_a: null,
          score_b: null,
          set_scores: null,
          is_walkover: false,
          match_meta: {},
          next_match_id: nextMatchId,
          next_match_side: nextSide,
          loser_next_match_id: loserNextId,
          loser_next_match_side: loserNextSide,
          club_match_id: null,
          recorded_by: null,
          completed_at: null,
          created_at: createdAt,
        }
        newMatches.push(row)
        byId.set(matchId, row)
      }

      currentRoundIds.push(matchId)
    }

    nextRoundIds = currentRoundIds
  }

  for (const row of newMatches) {
    if (row.status === 'pending' && row.team_a_id && row.team_b_id) {
      row.status = 'ready'
    }
  }
  db.clubTournamentMatches!.push(...newMatches)
}

function propagateDoubleElimByesInDb(db: DemoDB, clubId: string, tournamentId: string) {
  const matches = (db.clubTournamentMatches ?? []).filter(
    (m) => m.club_id === clubId && m.tournament_id === tournamentId,
  )
  const byId = new Map(matches.map((m) => [m.id, m]))
  const now = todayISO()

  for (let iter = 0; iter < 12; iter++) {
    let changed = false
    const pendingWL = matches
      .filter((m) => m.status === 'pending' && (m.stage === 'winners' || m.stage === 'losers'))
      .sort((a, b) => a.round_number - b.round_number || a.match_order - b.match_order)

    for (const lm of pendingWL) {
      const deadSide = (side: 'a' | 'b') =>
        matches.some(
          (f) =>
            f.status === 'bye'
            && ((f.loser_next_match_id === lm.id && f.loser_next_match_side === side)
              || (f.next_match_id === lm.id && f.next_match_side === side && f.winner_side == null)),
        )
      const deadA = deadSide('a')
      const deadB = deadSide('b')

      if (deadA && deadB) {
        lm.status = 'bye'
        lm.winner_side = null
        lm.completed_at = lm.completed_at ?? now
        changed = true
      } else if ((deadA && lm.team_b_id) || (deadB && lm.team_a_id)) {
        const winSide = lm.team_a_id ? 'a' : 'b'
        const winTeamId = winSide === 'a' ? lm.team_a_id : lm.team_b_id
        const winPlayers = winSide === 'a' ? lm.team_a_player_ids : lm.team_b_player_ids
        const winEntries = winSide === 'a' ? (lm.team_a_entry_ids ?? []) : (lm.team_b_entry_ids ?? [])
        lm.status = 'bye'
        lm.winner_side = winSide
        lm.completed_at = lm.completed_at ?? now

        if (lm.next_match_id) {
          const next = byId.get(lm.next_match_id)
          if (next) {
            if (lm.next_match_side === 'a') {
              next.team_a_id = winTeamId
              next.team_a_player_ids = [...winPlayers]
              next.team_a_entry_ids = [...winEntries]
            } else {
              next.team_b_id = winTeamId
              next.team_b_player_ids = [...winPlayers]
              next.team_b_entry_ids = [...winEntries]
            }
          }
        }
        changed = true
      } else if (lm.team_a_id && lm.team_b_id) {
        lm.status = 'ready'
        changed = true
      }
    }

    for (const m of matches) {
      if (m.stage === 'grand_finals' && m.status === 'pending' && m.team_a_id && m.team_b_id) {
        m.status = 'ready'
        changed = true
      }
    }

    if (!changed) break
  }
}

function buildDoubleElimDrawInDb(db: DemoDB, tournament: DemoTournament, teams: DemoTournamentTeam[]) {
  const clubId = tournament.club_id
  const teamCount = teams.length
  if (teamCount < 3 || teamCount > 32) {
    throw new Error('Double elimination supports 3 to 32 teams')
  }
  let bracketSize = 4
  let wRounds = 2
  while (bracketSize < teamCount) {
    bracketSize *= 2
    wRounds += 1
  }
  const seedOrder = buildSeedOrder(bracketSize)
  const createdAt = todayISO()
  const newMatches: DemoTournamentMatch[] = []
  const byId = new Map<string, DemoTournamentMatch>()

  const makeBlank = (
    round: number,
    order: number,
    stage: TournamentMatchStage,
    nextId: string | null,
    nextSide: 'a' | 'b' | null,
    loserNextId: string | null,
    loserNextSide: 'a' | 'b' | null,
  ): DemoTournamentMatch => ({
    id: uid('tmatch'),
    club_id: clubId,
    tournament_id: tournament.id,
    round_number: round,
    match_order: order,
    stage,
    pool_label: null,
    court_id: null,
    team_a_id: null,
    team_b_id: null,
    team_a_player_ids: [],
    team_b_player_ids: [],
    team_a_entry_ids: [],
    team_b_entry_ids: [],
    status: 'pending',
    winner_side: null,
    score_a: null,
    score_b: null,
    set_scores: null,
    is_walkover: false,
    match_meta: {},
    next_match_id: nextId,
    next_match_side: nextSide,
    loser_next_match_id: loserNextId,
    loser_next_match_side: loserNextSide,
    club_match_id: null,
    recorded_by: null,
    completed_at: null,
    created_at: createdAt,
  })

  const gfReset = makeBlank(202, 1, 'grand_finals_reset', null, null, null, null)
  const gf = makeBlank(201, 1, 'grand_finals', gfReset.id, 'a', null, null)
  newMatches.push(gfReset, gf)
  byId.set(gfReset.id, gfReset)
  byId.set(gf.id, gf)

  const lRounds = 2 * (wRounds - 1)
  const lRoundIds: string[][] = Array.from({ length: lRounds + 1 }, () => [])
  let prevLIds = [gf.id]

  for (let lRound = lRounds; lRound >= 1; lRound--) {
    const matchCount = bracketSize / (2 ** (Math.floor((lRound + 1) / 2) + 1))
    const curIds: string[] = []
    for (let idx = 1; idx <= matchCount; idx++) {
      let nextId: string
      let nextSide: 'a' | 'b'
      if (lRound === lRounds) {
        nextId = gf.id
        nextSide = 'b'
      } else if (lRound % 2 === 1) {
        nextId = prevLIds[idx - 1]
        nextSide = 'a'
      } else {
        nextId = prevLIds[Math.floor((idx - 1) / 2)]
        nextSide = idx % 2 === 1 ? 'a' : 'b'
      }
      const row = makeBlank(100 + lRound, idx, 'losers', nextId, nextSide, null, null)
      newMatches.push(row)
      byId.set(row.id, row)
      curIds.push(row.id)
      lRoundIds[lRound].push(row.id)
    }
    prevLIds = curIds
  }

  let nextWIds = [gf.id]
  for (let wRound = wRounds; wRound >= 1; wRound--) {
    const matchCount = 2 ** (wRounds - wRound)
    const curWIds: string[] = []
    for (let idx = 1; idx <= matchCount; idx++) {
      const nextId = wRound === wRounds ? gf.id : nextWIds[Math.floor((idx - 1) / 2)]
      const nextSide: 'a' | 'b' = wRound === wRounds ? 'a' : idx % 2 === 1 ? 'a' : 'b'

      let loserNextId: string
      let loserNextSide: 'a' | 'b'
      if (wRound === 1) {
        loserNextId = lRoundIds[1][Math.floor((idx - 1) / 2)]
        loserNextSide = idx % 2 === 1 ? 'a' : 'b'
      } else {
        const dropRound = 2 * (wRound - 1)
        const rev = wRound % 2 === 0
        const dropIdx = rev ? matchCount - idx + 1 : idx
        loserNextId = lRoundIds[dropRound][dropIdx - 1]
        loserNextSide = 'b'
      }

      if (wRound === 1) {
        const seedA = seedOrder[(idx - 1) * 2]
        const seedB = seedOrder[(idx - 1) * 2 + 1]
        const teamA = teams[seedA - 1]
        const teamAArr = teamArrays(teamA)
        const teamB = seedB <= teamCount ? teams[seedB - 1] : undefined
        const row = makeBlank(1, idx, 'winners', nextId, nextSide, loserNextId, loserNextSide)
        row.team_a_id = teamA.id
        row.team_a_player_ids = teamAArr.memberIds
        row.team_a_entry_ids = teamAArr.entryIds

        if (teamB) {
          const teamBArr = teamArrays(teamB)
          row.team_b_id = teamB.id
          row.team_b_player_ids = teamBArr.memberIds
          row.team_b_entry_ids = teamBArr.entryIds
          row.status = 'ready'
        } else {
          row.status = 'bye'
          row.winner_side = 'a'
          row.completed_at = createdAt
          const target = byId.get(nextId)!
          if (nextSide === 'a') {
            target.team_a_id = teamA.id
            target.team_a_player_ids = [...teamAArr.memberIds]
            target.team_a_entry_ids = [...teamAArr.entryIds]
          } else {
            target.team_b_id = teamA.id
            target.team_b_player_ids = [...teamAArr.memberIds]
            target.team_b_entry_ids = [...teamAArr.entryIds]
          }
        }
        newMatches.push(row)
        byId.set(row.id, row)
        curWIds.push(row.id)
      } else {
        const row = makeBlank(wRound, idx, 'winners', nextId, nextSide, loserNextId, loserNextSide)
        newMatches.push(row)
        byId.set(row.id, row)
        curWIds.push(row.id)
      }
    }
    nextWIds = curWIds
  }

  db.clubTournamentMatches!.push(...newMatches)
  propagateDoubleElimByesInDb(db, clubId, tournament.id)
}

function buildRoundRobinMatchesInDb(
  db: DemoDB,
  tournament: DemoTournament,
  teams: DemoTournamentTeam[],
  stage: TournamentMatchStage,
  poolLabel: string | null,
) {
  const n = teams.length
  if (n < 2 || n > 24) {
    throw new Error('Round Robin supports 2 to 24 teams per group')
  }
  const clubId = tournament.club_id
  const slots: Array<DemoTournamentTeam | null> = [...teams]
  if (n % 2 === 1) slots.push(null)
  const totalSlots = slots.length
  const rounds = totalSlots - 1
  const half = totalSlots / 2
  const createdAt = todayISO()

  for (let round = 1; round <= rounds; round++) {
    let matchOrder = (db.clubTournamentMatches ?? [])
      .filter((m) => m.club_id === clubId && m.tournament_id === tournament.id && m.round_number === round)
      .reduce((max, m) => Math.max(max, m.match_order), 0)

    for (let i = 0; i < half; i++) {
      let teamA = slots[i]
      let teamB = slots[totalSlots - 1 - i]
      if (teamA && teamB) {
        if (round % 2 === 0 && i === 0) {
          teamA = slots[totalSlots - 1]
          teamB = slots[0]
        }
        const aArr = teamArrays(teamA!)
        const bArr = teamArrays(teamB!)
        matchOrder += 1
        db.clubTournamentMatches!.push({
          id: uid('tmatch'),
          club_id: clubId,
          tournament_id: tournament.id,
          round_number: round,
          match_order: matchOrder,
          stage,
          pool_label: poolLabel,
          court_id: null,
          team_a_id: teamA!.id,
          team_b_id: teamB!.id,
          team_a_player_ids: aArr.memberIds,
          team_b_player_ids: bArr.memberIds,
          team_a_entry_ids: aArr.entryIds,
          team_b_entry_ids: bArr.entryIds,
          status: 'ready',
          winner_side: null,
          score_a: null,
          score_b: null,
          set_scores: null,
          is_walkover: false,
          match_meta: {},
          next_match_id: null,
          next_match_side: null,
          loser_next_match_id: null,
          loser_next_match_side: null,
          club_match_id: null,
          recorded_by: null,
          completed_at: null,
          created_at: createdAt,
        })
      }
    }

    const rotated: Array<DemoTournamentTeam | null> = [slots[0], slots[totalSlots - 1], ...slots.slice(1, totalSlots - 1)]
    slots.splice(0, slots.length, ...rotated)
  }
}

function buildPoolsDrawInDb(db: DemoDB, tournament: DemoTournament, teams: DemoTournamentTeam[]) {
  const clubId = tournament.club_id
  const teamCount = teams.length
  const poolCount = tournament.pool_count ?? (teamCount >= 20 ? 8 : teamCount >= 10 ? 4 : 2)
  if (poolCount < 2 || poolCount > 8) throw new Error('Choose between 2 and 8 pools')
  if (teamCount < poolCount * 2) {
    throw new Error(`Need at least ${poolCount * 2} teams for ${poolCount} pools`)
  }
  const labels = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
  for (const t of db.clubTournamentTeams ?? []) {
    if (t.club_id === clubId && t.tournament_id === tournament.id) t.pool_label = null
  }
  const groups = new Map<string, DemoTournamentTeam[]>()
  for (let i = 0; i < teamCount; i++) {
    const row = Math.floor(i / poolCount)
    const col = i % poolCount
    const poolIdx = row % 2 === 0 ? col : poolCount - 1 - col
    const label = labels[poolIdx]
    teams[i].pool_label = label
    const list = groups.get(label) ?? []
    list.push(teams[i])
    groups.set(label, list)
  }
  for (let i = 0; i < poolCount; i++) {
    const label = labels[i]
    const group = groups.get(label) ?? []
    if (group.length >= 2) {
      buildRoundRobinMatchesInDb(db, tournament, group, 'pool', label)
    }
  }
}

function buildSwissRoundInDb(db: DemoDB, tournament: DemoTournament, roundNumber: number) {
  const clubId = tournament.club_id
  const matches = (db.clubTournamentMatches ?? []).filter(
    (m) => m.club_id === clubId && m.tournament_id === tournament.id && m.status !== 'voided',
  )
  const teams = (db.clubTournamentTeams ?? []).filter(
    (t) => t.club_id === clubId && t.tournament_id === tournament.id && !t.is_withdrawn,
  )
  const teamById = new Map(teams.map((t) => [t.id, t]))

  let ordered: DemoTournamentTeam[]
  if (roundNumber === 1) {
    ordered = teams.slice().sort((a, b) => a.seed - b.seed)
  } else {
    ordered = computeTeamStandings(db, tournament, null)
      .filter((r) => !r.is_withdrawn)
      .map((r) => teamById.get(r.team_id))
      .filter((t): t is DemoTournamentTeam => Boolean(t))
  }

  if (ordered.length < 2) throw new Error('Swiss rounds require at least 2 active teams')

  let byeTeam: DemoTournamentTeam | null = null
  let pool = ordered
  if (ordered.length % 2 === 1) {
    for (let i = ordered.length - 1; i >= 0; i--) {
      const hadBye = matches.some((m) => m.status === 'bye' && m.team_a_id === ordered[i].id)
      if (!hadBye) {
        byeTeam = ordered[i]
        break
      }
    }
    if (!byeTeam) byeTeam = ordered[ordered.length - 1]
    pool = ordered.filter((t) => t.id !== byeTeam!.id)
  }

  const createdAt = todayISO()
  let matchOrder = 0
  if (roundNumber === 1) {
    const half = pool.length / 2
    for (let i = 0; i < half; i++) {
      const teamA = pool[i]
      const teamB = pool[half + i]
      const aArr = teamArrays(teamA)
      const bArr = teamArrays(teamB)
      matchOrder += 1
      db.clubTournamentMatches!.push({
        id: uid('tmatch'),
        club_id: clubId,
        tournament_id: tournament.id,
        round_number: roundNumber,
        match_order: matchOrder,
        stage: 'swiss',
        pool_label: null,
        court_id: null,
        team_a_id: teamA.id,
        team_b_id: teamB.id,
        team_a_player_ids: aArr.memberIds,
        team_b_player_ids: bArr.memberIds,
        team_a_entry_ids: aArr.entryIds,
        team_b_entry_ids: bArr.entryIds,
        status: 'ready',
        winner_side: null,
        score_a: null,
        score_b: null,
        set_scores: null,
        is_walkover: false,
        match_meta: {},
        next_match_id: null,
        next_match_side: null,
        loser_next_match_id: null,
        loser_next_match_side: null,
        club_match_id: null,
        recorded_by: null,
        completed_at: null,
        created_at: createdAt,
      })
    }
  } else {
    const used = new Array<boolean>(pool.length).fill(false)
    const havePlayed = (id1: string, id2: string) =>
      matches.some(
        (m) =>
          (m.team_a_id === id1 && m.team_b_id === id2)
          || (m.team_a_id === id2 && m.team_b_id === id1),
      )

    for (let i = 0; i < pool.length; i++) {
      if (used[i]) continue
      used[i] = true
      let partnerIdx = -1
      for (let j = i + 1; j < pool.length; j++) {
        if (!used[j] && !havePlayed(pool[i].id, pool[j].id)) {
          partnerIdx = j
          break
        }
      }
      if (partnerIdx === -1) {
        for (let j = i + 1; j < pool.length; j++) {
          if (!used[j]) {
            partnerIdx = j
            break
          }
        }
      }
      used[partnerIdx] = true
      const teamA = pool[i]
      const teamB = pool[partnerIdx]
      const aArr = teamArrays(teamA)
      const bArr = teamArrays(teamB)
      matchOrder += 1
      db.clubTournamentMatches!.push({
        id: uid('tmatch'),
        club_id: clubId,
        tournament_id: tournament.id,
        round_number: roundNumber,
        match_order: matchOrder,
        stage: 'swiss',
        pool_label: null,
        court_id: null,
        team_a_id: teamA.id,
        team_b_id: teamB.id,
        team_a_player_ids: aArr.memberIds,
        team_b_player_ids: bArr.memberIds,
        team_a_entry_ids: aArr.entryIds,
        team_b_entry_ids: bArr.entryIds,
        status: 'ready',
        winner_side: null,
        score_a: null,
        score_b: null,
        set_scores: null,
        is_walkover: false,
        match_meta: {},
        next_match_id: null,
        next_match_side: null,
        loser_next_match_id: null,
        loser_next_match_side: null,
        club_match_id: null,
        recorded_by: null,
        completed_at: null,
        created_at: createdAt,
      })
    }
  }

  if (byeTeam) {
    const aArr = teamArrays(byeTeam)
    matchOrder += 1
    db.clubTournamentMatches!.push({
      id: uid('tmatch'),
      club_id: clubId,
      tournament_id: tournament.id,
      round_number: roundNumber,
      match_order: matchOrder,
      stage: 'swiss',
      pool_label: null,
      court_id: null,
      team_a_id: byeTeam.id,
      team_b_id: null,
      team_a_player_ids: aArr.memberIds,
      team_b_player_ids: [],
      team_a_entry_ids: aArr.entryIds,
      team_b_entry_ids: [],
      status: 'bye',
      winner_side: 'a',
      score_a: null,
      score_b: null,
      set_scores: null,
      is_walkover: false,
      match_meta: {},
      next_match_id: null,
      next_match_side: null,
      loser_next_match_id: null,
      loser_next_match_side: null,
      club_match_id: null,
      recorded_by: null,
      completed_at: createdAt,
      created_at: createdAt,
    })
  }
}

function buildBracketDrawInDb(db: DemoDB, tournament: DemoTournament) {
  if (tournament.format === 'random_queue' || tournament.format === 'king_of_the_court') {
    throw new Error('Bracket draws apply only to structured formats')
  }
  if (tournament.status !== 'setup') {
    throw new Error('Teams can only be randomized before the tournament starts')
  }
  ensureTournamentEntriesMigrated(db)
  const clubId = tournament.club_id
  db.clubTournamentMatches = (db.clubTournamentMatches ?? []).filter(
    (m) => !(m.club_id === clubId && m.tournament_id === tournament.id),
  )

  const teams = ensureTeamsForDrawInDb(db, tournament)

  if (tournament.format === 'single_elimination') {
    buildSingleElimStageInDb(db, tournament, teams, 1, 'main', Boolean(tournament.has_third_place))
  } else if (tournament.format === 'double_elimination') {
    buildDoubleElimDrawInDb(db, tournament, teams)
  } else if (tournament.format === 'round_robin') {
    buildRoundRobinMatchesInDb(db, tournament, teams, 'round_robin', null)
  } else if (tournament.format === 'pools_knockout') {
    buildPoolsDrawInDb(db, tournament, teams)
  } else if (tournament.format === 'swiss') {
    buildSwissRoundInDb(db, tournament, 1)
  }
}

function samePartnerCount(matches: DemoTournamentMatch[], e1: string, e2: string): number {
  let count = 0
  for (const m of matches) {
    if (m.status === 'voided') continue
    const a = m.team_a_entry_ids ?? []
    const b = m.team_b_entry_ids ?? []
    if (a.includes(e1) && a.includes(e2)) count += 1
    if (b.includes(e1) && b.includes(e2)) count += 1
  }
  return count
}

function drawNextQueueMatchInDb(db: DemoDB, tournament: DemoTournament, requestedCourtId: string | null) {
  if (tournament.format !== 'random_queue' && tournament.format !== 'king_of_the_court') {
    throw new Error('Random match draws are only available for queue mixer or King of the Court tournaments')
  }
  if (tournament.status !== 'live') {
    throw new Error('Start the tournament before drawing queue matches')
  }
  ensureTournamentEntriesMigrated(db)
  const clubId = tournament.club_id
  const allMatches = (db.clubTournamentMatches ?? []).filter(
    (m) => m.club_id === clubId && m.tournament_id === tournament.id,
  )
  if (allMatches.length >= 300) {
    throw new Error('This tournament has reached its limit of 300 matches')
  }

  let courtId = requestedCourtId
  if (courtId) {
    const court = db.courts.find((c) => c.id === courtId && c.club_id === clubId)
    if (!court) throw new Error('Court not found in this club')
    if (tournament.venue_id && court.venue_id !== tournament.venue_id) {
      throw new Error('Court belongs to another venue')
    }
    assertCourtCanTake(db, clubId, courtId, null, 'ready')
  } else {
    const busyCourts = new Set(
      (db.clubTournamentMatches ?? [])
        .filter((m) => m.club_id === clubId && (m.status === 'ready' || m.status === 'playing') && m.court_id)
        .map((m) => m.court_id!),
    )
    const freeCourt = db.courts
      .filter(
        (c) =>
          c.club_id === clubId
          && c.status !== 'maintenance'
          && (!tournament.venue_id || c.venue_id === tournament.venue_id)
          && !busyCourts.has(c.id),
      )
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))[0]
    courtId = freeCourt?.id ?? null
  }

  const allEntries = (db.clubTournamentEntries ?? []).filter(
    (e) => e.club_id === clubId && e.tournament_id === tournament.id,
  )
  const entryById = new Map(allEntries.map((e) => [e.id, e]))

  const activeEntries = new Set<string>()
  const completedCount = new Map<string, number>()
  for (const m of allMatches) {
    if (m.status === 'ready' || m.status === 'playing') {
      for (const id of m.team_a_entry_ids ?? []) activeEntries.add(id)
      for (const id of m.team_b_entry_ids ?? []) activeEntries.add(id)
    } else if (m.status === 'completed') {
      for (const id of [...(m.team_a_entry_ids ?? []), ...(m.team_b_entry_ids ?? [])]) {
        completedCount.set(id, (completedCount.get(id) ?? 0) + 1)
      }
    }
  }

  let teamAEntries: string[] = []
  let teamBEntries: string[] = []
  let kingStreak = 0

  if (tournament.format === 'king_of_the_court') {
    const prev = allMatches
      .filter((m) => m.status === 'completed' && (courtId == null || m.court_id === courtId))
      .slice()
      .sort((a, b) =>
        (b.completed_at ?? b.created_at).localeCompare(a.completed_at ?? a.created_at)
        || b.match_order - a.match_order,
      )[0]

    if (prev) {
      const winners = prev.winner_side === 'a' ? (prev.team_a_entry_ids ?? []) : (prev.team_b_entry_ids ?? [])
      const losers = prev.winner_side === 'a' ? (prev.team_b_entry_ids ?? []) : (prev.team_a_entry_ids ?? [])
      const nextStreak = prev.winner_side === 'a'
        ? Number((prev.match_meta as { king_streak?: unknown } | undefined)?.king_streak ?? 0) + 1
        : 1
      const cap = tournament.kotc_win_streak_cap ?? 999
      const winnersOk =
        winners.length === tournament.team_size
        && nextStreak < cap
        && winners.every((id) => entryById.get(id)?.is_active && !activeEntries.has(id))

      if (winnersOk) {
        const loserSet = new Set(losers)
        const winnerSet = new Set(winners)
        const challengers = allEntries
          .filter((e) => e.is_active && !winnerSet.has(e.id) && !activeEntries.has(e.id))
          .map((e) => ({
            entryId: e.id,
            wasLoser: loserSet.has(e.id) ? 1 : 0,
            games: completedCount.get(e.id) ?? 0,
            tie: Math.random(),
          }))
          .sort((a, b) => a.wasLoser - b.wasLoser || a.games - b.games || a.tie - b.tie)

        if (challengers.length < tournament.team_size) {
          throw new Error('Not enough free players for another match right now. Finish a current game or add more players.')
        }
        teamAEntries = winners
        teamBEntries = challengers.slice(0, tournament.team_size).map((c) => c.entryId)
        kingStreak = nextStreak
      }
    }
  }

  if (teamAEntries.length === 0) {
    const freeEntries = allEntries
      .filter((e) => e.is_active && !activeEntries.has(e.id))
      .map((e) => ({
        entryId: e.id,
        games: completedCount.get(e.id) ?? 0,
        tie: Math.random(),
      }))
      .sort((a, b) => a.games - b.games || a.tie - b.tie)

    const needed = tournament.team_size * 2
    if (freeEntries.length < needed) {
      throw new Error('Not enough free players for another match right now. Finish a current game or add more players.')
    }
    const picked = freeEntries.slice(0, needed).map((p) => p.entryId)
    if (tournament.team_size === 1) {
      teamAEntries = [picked[0]]
      teamBEntries = [picked[1]]
    } else {
      const options = [
        {
          a: [picked[0], picked[1]],
          b: [picked[2], picked[3]],
          repeats: samePartnerCount(allMatches, picked[0], picked[1]) + samePartnerCount(allMatches, picked[2], picked[3]),
          tie: Math.random(),
        },
        {
          a: [picked[0], picked[2]],
          b: [picked[1], picked[3]],
          repeats: samePartnerCount(allMatches, picked[0], picked[2]) + samePartnerCount(allMatches, picked[1], picked[3]),
          tie: Math.random(),
        },
        {
          a: [picked[0], picked[3]],
          b: [picked[1], picked[2]],
          repeats: samePartnerCount(allMatches, picked[0], picked[3]) + samePartnerCount(allMatches, picked[1], picked[2]),
          tie: Math.random(),
        },
      ].sort((x, y) => x.repeats - y.repeats || x.tie - y.tie)
      teamAEntries = options[0].a
      teamBEntries = options[0].b
    }
  }

  const teamAPlayers = teamAEntries
    .map((id) => entryById.get(id)?.member_id)
    .filter((id): id is string => Boolean(id))
  const teamBPlayers = teamBEntries
    .map((id) => entryById.get(id)?.member_id)
    .filter((id): id is string => Boolean(id))

  const nextOrder = allMatches.reduce((max, m) => Math.max(max, m.match_order), 0) + 1
  db.clubTournamentMatches = db.clubTournamentMatches ?? []
  db.clubTournamentMatches.push({
    id: uid('tmatch'),
    club_id: clubId,
    tournament_id: tournament.id,
    round_number: 1,
    match_order: nextOrder,
    stage: tournament.format === 'king_of_the_court' ? 'kotc' : 'queue',
    pool_label: null,
    court_id: courtId,
    team_a_id: null,
    team_b_id: null,
    team_a_player_ids: teamAPlayers,
    team_b_player_ids: teamBPlayers,
    team_a_entry_ids: teamAEntries,
    team_b_entry_ids: teamBEntries,
    status: 'ready',
    winner_side: null,
    score_a: null,
    score_b: null,
    set_scores: null,
    is_walkover: false,
    match_meta: tournament.format === 'king_of_the_court' ? { king_streak: kingStreak } : {},
    next_match_id: null,
    next_match_side: null,
    loser_next_match_id: null,
    loser_next_match_side: null,
    club_match_id: null,
    recorded_by: null,
    completed_at: null,
    created_at: todayISO(),
  })
}

function validateClubPlayers(db: DemoDB, clubId: string, playerIds: string[]): string[] {
  const clean = playerIds.filter(Boolean)
  if (new Set(clean).size !== clean.length) {
    throw new Error('Each player can only be added once')
  }
  if (clean.length > 64) {
    throw new Error('A tournament can have at most 64 players')
  }
  const clubMemberIds = new Set(db.members.filter((m) => m.club_id === clubId).map((m) => m.id))
  if (clean.some((id) => !clubMemberIds.has(id))) {
    throw new Error('Every player must belong to this club')
  }
  return clean
}

/** Same rule as the court trigger: no court out of service, and no two ready or playing matches on one court. */
function assertCourtCanTake(
  db: DemoDB,
  clubId: string,
  courtId: string,
  matchId: string | null,
  matchStatus: DemoTournamentMatch['status'],
) {
  const court = db.courts.find((c) => c.id === courtId && c.club_id === clubId)
  if (court?.status === 'maintenance') throw new Error('That court is out of service')
  const active = (status: DemoTournamentMatch['status']) => status === 'ready' || status === 'playing'
  if (
    active(matchStatus)
    && (db.clubTournamentMatches ?? []).some(
      (m) => m.club_id === clubId && m.court_id === courtId && m.id !== matchId && active(m.status),
    )
  ) {
    throw new Error('That court already has a match on it')
  }
}

function buildAuthenticatedDetail(db: DemoDB, club: Club, tournament: DemoTournament): TournamentDetail {
  const userId = db.sessionUserId!
  if (isPlatformSuperadmin(db, userId) && getPlatformScopeClubId() === club.id) {
    return buildDetail(db, club, tournament, {
      myMemberId: null,
      canScore: true,
      canManage: true,
      includeAdmin: true,
    })
  }
  const role = clubRoleFor(db, userId, club.id)
  const myMember = db.members.find((m) => m.club_id === club.id && m.user_id === userId)
  const detail = buildDetail(db, club, tournament, {
    myMemberId: myMember?.id ?? null,
    canScore: canScoreTournament(db, club.id, userId, tournament.id),
    canManage: role === 'admin',
    includeAdmin: role === 'admin',
  })
  if (role === 'staff') {
    detail.registrations = sortRegistrations(
      (db.clubTournamentRegistrations ?? []).filter(
        (r) => r.club_id === club.id && r.tournament_id === tournament.id,
      ),
    ).map((r) => toRegistrationSummary(db, r))
  }
  return detail
}

function buildEventDetail(
  db: DemoDB,
  club: Club,
  event: DemoTournamentEvent,
  opts: { includeCancelled: boolean; canManage: boolean; publishedOnly?: boolean },
): TournamentEventDetail {
  const categories = buildEventCategories(db, event, opts)
  const divisions = categories.flatMap((c) => c.divisions)

  return {
    club: { id: club.id, slug: club.slug, name: club.name },
    event: buildEventSummary(db, event, opts),
    categories,
    divisions,
    can_manage: opts.canManage,
  }
}

function scoreTournamentMatchInDb(db: DemoDB, club: Club, tournament: DemoTournament, input: ScoreTournamentMatchInput) {
  if (input.winner_side !== 'a' && input.winner_side !== 'b') {
    throw new Error('Choose which team won')
  }
  if (tournament.status !== 'live') {
    throw new Error('Start the tournament before scoring matches')
  }

  ensureTournamentEntriesMigrated(db)
  const match = (db.clubTournamentMatches ?? []).find(
    (m) => m.id === input.match_id && m.tournament_id === tournament.id && m.club_id === club.id,
  )
  if (!match) throw new Error('Tournament match not found')
  if (match.status !== 'ready' && match.status !== 'playing') {
    throw new Error('This match is not ready to be scored')
  }
  const aEntries = match.team_a_entry_ids ?? []
  const bEntries = match.team_b_entry_ids ?? []
  if (aEntries.length !== tournament.team_size || bEntries.length !== tournament.team_size) {
    throw new Error('Both teams must be set before scoring')
  }

  const isWalkover = Boolean(input.is_walkover)
  let scoreA: number | null = input.score_a ?? null
  let scoreB: number | null = input.score_b ?? null
  let setScores: TournamentSetScore[] | null = input.set_scores ?? null
  const matchFormat: TournamentMatchFormat = tournament.match_format ?? 'single_game'

  if (isWalkover) {
    scoreA = null
    scoreB = null
    setScores = null
  } else if (setScores != null) {
    if (!Array.isArray(setScores)) throw new Error('Set scores must be a list of game scores')
    if (matchFormat === 'best_of_3') {
      if (setScores.length !== 2 && setScores.length !== 3) {
        throw new Error('Best-of-3 matches require 2 or 3 set scores')
      }
    } else if (setScores.length !== 1) {
      throw new Error('Single-game matches accept 1 set score')
    }
    let setsA = 0
    let setsB = 0
    for (const s of setScores) {
      if (!Number.isInteger(s.a) || !Number.isInteger(s.b) || s.a < 0 || s.a > 99 || s.b < 0 || s.b > 99 || s.a === s.b) {
        throw new Error('Set scores must be between 0 and 99 with no tie')
      }
      if (s.a > s.b) setsA += 1
      else setsB += 1
    }
    if (matchFormat === 'best_of_3') {
      if ((input.winner_side === 'a' && setsA !== 2) || (input.winner_side === 'b' && setsB !== 2)) {
        throw new Error('Winning team must win 2 sets in a Best-of-3 match')
      }
      scoreA = setsA
      scoreB = setsB
    } else {
      if ((input.winner_side === 'a' && setsA <= setsB) || (input.winner_side === 'b' && setsB <= setsA)) {
        throw new Error('Winning team score must be higher than the losing team score')
      }
      scoreA = setScores[0].a
      scoreB = setScores[0].b
    }
  } else {
    if ((scoreA == null) !== (scoreB == null)) {
      throw new Error('Enter scores for both teams, or leave both blank')
    }
    if (scoreA != null && scoreB != null) {
      if (!Number.isInteger(scoreA) || !Number.isInteger(scoreB) || scoreA < 0 || scoreA > 99 || scoreB < 0 || scoreB > 99) {
        throw new Error('Scores must be between 0 and 99')
      }
      if ((input.winner_side === 'a' && scoreA <= scoreB) || (input.winner_side === 'b' && scoreB <= scoreA)) {
        throw new Error('Winning team score must be higher than the losing team score')
      }
    }
  }

  const courtId = input.court_id === undefined ? match.court_id : input.court_id
  let courtVenueId: string | null = tournament.venue_id
  if (courtId) {
    const court = db.courts.find((c) => c.id === courtId && c.club_id === club.id)
    if (!court) throw new Error('Court not found in this club')
    if (tournament.venue_id && court.venue_id !== tournament.venue_id) {
      throw new Error('Court belongs to another venue')
    }
    courtVenueId = court.venue_id ?? tournament.venue_id
  }

  const allMatches = (db.clubTournamentMatches ?? []).filter(
    (m) => m.club_id === club.id && m.tournament_id === tournament.id && m.status !== 'voided',
  )
  const mainRounds = allMatches
    .filter((m) => (m.stage ?? 'main') === 'main' || m.stage === 'winners')
    .map((m) => m.round_number)
  const totalRounds = Math.max(1, ...(mainRounds.length > 0 ? mainRounds : allMatches.map((m) => m.round_number)))

  const now = todayISO()
  let clubMatchId: string | null = null
  if (
    tournament.counts_for_leaderboard
    && !isWalkover
    && match.team_a_player_ids.length === tournament.team_size
    && match.team_b_player_ids.length === tournament.team_size
  ) {
    const stage = (match.stage ?? 'main') as TournamentMatchStage
    const clubMatch: DemoClubMatch = {
      id: uid('match'),
      club_id: club.id,
      venue_id: courtVenueId,
      court_id: courtId,
      tournament_id: tournament.id,
      format: tournament.team_size === 1 ? 'singles' : 'doubles',
      team_a_ids: [...match.team_a_player_ids],
      team_b_ids: [...match.team_b_player_ids],
      winner_side: input.winner_side,
      score_a: scoreA,
      score_b: scoreB,
      notes: `${tournament.title} · ${roundLabel(tournament.format, stage, match.pool_label, match.round_number, totalRounds, match.match_order)}`.slice(0, 200),
      status: 'completed',
      recorded_by: db.sessionUserId,
      voided_by: null,
      voided_at: null,
      void_reason: null,
      played_at: now,
      created_at: now,
    }
    db.clubMatches = [clubMatch, ...(db.clubMatches ?? [])]
    clubMatchId = clubMatch.id
  }

  match.status = 'completed'
  match.winner_side = input.winner_side
  match.score_a = scoreA
  match.score_b = scoreB
  match.set_scores = setScores
  match.is_walkover = isWalkover
  match.court_id = courtId
  match.club_match_id = clubMatchId
  match.recorded_by = db.sessionUserId
  match.completed_at = now
  match.is_featured_on_tv = false
  match.live_updated_at = now

  const winTeamId = input.winner_side === 'a' ? match.team_a_id : match.team_b_id
  const winPlayers = input.winner_side === 'a' ? [...match.team_a_player_ids] : [...match.team_b_player_ids]
  const winEntries = input.winner_side === 'a' ? [...aEntries] : [...bEntries]
  const loseTeamId = input.winner_side === 'a' ? match.team_b_id : match.team_a_id
  const losePlayers = input.winner_side === 'a' ? [...match.team_b_player_ids] : [...match.team_a_player_ids]
  const loseEntries = input.winner_side === 'a' ? [...bEntries] : [...aEntries]

  if (match.stage === 'grand_finals') {
    const resetMatch = match.next_match_id
      ? (db.clubTournamentMatches ?? []).find((nm) => nm.id === match.next_match_id && nm.club_id === club.id)
      : undefined
    if (input.winner_side === 'a') {
      if (resetMatch) {
        resetMatch.status = 'voided'
        resetMatch.team_a_id = null
        resetMatch.team_b_id = null
        resetMatch.team_a_player_ids = []
        resetMatch.team_b_player_ids = []
        resetMatch.team_a_entry_ids = []
        resetMatch.team_b_entry_ids = []
      }
      tournament.status = 'completed'
      tournament.completed_at = now
    } else if (resetMatch) {
      resetMatch.status = 'ready'
      resetMatch.team_a_id = match.team_a_id
      resetMatch.team_b_id = match.team_b_id
      resetMatch.team_a_player_ids = [...match.team_a_player_ids]
      resetMatch.team_b_player_ids = [...match.team_b_player_ids]
      resetMatch.team_a_entry_ids = [...aEntries]
      resetMatch.team_b_entry_ids = [...bEntries]
    }
  } else if (match.next_match_id) {
    const nextMatch = (db.clubTournamentMatches ?? []).find(
      (nm) => nm.id === match.next_match_id && nm.club_id === club.id,
    )
    if (nextMatch) {
      if (match.next_match_side === 'a') {
        nextMatch.team_a_id = winTeamId
        nextMatch.team_a_player_ids = winPlayers
        nextMatch.team_a_entry_ids = winEntries
      } else {
        nextMatch.team_b_id = winTeamId
        nextMatch.team_b_player_ids = winPlayers
        nextMatch.team_b_entry_ids = winEntries
      }
      if (nextMatch.team_a_id && nextMatch.team_b_id) {
        nextMatch.status = 'ready'
      }
    }
  }

  if (match.loser_next_match_id) {
    const loserNext = (db.clubTournamentMatches ?? []).find(
      (lm) => lm.id === match.loser_next_match_id && lm.club_id === club.id,
    )
    if (loserNext) {
      if (match.loser_next_match_side === 'a') {
        loserNext.team_a_id = loseTeamId
        loserNext.team_a_player_ids = losePlayers
        loserNext.team_a_entry_ids = loseEntries
      } else {
        loserNext.team_b_id = loseTeamId
        loserNext.team_b_player_ids = losePlayers
        loserNext.team_b_entry_ids = loseEntries
      }
      if (loserNext.team_a_id && loserNext.team_b_id) {
        loserNext.status = 'ready'
      }
    }
  }

  if (tournament.format === 'double_elimination') {
    propagateDoubleElimByesInDb(db, club.id, tournament.id)
  }

  const remaining = (db.clubTournamentMatches ?? []).filter(
    (m) => m.club_id === club.id && m.tournament_id === tournament.id,
  )
  if (tournament.format === 'single_elimination' || tournament.format === 'pools_knockout') {
    const knockoutMatches = remaining.filter((m) => (m.stage ?? 'main') === 'main' || m.stage === 'third_place')
    if (
      (match.stage === 'main' || match.stage === 'third_place' || !match.stage)
      && knockoutMatches.length > 0
      && !knockoutMatches.some((m) => m.status === 'pending' || m.status === 'ready' || m.status === 'playing')
    ) {
      tournament.status = 'completed'
      tournament.completed_at = now
    }
  } else if (tournament.format === 'double_elimination' && match.stage === 'grand_finals_reset') {
    tournament.status = 'completed'
    tournament.completed_at = now
  } else if (tournament.format === 'round_robin') {
    if (!remaining.some((m) => m.status === 'pending' || m.status === 'ready' || m.status === 'playing')) {
      tournament.status = 'completed'
      tournament.completed_at = now
    }
  } else if (tournament.format === 'swiss') {
    const maxRound = remaining
      .filter((m) => m.status !== 'voided')
      .reduce((max, m) => Math.max(max, m.round_number), 0)
    const targetRounds = tournament.swiss_rounds ?? 3
    if (
      maxRound >= targetRounds
      && !remaining.some((m) => m.status === 'pending' || m.status === 'ready' || m.status === 'playing')
    ) {
      tournament.status = 'completed'
      tournament.completed_at = now
    }
  }

  refreshEventStatusInDb(db, club.id, tournament.event_id)
}

function validateDivisionFields(input: {
  format: TournamentFormat
  team_size: number
  team_mode?: TournamentTeamMode
  match_format?: TournamentMatchFormat
  pool_count?: number | null
  qualifiers_per_pool?: number | null
  swiss_rounds?: number | null
  kotc_win_streak_cap?: number | null
}) {
  if (!VALID_FORMATS.includes(input.format)) {
    throw new Error('Choose a valid tournament format')
  }
  if (input.team_size !== 1 && input.team_size !== 2) {
    throw new Error('Choose singles or doubles')
  }
  if (input.team_mode && input.team_mode !== 'fixed' && input.team_mode !== 'random_pairs') {
    throw new Error('Choose fixed teams or random pairs')
  }
  if (input.match_format && input.match_format !== 'single_game' && input.match_format !== 'best_of_3') {
    throw new Error('Choose 1-game or Best-of-3 match scoring')
  }
  if (input.pool_count != null && (input.pool_count < 2 || input.pool_count > 8)) {
    throw new Error('Pools must be between 2 and 8')
  }
  if (input.qualifiers_per_pool != null && (input.qualifiers_per_pool < 1 || input.qualifiers_per_pool > 4)) {
    throw new Error('Qualifiers per pool must be between 1 and 4')
  }
  if (input.swiss_rounds != null && (input.swiss_rounds < 1 || input.swiss_rounds > 10)) {
    throw new Error('Swiss rounds must be between 1 and 10')
  }
  if (input.kotc_win_streak_cap != null && (input.kotc_win_streak_cap < 1 || input.kotc_win_streak_cap > 20)) {
    throw new Error('King of the Court streak cap must be between 1 and 20')
  }
}

export const tournamentOperations = {
  /** Every active club's tournaments (not cancelled), each with its club, like list_public_tournaments. */
  listPublicTournaments(status: PublicTournamentFilter = null, limit = 30): PublicTournamentSummary[] {
    const db = load()
    const wanted = status ? String(status).trim().toLowerCase() : null
    if (wanted && !['live', 'setup', 'completed'].includes(wanted)) {
      throw Object.assign(new Error('Unknown tournament status'), { code: '22023' })
    }
    const max = clampLimit(limit, 30, 60)
    return (db.clubTournaments ?? [])
      .filter((t) => t.status !== 'cancelled' && (t.is_published ?? true) && (!wanted || t.status === wanted))
      .map((t) => {
        const club = db.clubs.find((c) => c.id === t.club_id)
        const open = club ? activePublicClubBySlug(db, club.slug) : undefined
        if (club && isClubHidden(db, club.id)) return null
        return open ? { tournament: t, club: open } : null
      })
      .filter((row): row is { tournament: DemoTournament; club: Club } => row !== null)
      .sort((a, b) =>
        STATUS_ORDER[a.tournament.status] - STATUS_ORDER[b.tournament.status]
        || b.tournament.created_at.localeCompare(a.tournament.created_at)
        || b.tournament.id.localeCompare(a.tournament.id),
      )
      .slice(0, max)
      .map(({ tournament, club }) => ({
        ...buildSummary(db, tournament),
        club: {
          slug: club.slug,
          name: club.name,
          city: db.clubAccounts.find((row) => row.club_id === club.id)?.city ?? null,
        },
      }))
  },

  listPublicClubTournaments(slug: string, limit = 20): TournamentSummary[] | null {
    const db = load()
    const club = activePublicClubBySlug(db, slug)
    if (!club) return null
    const max = clampLimit(limit, 20, 50)
    return (db.clubTournaments ?? [])
      .filter((t) => t.club_id === club.id && t.status !== 'cancelled' && (t.is_published ?? true))
      .slice()
      .sort((a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
        || b.created_at.localeCompare(a.created_at)
        || b.id.localeCompare(a.id),
      )
      .slice(0, max)
      .map((t) => buildSummary(db, t))
  },

  publicTournament(slug: string, tournamentId: string): TournamentDetail | null {
    const db = load()
    const club = activePublicClubBySlug(db, slug)
    if (!club || !tournamentId) return null
    const tournament = (db.clubTournaments ?? []).find(
      (t) => t.id === tournamentId && t.club_id === club.id && t.status !== 'cancelled' && (t.is_published ?? true),
    )
    if (!tournament) return null
    if (sweepTournamentRegistrations(db, tournament)) save(db)
    const myMember = db.sessionUserId && !isPlatformSuperadmin(db, db.sessionUserId)
      ? db.members.find((m) => m.club_id === club.id && m.user_id === db.sessionUserId)
      : undefined
    return buildDetail(db, club, tournament, {
      myMemberId: myMember?.id ?? null,
      canScore: false,
      canManage: false,
      includeAdmin: false,
      publishedOnly: true,
    })
  },

  listPublicTournamentEvents(status: PublicTournamentFilter = null, limit = 30): PublicTournamentEventSummary[] {
    const db = load()
    const wanted = status ? String(status).trim().toLowerCase() : null
    if (wanted && !['live', 'setup', 'completed'].includes(wanted)) {
      throw Object.assign(new Error('Unknown event status'), { code: '22023' })
    }
    const max = clampLimit(limit, 30, 60)
    return (db.clubTournamentEvents ?? [])
      .filter((e) => e.status !== 'cancelled' && (!wanted || e.status === wanted))
      .map((e) => {
        const club = db.clubs.find((c) => c.id === e.club_id)
        const open = club ? activePublicClubBySlug(db, club.slug) : undefined
        if (club && isClubHidden(db, club.id)) return null
        const hasPubDiv = (db.clubTournaments ?? []).some(
          (t) => t.club_id === e.club_id && t.event_id === e.id && t.status !== 'cancelled' && (t.is_published ?? true),
        )
        return open && hasPubDiv ? { event: e, club: open } : null
      })
      .filter((row): row is { event: DemoTournamentEvent; club: Club } => row !== null)
      .sort((a, b) =>
        STATUS_ORDER[a.event.status] - STATUS_ORDER[b.event.status]
        || (a.event.scheduled_at ?? '9999').localeCompare(b.event.scheduled_at ?? '9999')
        || b.event.created_at.localeCompare(a.event.created_at),
      )
      .slice(0, max)
      .map(({ event, club }) => {
        const categories = buildEventCategories(db, event, { includeCancelled: false, publishedOnly: true })
        return {
          ...buildEventSummary(db, event, { publishedOnly: true }),
          categories,
          divisions: categories.flatMap((c) => c.divisions),
          club: {
            slug: club.slug,
            name: club.name,
            city: db.clubAccounts.find((row) => row.club_id === club.id)?.city ?? null,
          },
        }
      })
  },

  listPublicClubTournamentEvents(slug: string, limit = 20): TournamentEventSummary[] | null {
    const db = load()
    const club = activePublicClubBySlug(db, slug)
    if (!club) return null
    const max = clampLimit(limit, 20, 50)
    return (db.clubTournamentEvents ?? [])
      .filter((e) => e.club_id === club.id && e.status !== 'cancelled'
        && (db.clubTournaments ?? []).some(
          (t) => t.club_id === e.club_id && t.event_id === e.id && t.status !== 'cancelled' && (t.is_published ?? true),
        ))
      .slice()
      .sort((a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
        || (a.scheduled_at ?? '9999').localeCompare(b.scheduled_at ?? '9999')
        || b.created_at.localeCompare(a.created_at),
      )
      .slice(0, max)
      .map((event) => {
        const categories = buildEventCategories(db, event, { includeCancelled: false, publishedOnly: true })
        return {
          ...buildEventSummary(db, event, { publishedOnly: true }),
          categories,
          divisions: categories.flatMap((c) => c.divisions),
        }
      })
  },

  publicTournamentEvent(slug: string, eventId: string): TournamentEventDetail | null {
    const db = load()
    const club = activePublicClubBySlug(db, slug)
    if (!club || !eventId) return null
    const event = (db.clubTournamentEvents ?? []).find(
      (e) => e.id === eventId && e.club_id === club.id && e.status !== 'cancelled',
    )
    if (!event) return null
    const detail = buildEventDetail(db, club, event, { includeCancelled: false, canManage: false, publishedOnly: true })
    if (detail.divisions.length === 0) return null
    return detail
  },

  listClubTournaments(limit = 50): TournamentSummary[] {
    const db = load()
    const { club, isAdminView } = resolveTournamentViewer(db)
    const max = clampLimit(limit, 50, 100)
    return (db.clubTournaments ?? [])
      .filter((t) => t.club_id === club.id && (isAdminView || t.status !== 'cancelled'))
      .slice()
      .sort((a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
        || b.created_at.localeCompare(a.created_at)
        || b.id.localeCompare(a.id),
      )
      .slice(0, max)
      .map((t) => buildSummary(db, t))
  },

  clubTournament(tournamentId: string): TournamentDetail {
    const db = load()
    const { club } = resolveTournamentViewer(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (sweepTournamentRegistrations(db, tournament)) save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  listClubTournamentEvents(limit = 50): TournamentEventSummary[] {
    const db = load()
    const { club, isAdminView } = resolveTournamentViewer(db)
    const max = clampLimit(limit, 50, 100)
    return (db.clubTournamentEvents ?? [])
      .filter((e) => e.club_id === club.id && (isAdminView || e.status !== 'cancelled'))
      .slice()
      .sort((a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
        || (a.scheduled_at ?? '9999').localeCompare(b.scheduled_at ?? '9999')
        || b.created_at.localeCompare(a.created_at),
      )
      .slice(0, max)
      .map((event) => {
        const categories = buildEventCategories(db, event, { includeCancelled: isAdminView, publishedOnly: false })
        return {
          ...buildEventSummary(db, event),
          categories,
          divisions: categories.flatMap((c) => c.divisions),
        }
      })
  },

  clubTournamentEvent(eventId: string): TournamentEventDetail {
    const db = load()
    const { club, isAdminView } = resolveTournamentViewer(db)
    const event = (db.clubTournamentEvents ?? []).find((e) => e.id === eventId && e.club_id === club.id)
    if (!event) throw new Error('Tournament event not found')
    return buildEventDetail(db, club, event, {
      includeCancelled: isAdminView,
      canManage: isAdminView,
    })
  },

  createTournament(input: CreateTournamentInput): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db)
    const title = tidyText(input.title)
    if (!title || title.length > 120) {
      throw new Error('Enter a tournament title (up to 120 characters)')
    }
    validateDivisionFields(input)
    const notes = tidyText(input.notes) || null
    if (notes && notes.length > 240) throw new Error('Notes are limited to 240 characters')
    const venueId = input.venue_id ?? null
    if (venueId && !db.venues.some((v) => v.id === venueId && v.club_id === club.id)) {
      throw new Error('Venue not found in this club')
    }
    const playerIds = validateClubPlayers(db, club.id, input.player_ids ?? [])

    ensureTournamentEntriesMigrated(db)
    const now = todayISO()
    const tournament: DemoTournament = {
      id: uid('tour'),
      club_id: club.id,
      event_id: null,
      division_label: null,
      division_order: 1,
      venue_id: venueId,
      title,
      format: input.format,
      team_size: input.team_size,
      team_mode: input.team_mode ?? 'random_pairs',
      match_format: input.match_format ?? 'single_game',
      pool_count: input.pool_count ?? null,
      qualifiers_per_pool: input.qualifiers_per_pool ?? null,
      has_third_place: Boolean(input.has_third_place),
      swiss_rounds: input.swiss_rounds ?? null,
      kotc_win_streak_cap: input.kotc_win_streak_cap ?? null,
      status: 'setup',
      counts_for_leaderboard: input.counts_for_leaderboard ?? true,
      scheduled_at: input.scheduled_at ?? null,
      notes,
      created_by: db.sessionUserId,
      started_at: null,
      completed_at: null,
      created_at: now,
    }
    db.clubTournaments = [tournament, ...(db.clubTournaments ?? [])]
    db.clubTournamentPlayers = db.clubTournamentPlayers ?? []
    db.clubTournamentEntries = db.clubTournamentEntries ?? []
    playerIds.forEach((memberId, index) => {
      db.clubTournamentPlayers!.push({
        club_id: club.id,
        tournament_id: tournament.id,
        member_id: memberId,
        seed_order: index + 1,
        created_at: now,
      })
      db.clubTournamentEntries!.push({
        id: uid('tentry'),
        club_id: club.id,
        tournament_id: tournament.id,
        member_id: memberId,
        guest_name: null,
        seed_order: index + 1,
        is_active: true,
        created_at: now,
      })
    })
    auditIfSuperadmin(db, 'tournament.create', club.id, { tournament_id: tournament.id, title })
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  createTournamentEvent(input: CreateTournamentEventInput): TournamentEventDetail {
    const db = load()
    const club = requireClubAdmin(db)
    const title = tidyText(input.title)
    if (!title || title.length > 120) {
      throw new Error('Enter an event title (up to 120 characters)')
    }
    const notes = tidyText(input.notes) || null
    if (notes && notes.length > 240) throw new Error('Notes are limited to 240 characters')
    const venueId = input.venue_id ?? null
    if (venueId && !db.venues.some((v) => v.id === venueId && v.club_id === club.id)) {
      throw new Error('Venue not found in this club')
    }
    if (!Array.isArray(input.divisions) || input.divisions.length < 1 || input.divisions.length > 30) {
      throw new Error('Add between 1 and 30 divisions to create an event')
    }

    ensureTournamentEntriesMigrated(db)
    const now = todayISO()
    const event: DemoTournamentEvent = {
      id: uid('tevent'),
      club_id: club.id,
      venue_id: venueId,
      title,
      scheduled_at: input.scheduled_at ?? null,
      notes,
      status: 'setup',
      created_by: db.sessionUserId,
      created_at: now,
      updated_at: now,
    }
    db.clubTournamentEvents = [event, ...(db.clubTournamentEvents ?? [])]
    db.clubTournaments = db.clubTournaments ?? []

    input.divisions.forEach((div: CreateTournamentEventDivisionInput, idx: number) => {
      const label = tidyText(div.division_label)
      if (!label || label.length > 80) throw new Error('Division name must be 1 to 80 characters')
      validateDivisionFields({
        format: div.format,
        team_size: div.team_size,
        team_mode: div.team_mode ?? 'fixed',
        match_format: div.match_format ?? 'single_game',
        pool_count: div.pool_count,
        qualifiers_per_pool: div.qualifiers_per_pool,
        swiss_rounds: div.swiss_rounds,
        kotc_win_streak_cap: div.kotc_win_streak_cap,
      })
      const divNotes = tidyText(div.notes) || notes
      const feeMode: TournamentFeeMode = div.fee_mode ?? 'free'
      if (!['free', 'per_player', 'per_team'].includes(feeMode)) {
        throw new Error('Choose Free, Per player, or Per team entry fee')
      }
      const entryFee = feeMode === 'free' ? 0 : Number(div.entry_fee_php ?? 0)
      if (feeMode !== 'free' && (!Number.isFinite(entryFee) || entryFee <= 0 || entryFee > 100000)) {
        throw new Error('Entry fee must be between 1 and 100,000 PHP')
      }
      if (div.max_entries != null && (div.max_entries < 2 || div.max_entries > 64)) {
        throw new Error('Division cap must be between 2 and 64')
      }
      const cat = ensureDemoCategory(db, club.id, event.id, div.category_name, div.category_description, div.category_order)
      const displayTitle = cat.name.toLowerCase() !== 'general'
        ? `${title} — ${cat.name} · ${label}`.slice(0, 120)
        : `${title} — ${label}`.slice(0, 120)
      db.clubTournaments!.push({
        id: uid('tour'),
        club_id: club.id,
        event_id: event.id,
        category_id: cat.id,
        division_label: label,
        division_order: idx + 1,
        venue_id: venueId,
        title: displayTitle,
        format: div.format,
        team_size: div.team_size,
        team_mode: div.team_mode ?? 'fixed',
        match_format: div.match_format ?? 'single_game',
        pool_count: div.pool_count ?? null,
        qualifiers_per_pool: div.qualifiers_per_pool ?? null,
        has_third_place: Boolean(div.has_third_place),
        swiss_rounds: div.swiss_rounds ?? null,
        kotc_win_streak_cap: div.kotc_win_streak_cap ?? null,
        registration_open: Boolean(div.registration_open),
        registration_opens_at: div.registration_opens_at ?? null,
        registration_closes_at: div.registration_closes_at ?? null,
        max_entries: div.max_entries ?? null,
        entry_fee_php: entryFee,
        fee_mode: feeMode,
        waitlist_enabled: div.waitlist_enabled !== false,
        allow_free_agents: div.allow_free_agents !== false,
        is_published: div.is_published ?? true,
        eligibility: div.eligibility ?? 'everyone',
        platform_fee_php: Math.max(0, Number(div.platform_fee_php ?? 0)),
        waitlist_offer_minutes: div.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES,
        status: 'setup',
        counts_for_leaderboard: div.counts_for_leaderboard ?? true,
        scheduled_at: input.scheduled_at ?? null,
        notes: divNotes,
        created_by: db.sessionUserId,
        started_at: null,
        completed_at: null,
        created_at: now,
      })
    })

    auditIfSuperadmin(db, 'tournament.event_create', club.id, { event_id: event.id, title, divisions: input.divisions.length })
    save(db)
    return buildEventDetail(db, club, event, { includeCancelled: true, canManage: true })
  },

  updateTournamentEvent(input: UpdateTournamentEventInput): TournamentEventDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.event_update', { event_id: input.event_id })
    const event = (db.clubTournamentEvents ?? []).find((e) => e.id === input.event_id && e.club_id === club.id)
    if (!event) throw new Error('Tournament event not found')
    const title = tidyText(input.title)
    if (!title || title.length > 120) throw new Error('Enter an event title (up to 120 characters)')
    const notes = tidyText(input.notes) || null
    if (notes && notes.length > 240) throw new Error('Notes are limited to 240 characters')
    const venueId = input.venue_id ?? null
    if (venueId && !db.venues.some((v) => v.id === venueId && v.club_id === club.id)) {
      throw new Error('Venue not found in this club')
    }
    event.title = title
    event.venue_id = venueId
    event.scheduled_at = input.scheduled_at ?? null
    event.notes = notes
    event.updated_at = todayISO()
    save(db)
    return buildEventDetail(db, club, event, { includeCancelled: true, canManage: true })
  },

  addEventDivision(input: AddEventDivisionInput): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db)
    const event = (db.clubTournamentEvents ?? []).find((e) => e.id === input.event_id && e.club_id === club.id)
    if (!event) throw new Error('Tournament event not found')
    if (event.status === 'cancelled') throw new Error('Cannot add divisions to a cancelled event')
    const label = tidyText(input.division_label)
    if (!label || label.length > 80) throw new Error('Division name must be 1 to 80 characters')
    validateDivisionFields({
      format: input.format,
      team_size: input.team_size,
      team_mode: input.team_mode ?? 'fixed',
      match_format: input.match_format ?? 'single_game',
      pool_count: input.pool_count,
      qualifiers_per_pool: input.qualifiers_per_pool,
      swiss_rounds: input.swiss_rounds,
      kotc_win_streak_cap: input.kotc_win_streak_cap,
    })
    ensureEventCategoriesMigrated(db)
    let category: DemoTournamentCategory | undefined
    if (input.category_id) {
      category = (db.clubTournamentCategories ?? []).find(
        (c) => c.id === input.category_id && c.event_id === event.id && c.club_id === club.id,
      )
      if (!category) throw new Error('Tournament category not found in this event')
    } else if (input.category_name) {
      category = ensureDemoCategory(db, club.id, event.id, input.category_name, input.category_description, input.category_order)
    } else {
      category = (db.clubTournamentCategories ?? [])
        .filter((c) => c.club_id === club.id && c.event_id === event.id)
        .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at))[0]
        ?? ensureDemoCategory(db, club.id, event.id, 'General')
    }
    const nextOrder = (db.clubTournaments ?? [])
      .filter((t) => t.club_id === club.id && t.event_id === event.id && t.category_id === category!.id)
      .reduce((max, t) => Math.max(max, t.division_order ?? 1), 0) + 1
    const now = todayISO()
    const displayTitle = category.name.toLowerCase() !== 'general'
      ? `${event.title} — ${category.name} · ${label}`.slice(0, 120)
      : `${event.title} — ${label}`.slice(0, 120)
    const tournament: DemoTournament = {
      id: uid('tour'),
      club_id: club.id,
      event_id: event.id,
      category_id: category.id,
      division_label: label,
      division_order: nextOrder,
      venue_id: event.venue_id,
      title: displayTitle,
      format: input.format,
      team_size: input.team_size,
      team_mode: input.team_mode ?? 'fixed',
      match_format: input.match_format ?? 'single_game',
      pool_count: input.pool_count ?? null,
      qualifiers_per_pool: input.qualifiers_per_pool ?? null,
      has_third_place: Boolean(input.has_third_place),
      swiss_rounds: input.swiss_rounds ?? null,
      kotc_win_streak_cap: input.kotc_win_streak_cap ?? null,
      status: 'setup',
      counts_for_leaderboard: input.counts_for_leaderboard ?? true,
      scheduled_at: event.scheduled_at,
      notes: tidyText(input.notes) || event.notes,
      created_by: db.sessionUserId,
      started_at: null,
      completed_at: null,
      created_at: now,
    }
    db.clubTournaments = [tournament, ...(db.clubTournaments ?? [])]
    refreshEventStatusInDb(db, club.id, event.id)
    auditIfSuperadmin(db, 'tournament.division_add', club.id, { event_id: event.id, tournament_id: tournament.id, label })
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  createEventCategory(input: CreateEventCategoryInput): TournamentEventDetail {
    const db = load()
    const club = requireClubAdmin(db)
    const event = (db.clubTournamentEvents ?? []).find((e) => e.id === input.event_id && e.club_id === club.id)
    if (!event) throw new Error('Tournament event not found')
    if (event.status === 'cancelled') throw new Error('Cannot add categories to a cancelled event')
    const name = tidyText(input.name)
    if (!name || name.length > 80) throw new Error('Category name must be 1 to 80 characters')
    const description = tidyText(input.description) || null
    if (description && description.length > 200) throw new Error('Category description is limited to 200 characters')
    db.clubTournamentCategories = db.clubTournamentCategories ?? []
    if (db.clubTournamentCategories.some(
      (c) => c.club_id === club.id && c.event_id === event.id && c.name.toLowerCase() === name.toLowerCase(),
    )) {
      throw new Error('A category with that name already exists in this event')
    }
    const cat = ensureDemoCategory(db, club.id, event.id, name, description, input.sort_order)
    recordDemoTournamentAudit(db, club.id, event.id, null, 'category_created', null, { category_id: cat.id, name: cat.name })
    save(db)
    return buildEventDetail(db, club, event, { includeCancelled: true, canManage: true })
  },

  updateEventCategory(input: UpdateEventCategoryInput): TournamentEventDetail {
    const db = load()
    const club = requireClubAdmin(db)
    ensureEventCategoriesMigrated(db)
    const cat = (db.clubTournamentCategories ?? []).find((c) => c.id === input.category_id && c.club_id === club.id)
    if (!cat) throw new Error('Tournament category not found')
    const event = (db.clubTournamentEvents ?? []).find((e) => e.id === cat.event_id && e.club_id === club.id)
    if (!event) throw new Error('Tournament event not found')
    const name = input.name == null ? cat.name : tidyText(input.name)
    if (!name || name.length > 80) throw new Error('Category name must be 1 to 80 characters')
    if ((db.clubTournamentCategories ?? []).some(
      (c) => c.club_id === club.id && c.event_id === cat.event_id && c.id !== cat.id && c.name.toLowerCase() === name.toLowerCase(),
    )) {
      throw new Error('A category with that name already exists in this event')
    }
    const description = input.description === undefined ? (cat.description ?? null) : (tidyText(input.description) || null)
    if (description && description.length > 200) throw new Error('Category description is limited to 200 characters')
    const sortOrder = input.sort_order ?? cat.sort_order
    if (sortOrder < 1) throw new Error('Category sort order must be at least 1')
    cat.name = name
    cat.description = description
    cat.sort_order = sortOrder
    cat.updated_at = todayISO()
    recordDemoTournamentAudit(db, club.id, event.id, null, 'category_updated', null, { category_id: cat.id, name, sort_order: sortOrder })
    save(db)
    return buildEventDetail(db, club, event, { includeCancelled: true, canManage: true })
  },

  deleteEventCategory(categoryId: string): TournamentEventDetail {
    const db = load()
    const club = requireClubAdmin(db)
    ensureEventCategoriesMigrated(db)
    const cat = (db.clubTournamentCategories ?? []).find((c) => c.id === categoryId && c.club_id === club.id)
    if (!cat) throw new Error('Tournament category not found')
    const event = (db.clubTournamentEvents ?? []).find((e) => e.id === cat.event_id && e.club_id === club.id)
    if (!event) throw new Error('Tournament event not found')
    const hasDivisions = (db.clubTournaments ?? []).some(
      (t) => t.club_id === club.id && t.event_id === event.id && t.category_id === cat.id,
    )
    if (hasDivisions) throw new Error('Move or remove all divisions in this category before deleting it')
    recordDemoTournamentAudit(db, club.id, event.id, null, 'category_deleted', null, { category_id: cat.id, name: cat.name })
    db.clubTournamentCategories = (db.clubTournamentCategories ?? []).filter((c) => c.id !== cat.id)
    save(db)
    return buildEventDetail(db, club, event, { includeCancelled: true, canManage: true })
  },

  updateEventDivision(input: UpdateEventDivisionInput): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db)
    ensureEventCategoriesMigrated(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === input.tournament_id && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament division not found')
    if (tournament.status === 'cancelled') throw new Error('Cannot edit a cancelled division')

    let targetCat = tournament.category_id
      ? (db.clubTournamentCategories ?? []).find((c) => c.id === tournament.category_id && c.club_id === club.id)
      : undefined
    if (input.category_id != null) {
      if (!tournament.event_id) throw new Error('Standalone tournaments cannot be assigned to an event category')
      targetCat = (db.clubTournamentCategories ?? []).find(
        (c) => c.id === input.category_id && c.event_id === tournament.event_id && c.club_id === club.id,
      )
      if (!targetCat) throw new Error('Target category not found in this event')
    }

    const nextLabel = input.division_label == null ? (tournament.division_label ?? null) : tidyText(input.division_label)
    if (input.division_label != null && (!nextLabel || nextLabel.length > 80)) {
      throw new Error('Division name must be 1 to 80 characters')
    }
    const nextFormat = input.format ?? tournament.format
    const nextTeamSize = input.team_size ?? tournament.team_size
    const nextTeamMode = input.team_mode ?? tournament.team_mode ?? 'fixed'
    const nextMatchFormat = input.match_format ?? tournament.match_format ?? 'single_game'
    const nextPools = input.pool_count === undefined ? (tournament.pool_count ?? null) : input.pool_count
    const nextQuals = input.qualifiers_per_pool === undefined ? (tournament.qualifiers_per_pool ?? null) : input.qualifiers_per_pool
    const nextThird = input.has_third_place ?? Boolean(tournament.has_third_place)
    const nextSwiss = input.swiss_rounds === undefined ? (tournament.swiss_rounds ?? null) : input.swiss_rounds
    const nextKotc = input.kotc_win_streak_cap === undefined ? (tournament.kotc_win_streak_cap ?? null) : input.kotc_win_streak_cap
    const nextOrder = input.division_order ?? (tournament.division_order ?? 1)
    if (nextOrder < 1) throw new Error('Division order must be at least 1')

    validateDivisionFields({
      format: nextFormat,
      team_size: nextTeamSize,
      team_mode: nextTeamMode,
      match_format: nextMatchFormat,
      pool_count: nextPools,
      qualifiers_per_pool: nextQuals,
      swiss_rounds: nextSwiss,
      kotc_win_streak_cap: nextKotc,
    })

    const structureChanged =
      nextFormat !== tournament.format
      || nextTeamSize !== tournament.team_size
      || nextTeamMode !== (tournament.team_mode ?? 'random_pairs')
      || nextMatchFormat !== (tournament.match_format ?? 'single_game')
      || nextPools !== (tournament.pool_count ?? null)
      || nextQuals !== (tournament.qualifiers_per_pool ?? null)
      || nextThird !== Boolean(tournament.has_third_place)
      || nextSwiss !== (tournament.swiss_rounds ?? null)
      || nextKotc !== (tournament.kotc_win_streak_cap ?? null)

    if (structureChanged && (tournament.status !== 'setup' || tournamentHasMatchResultsInDb(db, club.id, tournament.id))) {
      throw new Error('Cannot edit bracket structure once matches have started or have results. Reset the bracket with a reason first.')
    }

    const event = tournament.event_id
      ? (db.clubTournamentEvents ?? []).find((e) => e.id === tournament.event_id && e.club_id === club.id)
      : undefined

    tournament.category_id = targetCat?.id ?? tournament.category_id ?? null
    tournament.division_label = nextLabel
    tournament.division_order = nextOrder
    if (event && nextLabel) {
      tournament.title = targetCat && targetCat.name.toLowerCase() !== 'general'
        ? `${event.title} — ${targetCat.name} · ${nextLabel}`.slice(0, 120)
        : `${event.title} — ${nextLabel}`.slice(0, 120)
    }
    tournament.format = nextFormat
    tournament.team_size = nextTeamSize
    tournament.team_mode = nextTeamMode
    tournament.match_format = nextMatchFormat
    tournament.pool_count = nextPools
    tournament.qualifiers_per_pool = nextQuals
    tournament.has_third_place = nextThird
    tournament.swiss_rounds = nextSwiss
    tournament.kotc_win_streak_cap = nextKotc

    recordDemoTournamentAudit(db, club.id, tournament.event_id ?? null, tournament.id, 'structure_updated', null, {
      category_id: tournament.category_id,
      division_label: nextLabel,
      format: nextFormat,
      structure_changed: structureChanged,
    })
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  deleteEventDivision(tournamentId: string): TournamentEventDetail {
    const db = load()
    const club = requireClubAdmin(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament division not found')
    if (!tournament.event_id) throw new Error('Only event divisions can be removed with this action')
    if (tournament.status !== 'setup' || tournamentHasMatchResultsInDb(db, club.id, tournament.id)) {
      throw new Error('Cannot delete a division once matches have started or have results. Reset the bracket first.')
    }
    const hasActiveRegs = (db.clubTournamentRegistrations ?? []).some(
      (r) => r.club_id === club.id && r.tournament_id === tournament.id
        && ['confirmed', 'awaiting_confirmation', 'pending_payment', 'offered'].includes(r.status),
    )
    if (hasActiveRegs) throw new Error('Cannot delete a division that has active player registrations')
    const event = (db.clubTournamentEvents ?? []).find((e) => e.id === tournament.event_id && e.club_id === club.id)
    if (!event) throw new Error('Tournament event not found')
    recordDemoTournamentAudit(db, club.id, event.id, null, 'division_deleted', null, {
      deleted_tournament_id: tournament.id,
      division_label: tournament.division_label,
      category_id: tournament.category_id,
    })
    db.clubTournaments = (db.clubTournaments ?? []).filter((t) => t.id !== tournament.id)
    refreshEventStatusInDb(db, club.id, event.id)
    save(db)
    return buildEventDetail(db, club, event, { includeCancelled: true, canManage: true })
  },

  resetTournamentBracket(input: ResetTournamentBracketInput): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db)
    const reason = tidyText(input.reason)
    if (!reason || reason.length < 3 || reason.length > 300) {
      throw new Error('Provide a reset reason (3 to 300 characters) for the audit log')
    }
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === input.tournament_id && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status === 'cancelled') throw new Error('Cannot reset a cancelled tournament')

    const existingMatches = (db.clubTournamentMatches ?? []).filter(
      (m) => m.club_id === club.id && m.tournament_id === tournament.id,
    )
    recordDemoTournamentAudit(db, club.id, tournament.event_id ?? null, tournament.id, 'bracket_reset', reason, {
      previous_status: tournament.status,
      cleared_completed_matches: existingMatches.filter((m) => m.status === 'completed').length,
      cleared_total_matches: existingMatches.filter((m) => m.status !== 'voided').length,
    })

    db.clubTournamentMatches = (db.clubTournamentMatches ?? []).filter(
      (m) => !(m.club_id === club.id && m.tournament_id === tournament.id),
    )
    for (const team of db.clubTournamentTeams ?? []) {
      if (team.club_id === club.id && team.tournament_id === tournament.id) {
        team.pool_label = null
      }
    }
    tournament.status = 'setup'
    tournament.started_at = null
    tournament.completed_at = null
    if (tournament.event_id) {
      refreshEventStatusInDb(db, club.id, tournament.event_id)
    }
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  advanceTournamentStage(tournamentId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status === 'completed') return buildAuthenticatedDetail(db, club, tournament)
    if (tournament.status !== 'live') throw new Error('Start the tournament before advancing stages')

    const matches = (db.clubTournamentMatches ?? []).filter(
      (m) => m.club_id === club.id && m.tournament_id === tournament.id && m.status !== 'voided',
    )
    if (tournament.format === 'pools_knockout') {
      if (matches.some((m) => m.stage === 'main' || m.stage === 'third_place')) {
        return buildAuthenticatedDetail(db, club, tournament)
      }
      return tournamentOperations.advancePoolsToKnockout(tournamentId)
    }
    if (tournament.format === 'swiss') {
      const curRound = matches.reduce((max, m) => Math.max(max, m.round_number), 0)
      const maxRounds = tournament.swiss_rounds ?? 3
      if (curRound >= maxRounds) {
        return buildAuthenticatedDetail(db, club, tournament)
      }
      return tournamentOperations.generateNextSwissRound(tournamentId)
    }
    return buildAuthenticatedDetail(db, club, tournament)
  },

  setTournamentPlayers(tournamentId: string, playerIds: string[]): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.players_set', { tournament_id: tournamentId })
    ensureTournamentEntriesMigrated(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status === 'completed' || tournament.status === 'cancelled') {
      throw new Error('Finished or cancelled tournaments cannot be edited')
    }
    if (tournament.status === 'live' && tournament.format !== 'random_queue' && tournament.format !== 'king_of_the_court') {
      throw new Error('Bracket rosters cannot change after the tournament starts')
    }

    const clean = validateClubPlayers(db, club.id, playerIds)
    const guestCount = (db.clubTournamentEntries ?? []).filter(
      (e) => e.club_id === club.id && e.tournament_id === tournament.id && e.member_id == null,
    ).length
    if (clean.length + guestCount > 64) {
      throw new Error('A tournament can have at most 64 players')
    }

    const existing = (db.clubTournamentEntries ?? []).filter(
      (e) => e.club_id === club.id && e.tournament_id === tournament.id && e.member_id != null,
    )

    if (tournament.status === 'live') {
      const nextSet = new Set(clean)
      if (existing.some((p) => !nextSet.has(p.member_id!))) {
        throw new Error('Players cannot be removed after the tournament starts')
      }
      const existingSet = new Set(existing.map((p) => p.member_id!))
      let maxSeed = (db.clubTournamentEntries ?? [])
        .filter((e) => e.club_id === club.id && e.tournament_id === tournament.id)
        .reduce((max, p) => Math.max(max, p.seed_order), 0)
      for (const memberId of clean) {
        if (!existingSet.has(memberId)) {
          maxSeed += 1
          db.clubTournamentEntries!.push({
            id: uid('tentry'),
            club_id: club.id,
            tournament_id: tournament.id,
            member_id: memberId,
            guest_name: null,
            seed_order: maxSeed,
            is_active: true,
            created_at: todayISO(),
          })
        }
      }
    } else {
      db.clubTournamentMatches = (db.clubTournamentMatches ?? []).filter(
        (m) => !(m.club_id === club.id && m.tournament_id === tournament.id),
      )
      db.clubTournamentTeams = (db.clubTournamentTeams ?? []).filter(
        (t) => !(t.club_id === club.id && t.tournament_id === tournament.id),
      )
      db.clubTournamentEntries = (db.clubTournamentEntries ?? []).filter(
        (e) => !(e.club_id === club.id && e.tournament_id === tournament.id && e.member_id != null),
      )
      let maxSeed = (db.clubTournamentEntries ?? [])
        .filter((e) => e.club_id === club.id && e.tournament_id === tournament.id)
        .reduce((max, e) => Math.max(max, e.seed_order), 0)
      const now = todayISO()
      clean.forEach((memberId) => {
        maxSeed += 1
        db.clubTournamentEntries!.push({
          id: uid('tentry'),
          club_id: club.id,
          tournament_id: tournament.id,
          member_id: memberId,
          guest_name: null,
          seed_order: maxSeed,
          is_active: true,
          created_at: now,
        })
      })
    }

    syncLegacyPlayersFromEntries(db, club.id, tournament.id)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  addTournamentGuest(tournamentId: string, guestName: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.guest_add', { tournament_id: tournamentId })
    ensureTournamentEntriesMigrated(db)
    const name = tidyText(guestName)
    if (!name || name.length > 80) throw new Error('Enter a guest player name (up to 80 characters)')
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status === 'completed' || tournament.status === 'cancelled') {
      throw new Error('Finished or cancelled tournaments cannot be edited')
    }
    if (tournament.status === 'live' && tournament.format !== 'random_queue' && tournament.format !== 'king_of_the_court') {
      throw new Error('Use player substitution to swap someone in a live bracket or pool')
    }
    const currentEntries = (db.clubTournamentEntries ?? []).filter(
      (e) => e.club_id === club.id && e.tournament_id === tournament.id,
    )
    if (currentEntries.length >= 64) {
      throw new Error('A tournament can have at most 64 players')
    }
    const nextSeed = currentEntries.reduce((max, e) => Math.max(max, e.seed_order), 0) + 1
    db.clubTournamentEntries!.push({
      id: uid('tentry'),
      club_id: club.id,
      tournament_id: tournament.id,
      member_id: null,
      guest_name: name,
      seed_order: nextSeed,
      is_active: true,
      created_at: todayISO(),
    })
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  removeTournamentEntry(tournamentId: string, entryId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.entry_remove', { tournament_id: tournamentId, entry_id: entryId })
    ensureTournamentEntriesMigrated(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'setup') throw new Error('Players can only be removed before the tournament starts')
    const idx = (db.clubTournamentEntries ?? []).findIndex(
      (e) => e.club_id === club.id && e.tournament_id === tournament.id && e.id === entryId,
    )
    if (idx === -1) throw new Error('Entry not found in this tournament')
    db.clubTournamentEntries!.splice(idx, 1)
    db.clubTournamentMatches = (db.clubTournamentMatches ?? []).filter(
      (m) => !(m.club_id === club.id && m.tournament_id === tournament.id),
    )
    db.clubTournamentTeams = (db.clubTournamentTeams ?? []).filter(
      (t) => !(t.club_id === club.id && t.tournament_id === tournament.id && (t.entry_1_id === entryId || t.entry_2_id === entryId)),
    )
    syncLegacyPlayersFromEntries(db, club.id, tournament.id)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  upsertTournamentTeam(input: UpsertTournamentTeamInput): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.team_upsert', { tournament_id: input.tournament_id })
    ensureTournamentEntriesMigrated(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === input.tournament_id && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'setup') throw new Error('Teams can only be edited before the tournament starts')
    const e2Id = input.entry_2_id ?? null
    if (tournament.team_size === 1 && e2Id) throw new Error('Singles teams have only one player')
    if (tournament.team_size === 2 && !e2Id) throw new Error('Doubles teams require two players')
    if (e2Id && input.entry_1_id === e2Id) throw new Error('Pick two different players for a doubles team')

    const e1 = (db.clubTournamentEntries ?? []).find(
      (e) => e.id === input.entry_1_id && e.tournament_id === tournament.id && e.club_id === club.id,
    )
    if (!e1) throw new Error('Player 1 is not in this tournament')
    const e2 = e2Id
      ? (db.clubTournamentEntries ?? []).find(
          (e) => e.id === e2Id && e.tournament_id === tournament.id && e.club_id === club.id,
        )
      : undefined
    if (e2Id && !e2) throw new Error('Player 2 is not in this tournament')

    const conflict = (db.clubTournamentTeams ?? []).some(
      (tt) =>
        tt.club_id === club.id
        && tt.tournament_id === tournament.id
        && (!input.team_id || tt.id !== input.team_id)
        && (tt.entry_1_id === e1.id || tt.entry_2_id === e1.id || (e2 && (tt.entry_1_id === e2.id || tt.entry_2_id === e2.id))),
    )
    if (conflict) throw new Error('A selected player is already assigned to another team')

    let name = tidyText(input.team_name)
    if (!name) {
      name = e2
        ? `${entryDisplayName(db, club.id, e1)} / ${entryDisplayName(db, club.id, e2)}`.slice(0, 160)
        : entryDisplayName(db, club.id, e1).slice(0, 160)
    } else if (name.length > 160) {
      throw new Error('Team name is limited to 160 characters')
    }

    db.clubTournamentMatches = (db.clubTournamentMatches ?? []).filter(
      (m) => !(m.club_id === club.id && m.tournament_id === tournament.id),
    )

    if (input.team_id) {
      const existing = (db.clubTournamentTeams ?? []).find(
        (tt) => tt.id === input.team_id && tt.tournament_id === tournament.id && tt.club_id === club.id,
      )
      if (!existing) throw new Error('Team not found in this tournament')
      existing.name = name
      existing.player_1_id = e1.member_id
      existing.player_2_id = e2 ? e2.member_id : null
      existing.entry_1_id = e1.id
      existing.entry_2_id = e2 ? e2.id : null
    } else {
      const nextSeed = (db.clubTournamentTeams ?? [])
        .filter((tt) => tt.club_id === club.id && tt.tournament_id === tournament.id)
        .reduce((max, tt) => Math.max(max, tt.seed), 0) + 1
      db.clubTournamentTeams!.push({
        id: uid('tteam'),
        club_id: club.id,
        tournament_id: tournament.id,
        seed: nextSeed,
        name,
        player_1_id: e1.member_id,
        player_2_id: e2 ? e2.member_id : null,
        entry_1_id: e1.id,
        entry_2_id: e2 ? e2.id : null,
        pool_label: null,
        is_withdrawn: false,
        created_at: todayISO(),
      })
    }

    tournament.team_mode = 'fixed'
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  removeTournamentTeam(tournamentId: string, teamId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.team_remove', { tournament_id: tournamentId, team_id: teamId })
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'setup') throw new Error('Teams can only be removed before the tournament starts')
    const idx = (db.clubTournamentTeams ?? []).findIndex(
      (tt) => tt.id === teamId && tt.tournament_id === tournament.id && tt.club_id === club.id,
    )
    if (idx === -1) throw new Error('Team not found in this tournament')
    db.clubTournamentTeams!.splice(idx, 1)
    db.clubTournamentMatches = (db.clubTournamentMatches ?? []).filter(
      (m) => !(m.club_id === club.id && m.tournament_id === tournament.id),
    )
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  reorderTournamentSeeds(tournamentId: string, teamIds: string[]): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.seeds_reorder', { tournament_id: tournamentId })
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'setup') throw new Error('Seed order can only be changed before the tournament starts')

    const teams = (db.clubTournamentTeams ?? []).filter(
      (tt) => tt.club_id === club.id && tt.tournament_id === tournament.id,
    )
    const teamById = new Map(teams.map((t) => [t.id, t]))
    if (teams.length === 0 || teamIds.length !== teams.length || new Set(teamIds).size !== teams.length || teamIds.some((id) => !teamById.has(id))) {
      throw new Error('Provide every team in this tournament to reorder seeds')
    }
    teamIds.forEach((id, idx) => {
      teamById.get(id)!.seed = idx + 1
    })

    const hasMatches = (db.clubTournamentMatches ?? []).some(
      (m) => m.club_id === club.id && m.tournament_id === tournament.id,
    )
    if (hasMatches) {
      tournament.team_mode = 'fixed'
      buildBracketDrawInDb(db, tournament)
    }
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  shuffleTournamentSeeds(tournamentId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.seeds_shuffle', { tournament_id: tournamentId })
    const teams = (db.clubTournamentTeams ?? []).filter(
      (tt) => tt.club_id === club.id && tt.tournament_id === tournamentId,
    )
    if (teams.length === 0) throw new Error('Create teams first before shuffling seeds')
    return this.reorderTournamentSeeds(tournamentId, shuffle(teams.map((t) => t.id)))
  },

  generateTournamentDraw(tournamentId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.draw_generate', { tournament_id: tournamentId })
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    buildBracketDrawInDb(db, tournament)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  startTournament(tournamentId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.start', { tournament_id: tournamentId })
    ensureTournamentEntriesMigrated(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'setup') throw new Error('Tournament has already started or ended')

    if (tournament.format === 'random_queue' || tournament.format === 'king_of_the_court') {
      const count = (db.clubTournamentEntries ?? []).filter(
        (e) => e.club_id === club.id && e.tournament_id === tournament.id && e.is_active,
      ).length
      if (count < tournament.team_size * 2) {
        throw new Error(`Add at least ${tournament.team_size * 2} players to start this queue mixer`)
      }
      tournament.status = 'live'
      tournament.started_at = todayISO()
      drawNextQueueMatchInDb(db, tournament, null)
    } else {
      const hasMatches = (db.clubTournamentMatches ?? []).some(
        (m) => m.club_id === club.id && m.tournament_id === tournament.id && m.status !== 'voided',
      )
      if (!hasMatches) buildBracketDrawInDb(db, tournament)
      tournament.status = 'live'
      tournament.started_at = todayISO()
    }

    refreshEventStatusInDb(db, club.id, tournament.event_id)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  advancePoolsToKnockout(tournamentId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.pools_advance', { tournament_id: tournamentId })
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.format !== 'pools_knockout') {
      throw new Error('Only Pools to Knockout tournaments advance from pools')
    }
    if (tournament.status !== 'live') throw new Error('Start the tournament and finish pool play first')

    const matches = (db.clubTournamentMatches ?? []).filter(
      (m) => m.club_id === club.id && m.tournament_id === tournament.id,
    )
    if (matches.some((m) => m.stage === 'pool' && (m.status === 'pending' || m.status === 'ready' || m.status === 'playing'))) {
      throw new Error('Finish all pool matches before advancing to the knockout bracket')
    }
    if (matches.some((m) => (m.stage === 'main' || m.stage === 'third_place') && m.status !== 'voided')) {
      throw new Error('Knockout bracket has already been created')
    }

    const poolLabels = [...new Set(
      (db.clubTournamentTeams ?? [])
        .filter((tt) => tt.club_id === club.id && tt.tournament_id === tournament.id && tt.pool_label)
        .map((tt) => tt.pool_label!),
    )].sort()
    const poolCount = poolLabels.length
    if (poolCount < 2) throw new Error('At least 2 pools are required to advance')

    const quals = tournament.qualifiers_per_pool ?? 2
    const teamById = new Map(
      (db.clubTournamentTeams ?? [])
        .filter((tt) => tt.club_id === club.id && tt.tournament_id === tournament.id)
        .map((tt) => [tt.id, tt]),
    )
    const qualifiers: DemoTournamentTeam[] = []
    for (let tier = 1; tier <= quals; tier++) {
      for (let pIdx = 0; pIdx < poolCount; pIdx++) {
        const poolIdx = (tier % 2 === 1 || poolCount === 2)
          ? pIdx
          : (pIdx + Math.max(Math.floor(poolCount / 2), 1)) % poolCount
        const standings = computeTeamStandings(db, tournament, poolLabels[poolIdx]).filter((r) => !r.is_withdrawn)
        const picked = standings[tier - 1]
        if (picked && teamById.has(picked.team_id)) {
          qualifiers.push(teamById.get(picked.team_id)!)
        }
      }
    }

    if (qualifiers.length < 2) throw new Error('Need at least 2 advancing teams to build the knockout bracket')
    buildSingleElimStageInDb(db, tournament, qualifiers, 101, 'main', Boolean(tournament.has_third_place))
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  generateNextSwissRound(tournamentId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.swiss_next_round', { tournament_id: tournamentId })
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.format !== 'swiss') throw new Error('Next round pairing only applies to Swiss tournaments')
    if (tournament.status !== 'live') throw new Error('Start the tournament before pairing the next Swiss round')

    const matches = (db.clubTournamentMatches ?? []).filter(
      (m) => m.club_id === club.id && m.tournament_id === tournament.id && m.status !== 'voided',
    )
    if (matches.some((m) => m.status === 'pending' || m.status === 'ready' || m.status === 'playing')) {
      throw new Error('Finish all matches in the current Swiss round first')
    }
    const curRound = matches.reduce((max, m) => Math.max(max, m.round_number), 0)
    const maxRounds = tournament.swiss_rounds ?? 3
    if (curRound >= maxRounds) {
      throw new Error(`All ${maxRounds} Swiss rounds have already been generated`)
    }
    buildSwissRoundInDb(db, tournament, curRound + 1)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  substituteTournamentPlayer(input: SubstituteTournamentPlayerInput): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.player_substitute', { tournament_id: input.tournament_id, team_id: input.team_id })
    ensureTournamentEntriesMigrated(db)
    const guestName = tidyText(input.new_guest_name) || null
    const newMemberId = input.new_member_id ?? null
    if ((newMemberId == null) === (guestName == null)) {
      throw new Error('Choose either a club member or enter a guest name')
    }
    if (guestName && guestName.length > 80) throw new Error('Guest name is limited to 80 characters')

    const tournament = (db.clubTournaments ?? []).find((t) => t.id === input.tournament_id && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'setup' && tournament.status !== 'live') {
      throw new Error('Players can only be substituted before the tournament ends')
    }
    const team = (db.clubTournamentTeams ?? []).find(
      (tt) => tt.id === input.team_id && tt.tournament_id === tournament.id && tt.club_id === club.id,
    )
    if (!team) throw new Error('Team not found in this tournament')
    if (team.entry_1_id !== input.old_entry_id && team.entry_2_id !== input.old_entry_id) {
      throw new Error('Original player is not on this team')
    }

    let newEntry: DemoTournamentEntry | undefined
    if (newMemberId) {
      if (!db.members.some((m) => m.id === newMemberId && m.club_id === club.id)) {
        throw new Error('Replacement player must belong to this club')
      }
      newEntry = (db.clubTournamentEntries ?? []).find(
        (e) => e.club_id === club.id && e.tournament_id === tournament.id && e.member_id === newMemberId,
      )
      if (
        newEntry
        && (db.clubTournamentTeams ?? []).some(
          (tt) => tt.club_id === club.id && tt.tournament_id === tournament.id && (tt.entry_1_id === newEntry!.id || tt.entry_2_id === newEntry!.id),
        )
      ) {
        throw new Error('Replacement player is already on a team in this tournament')
      }
    }

    if (!newEntry) {
      const entries = (db.clubTournamentEntries ?? []).filter(
        (e) => e.club_id === club.id && e.tournament_id === tournament.id,
      )
      if (entries.length >= 64) throw new Error('A tournament can have at most 64 players')
      const nextSeed = entries.reduce((max, e) => Math.max(max, e.seed_order), 0) + 1
      newEntry = {
        id: uid('tentry'),
        club_id: club.id,
        tournament_id: tournament.id,
        member_id: newMemberId,
        guest_name: guestName,
        seed_order: nextSeed,
        is_active: true,
        created_at: todayISO(),
      }
      db.clubTournamentEntries!.push(newEntry)
    }

    const entryById = new Map((db.clubTournamentEntries ?? []).map((e) => [e.id, e]))
    if (team.entry_1_id === input.old_entry_id) {
      team.entry_1_id = newEntry.id
      team.player_1_id = newEntry.member_id
    } else {
      team.entry_2_id = newEntry.id
      team.player_2_id = newEntry.member_id
    }
    const pairEntries = [team.entry_1_id, team.entry_2_id]
      .filter((id): id is string => Boolean(id))
      .map((id) => entryById.get(id))
      .filter((e): e is DemoTournamentEntry => Boolean(e))
    team.name = entryListDisplayName(db, club.id, pairEntries)

    const { memberIds, entryIds } = teamArrays(team)
    for (const m of db.clubTournamentMatches ?? []) {
      if (m.club_id !== club.id || m.tournament_id !== tournament.id) continue
      if (m.status !== 'pending' && m.status !== 'ready' && m.status !== 'playing') continue
      if (m.team_a_id === team.id) {
        m.team_a_entry_ids = [...entryIds]
        m.team_a_player_ids = [...memberIds]
      }
      if (m.team_b_id === team.id) {
        m.team_b_entry_ids = [...entryIds]
        m.team_b_player_ids = [...memberIds]
      }
    }

    syncLegacyPlayersFromEntries(db, club.id, tournament.id)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  swapUnplayedMatchTeams(tournamentId: string, teamId1: string, teamId2: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.teams_swap', { tournament_id: tournamentId })
    if (!teamId1 || !teamId2 || teamId1 === teamId2) {
      throw new Error('Choose two different teams to swap')
    }
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'setup' && tournament.status !== 'live') {
      throw new Error('Slots can only be swapped before the tournament ends')
    }
    const t1 = (db.clubTournamentTeams ?? []).find(
      (tt) => tt.id === teamId1 && tt.tournament_id === tournament.id && tt.club_id === club.id,
    )
    const t2 = (db.clubTournamentTeams ?? []).find(
      (tt) => tt.id === teamId2 && tt.tournament_id === tournament.id && tt.club_id === club.id,
    )
    if (!t1 || !t2) throw new Error('Both teams must belong to this tournament')

    const matches = (db.clubTournamentMatches ?? []).filter(
      (m) => m.club_id === club.id && m.tournament_id === tournament.id,
    )
    if (
      matches.some(
        (m) =>
          (m.status === 'completed' || m.status === 'playing')
          && (m.team_a_id === teamId1 || m.team_a_id === teamId2 || m.team_b_id === teamId1 || m.team_b_id === teamId2),
      )
    ) {
      throw new Error('Cannot swap teams after either team has played or started a match')
    }
    if (
      tournament.status === 'live'
      && matches.some(
        (m) => m.status === 'bye' && (m.team_a_id === teamId1 || m.team_a_id === teamId2 || m.team_b_id === teamId1 || m.team_b_id === teamId2),
      )
    ) {
      throw new Error('Cannot swap a team that already received a live bye')
    }

    const s1 = t1.seed
    const p1 = t1.pool_label
    t1.seed = t2.seed
    t1.pool_label = t2.pool_label
    t2.seed = s1
    t2.pool_label = p1

    if (tournament.status === 'setup' && matches.length > 0) {
      tournament.team_mode = 'fixed'
      buildBracketDrawInDb(db, tournament)
    } else {
      const arr1 = teamArrays(t1)
      const arr2 = teamArrays(t2)
      for (const m of matches) {
        if (m.status !== 'pending' && m.status !== 'ready') continue
        if (m.team_a_id === teamId1) {
          m.team_a_id = teamId2
          m.team_a_player_ids = [...arr2.memberIds]
          m.team_a_entry_ids = [...arr2.entryIds]
        } else if (m.team_a_id === teamId2) {
          m.team_a_id = teamId1
          m.team_a_player_ids = [...arr1.memberIds]
          m.team_a_entry_ids = [...arr1.entryIds]
        }
        if (m.team_b_id === teamId1) {
          m.team_b_id = teamId2
          m.team_b_player_ids = [...arr2.memberIds]
          m.team_b_entry_ids = [...arr2.entryIds]
        } else if (m.team_b_id === teamId2) {
          m.team_b_id = teamId1
          m.team_b_player_ids = [...arr1.memberIds]
          m.team_b_entry_ids = [...arr1.entryIds]
        }
      }
    }

    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  setTeamWalkover(tournamentId: string, teamId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.team_walkover', { tournament_id: tournamentId, team_id: teamId })
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'live') throw new Error('Walkovers can only be recorded in a live tournament')
    const team = (db.clubTournamentTeams ?? []).find(
      (tt) => tt.id === teamId && tt.tournament_id === tournament.id && tt.club_id === club.id,
    )
    if (!team) throw new Error('Team not found in this tournament')

    team.is_withdrawn = true
    const activeMatches = (db.clubTournamentMatches ?? [])
      .filter(
        (m) =>
          m.club_id === club.id
          && m.tournament_id === tournament.id
          && (m.status === 'ready' || m.status === 'playing')
          && (m.team_a_id === teamId || m.team_b_id === teamId),
      )
      .slice()
      .sort((a, b) => a.round_number - b.round_number || a.match_order - b.match_order)

    for (const m of activeMatches) {
      const oppSide = m.team_a_id === teamId ? 'b' : 'a'
      scoreTournamentMatchInDb(db, club, tournament, {
        tournament_id: tournament.id,
        match_id: m.id,
        winner_side: oppSide,
        is_walkover: true,
      })
    }

    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  toggleQueuePlayerActive(tournamentId: string, entryId: string, isActive: boolean): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.queue_player_toggle', { tournament_id: tournamentId, entry_id: entryId, is_active: isActive })
    ensureTournamentEntriesMigrated(db)
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'setup' && tournament.status !== 'live') {
      throw new Error('Finished or cancelled tournaments cannot be edited')
    }
    const entry = (db.clubTournamentEntries ?? []).find(
      (e) => e.id === entryId && e.tournament_id === tournament.id && e.club_id === club.id,
    )
    if (!entry) throw new Error('Player entry not found in this tournament')
    entry.is_active = Boolean(isActive)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  setTournamentScorer(tournamentId: string, userId: string, canScore: boolean): void {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.scorer_set', { tournament_id: tournamentId, user_id: userId, can_score: canScore })
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    const isStaff = db.clubRoles.some(
      (r) => r.club_id === club.id && r.user_id === userId && r.role === 'staff' && r.is_active,
    )
    if (!isStaff) throw new Error('Active staff member not found in this club')

    const current = db.clubTournamentScorers ?? []
    if (canScore) {
      if (!current.some((r) => r.club_id === club.id && r.tournament_id === tournamentId && r.user_id === userId)) {
        db.clubTournamentScorers = [
          ...current,
          { club_id: club.id, tournament_id: tournamentId, user_id: userId, granted_by: db.sessionUserId, created_at: todayISO() },
        ]
      }
    } else {
      db.clubTournamentScorers = current.filter(
        (r) => !(r.club_id === club.id && r.tournament_id === tournamentId && r.user_id === userId),
      )
    }
    save(db)
  },

  completeTournament(tournamentId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.complete', { tournament_id: tournamentId })
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status !== 'live') throw new Error('Only live tournaments can be marked finished')
    const hasActive = (db.clubTournamentMatches ?? []).some(
      (m) => m.club_id === club.id && m.tournament_id === tournament.id && (m.status === 'ready' || m.status === 'playing'),
    )
    if (hasActive) {
      throw new Error('Finish or cancel active court matches before ending the tournament')
    }
    tournament.status = 'completed'
    tournament.completed_at = todayISO()
    refreshEventStatusInDb(db, club.id, tournament.event_id)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  cancelTournament(tournamentId: string): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.cancel', { tournament_id: tournamentId })
    const tournament = (db.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)
    if (!tournament) throw new Error('Tournament not found')
    if (tournament.status === 'completed' || tournament.status === 'cancelled') {
      throw new Error('Tournament has already ended')
    }
    tournament.status = 'cancelled'
    tournament.completed_at = todayISO()
    refreshEventStatusInDb(db, club.id, tournament.event_id)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  drawTournamentQueueMatch(tournamentId: string, courtId?: string | null): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, tournamentId)
    drawNextQueueMatchInDb(db, tournament, courtId ?? null)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  /** Undo a finished result, in any tournament (staff_void_tournament_match). */
  voidTournamentMatch(tournamentId: string, matchId: string, reason?: string): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, tournamentId)
    const cleanReason = tidyText(reason) || null
    if (cleanReason && cleanReason.length > 200) throw new Error('Reason is limited to 200 characters')
    if (tournament.status !== 'live' && tournament.status !== 'completed') {
      throw new Error('Results can only be undone in a running or finished tournament')
    }
    const match = (db.clubTournamentMatches ?? []).find(
      (m) => m.id === matchId && m.tournament_id === tournamentId && m.club_id === club.id,
    )
    if (!match) throw new Error('Tournament match not found')
    if (match.status !== 'completed') throw new Error('Only a finished match can be undone')

    if (match.club_match_id) {
      leaderboardOperations.voidClubMatch(match.club_match_id, cleanReason ?? undefined)
      const fresh = load()
      const updated = (fresh.clubTournaments ?? []).find((t) => t.id === tournamentId && t.club_id === club.id)!
      return buildAuthenticatedDetail(fresh, club, updated)
    }

    voidTournamentMatchInDb(db, club.id, match)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  assignTournamentMatchCourt(tournamentId: string, matchId: string, courtId?: string | null): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, tournamentId)
    const nextCourtId = courtId ?? null
    if (nextCourtId) {
      const court = db.courts.find((c) => c.id === nextCourtId && c.club_id === club.id)
      if (!court) throw new Error('Court not found in this club')
      if (tournament.venue_id && court.venue_id !== tournament.venue_id) {
        throw new Error('Court belongs to another venue')
      }
    }
    const match = (db.clubTournamentMatches ?? []).find(
      (m) =>
        m.id === matchId
        && m.tournament_id === tournamentId
        && m.club_id === club.id
        && (m.status === 'pending' || m.status === 'ready' || m.status === 'playing'),
    )
    if (!match) throw new Error('Tournament match not found')
    if (nextCourtId && nextCourtId !== match.court_id) {
      assertCourtCanTake(db, club.id, nextCourtId, match.id, match.status)
    }
    match.court_id = nextCourtId
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  cancelTournamentQueueMatch(tournamentId: string, matchId: string): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, tournamentId)
    if (tournament.format !== 'random_queue' && tournament.format !== 'king_of_the_court') {
      throw new Error('Only queued mixer matches can be cancelled')
    }
    const match = (db.clubTournamentMatches ?? []).find(
      (m) =>
        m.id === matchId
        && m.tournament_id === tournamentId
        && m.club_id === club.id
        && (m.status === 'ready' || m.status === 'playing'),
    )
    if (!match) throw new Error('Active queue match not found')
    match.status = 'voided'
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  scoreTournamentMatch(input: ScoreTournamentMatchInput): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, input.tournament_id)
    scoreTournamentMatchInDb(db, club, tournament, input)
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  updateTournamentRegistrationSettings(input: UpdateTournamentRegistrationSettingsInput): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.registration_settings', { tournament_id: input.tournament_id, registration_open: Boolean(input.registration_open) })
    const t = (db.clubTournaments ?? []).find((row) => row.id === input.tournament_id && row.club_id === club.id)
    if (!t) throw new Error('Tournament not found')
    if (t.status !== 'setup') throw new Error('Registration settings can only be changed during setup')
    if (
      input.registration_opens_at
      && input.registration_closes_at
      && new Date(input.registration_closes_at).getTime() <= new Date(input.registration_opens_at).getTime()
    ) {
      throw new Error('Registration close time must be after open time')
    }
    if (input.max_entries != null) {
      if (input.max_entries < 2 || input.max_entries > 64) {
        throw new Error('Capacity limit must be between 2 and 64')
      }
      if (registrationIsTeamSlot(t) && input.max_entries > 32) {
        throw new Error('Fixed doubles divisions support at most 32 teams (64 players)')
      }
    }
    const feeMode: TournamentFeeMode = input.fee_mode ?? 'free'
    if (!['free', 'per_player', 'per_team'].includes(feeMode)) {
      throw new Error('Choose Free, Per player, or Per team entry fee')
    }
    const fee = feeMode === 'free' ? 0 : Number(input.entry_fee_php ?? 0)
    if (feeMode !== 'free' && (!Number.isFinite(fee) || fee <= 0 || fee > 100000)) {
      throw new Error('Entry fee must be between 1 and 100,000 PHP')
    }
    t.registration_open = Boolean(input.registration_open)
    t.registration_opens_at = input.registration_opens_at ?? null
    t.registration_closes_at = input.registration_closes_at ?? null
    t.max_entries = input.max_entries ?? null
    t.entry_fee_php = fee
    t.fee_mode = feeMode
    t.waitlist_enabled = input.waitlist_enabled !== false
    t.allow_free_agents = input.allow_free_agents !== false
    if (input.is_published !== undefined) t.is_published = Boolean(input.is_published)
    if (input.eligibility !== undefined) {
      if (input.eligibility !== 'everyone' && input.eligibility !== 'members_only') {
        throw new Error('Choose who may join: everyone or members only')
      }
      t.eligibility = input.eligibility
    }
    if (input.platform_fee_php !== undefined) {
      const plat = Number(input.platform_fee_php)
      if (!Number.isFinite(plat) || plat < 0 || plat > 10000) {
        throw new Error('Platform fee must be between 0 and 10,000 PHP')
      }
      t.platform_fee_php = plat
    }
    if (input.waitlist_offer_minutes !== undefined) {
      const mins = Number(input.waitlist_offer_minutes)
      if (!Number.isFinite(mins) || mins < 15 || mins > 1440) {
        throw new Error('Waitlist offer time must be between 15 minutes and 24 hours')
      }
      t.waitlist_offer_minutes = mins
    }
    save(db)
    return buildAuthenticatedDetail(db, club, t)
  },

  updateTournamentShareSettings(input: UpdateTournamentShareSettingsInput): TournamentDetail {
    const db = load()
    const club = requireClubAdmin(db, 'tournament.share_settings_update', {
      tournament_id: input.tournament_id,
      is_published: input.is_published,
      eligibility: input.eligibility,
      platform_fee_php: input.platform_fee_php,
      waitlist_offer_minutes: input.waitlist_offer_minutes,
    })
    const t = (db.clubTournaments ?? []).find((row) => row.id === input.tournament_id && row.club_id === club.id)
    if (!t) throw new Error('Tournament not found')
    if (input.eligibility !== 'everyone' && input.eligibility !== 'members_only') {
      throw new Error('Choose who may join: everyone or members only')
    }
    const plat = Number(input.platform_fee_php)
    if (!Number.isFinite(plat) || plat < 0 || plat > 10000) {
      throw new Error('Platform fee must be between 0 and 10,000 PHP')
    }
    const mins = Number(input.waitlist_offer_minutes)
    if (!Number.isFinite(mins) || mins < 15 || mins > 1440) {
      throw new Error('Waitlist offer time must be between 15 minutes and 24 hours')
    }
    t.is_published = Boolean(input.is_published)
    t.eligibility = input.eligibility
    t.platform_fee_php = plat
    t.waitlist_offer_minutes = mins
    save(db)
    return buildAuthenticatedDetail(db, club, t)
  },

  registerForTournament(input: RegisterForTournamentInput): TournamentRegistrationResult {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    if (!db.sessionUserId) throw new Error('Please sign in to register')
    if (isPlatformSuperadmin(db, db.sessionUserId)) {
      throw new Error('Platform accounts cannot register for club tournaments')
    }
    const mode = input.mode ?? 'solo'
    if (!['solo', 'create_invite', 'partner_code', 'free_agent'].includes(mode)) {
      throw new Error('Choose a valid registration mode')
    }
    const teamName = tidyText(input.team_name) || null
    if (teamName && teamName.length > 80) throw new Error('Team name is limited to 80 characters')

    const t = (db.clubTournaments ?? []).find((row) => row.id === input.tournament_id)
    if (!t || t.status === 'cancelled' || (t.is_published ?? true) === false) throw new Error('Division not found')
    if (t.status !== 'setup') throw new Error('Registration is closed because play has already started')
    if (!t.registration_open) throw new Error('Online registration is not open for this division')
    const nowMs = Date.now()
    if (t.registration_opens_at && nowMs < new Date(t.registration_opens_at).getTime()) {
      throw new Error('Registration has not opened yet')
    }
    if (t.registration_closes_at && nowMs > new Date(t.registration_closes_at).getTime()) {
      throw new Error('Registration deadline has passed')
    }

    const memberId = requireTournamentEligibility(db, t, db.sessionUserId)
    sweepTournamentRegistrations(db, t, nowMs)
    const isTeamSlot = registrationIsTeamSlot(t)
    if (isTeamSlot) {
      if (mode === 'solo') {
        throw new Error('This doubles division requires a partner invite, member code, or free-agent entry')
      }
      if (mode === 'free_agent' && t.allow_free_agents === false) {
        throw new Error('Free-agent partner matching is turned off for this division')
      }
    } else if (mode !== 'solo') {
      throw new Error('Partner registration is only available for fixed doubles divisions')
    }

    const hasActiveForMember = (mid: string) =>
      (db.clubTournamentRegistrations ?? []).some(
        (r) => r.tournament_id === t.id && (r.member_id === mid || r.partner_member_id === mid) && !['rejected', 'expired', 'cancelled'].includes(r.status),
      ) || (db.clubTournamentEntries ?? []).some(
        (e) => e.club_id === t.club_id && e.tournament_id === t.id && e.member_id === mid,
      )

    if (hasActiveForMember(memberId)) {
      throw new Error('You are already registered in this division')
    }

    let partnerMemberId: string | null = null
    let invitedMemberId: string | null = null
    if (mode === 'partner_code') {
      const code = tidyText(input.partner_member_code).toUpperCase()
      if (!code) throw new Error('Enter your partner member code')
      const partner = db.members.find(
        (m) => m.club_id === t.club_id && m.member_code.toUpperCase() === code && m.status !== 'suspended',
      )
      if (!partner) throw new Error('No active club member found with that member code')
      if (partner.id === memberId) throw new Error('Choose another player as your doubles partner')
      if (hasActiveForMember(partner.id)) throw new Error('Your partner is already registered in this division')
      invitedMemberId = partner.id
    }

    const occupied = occupiedSlotCount(db, t, nowMs)
    const isFull = t.max_entries != null && occupied >= t.max_entries
    const waitlistEnabled = t.waitlist_enabled !== false
    const platFee = Math.max(0, Number(t.platform_fee_php ?? 0))
    let status: TournamentRegistrationStatus
    let inviteCode: string | null = null
    let waitlistPos: number | null = null
    let feeAmount: number
    let platformFee = platFee
    let holdExpiresAt: string | null = null

    if (mode === 'create_invite' || mode === 'free_agent' || mode === 'partner_code') {
      if (isFull && !waitlistEnabled) throw new Error('This division is full')
      status = 'pending_partner'
      feeAmount = computeRegistrationFee(t, true) + platFee
      if (mode !== 'free_agent') inviteCode = generateInviteCode(db)
    } else {
      feeAmount = computeRegistrationFee(t, Boolean(partnerMemberId)) + platFee
      if (isFull) {
        if (!waitlistEnabled) throw new Error('This division is full')
        status = 'waitlisted'
        feeAmount = 0
        platformFee = 0
        waitlistPos = nextWaitlistPosition(db, t.id)
      } else if (feeAmount > 0) {
        status = 'pending_payment'
        holdExpiresAt = new Date(nowMs + EVENT_HOLD_MINUTES * 60000).toISOString()
      } else {
        status = 'confirmed'
        platformFee = 0
      }
    }

    const now = new Date(nowMs).toISOString()
    const reg: DemoTournamentRegistration = {
      id: uid('treg'),
      club_id: t.club_id,
      tournament_id: t.id,
      member_id: memberId,
      partner_member_id: partnerMemberId,
      invited_member_id: invitedMemberId,
      team_name: teamName,
      is_free_agent: mode === 'free_agent',
      invite_code: inviteCode,
      status,
      fee_amount: feeAmount,
      platform_fee_php: platformFee,
      hold_expires_at: holdExpiresAt,
      offer_expires_at: null,
      confirm_by: null,
      payment_method_id: null,
      payment_reference: null,
      payment_submitted_at: null,
      confirmed_at: status === 'confirmed' ? now : null,
      confirmed_by: null,
      decision_reason: null,
      transaction_id: null,
      waitlist_position: waitlistPos,
      created_at: now,
      updated_at: now,
    }
    db.clubTournamentRegistrations!.push(reg)
    if (status === 'confirmed') materializeConfirmedRegistration(db, reg)
    save(db)
    return { registration: toRegistrationSummary(db, reg), tournament: buildSummary(db, t) }
  },

  joinTournamentInvite(inviteCode: string): TournamentRegistrationResult {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    if (!db.sessionUserId) throw new Error('Please sign in to join this team')
    if (isPlatformSuperadmin(db, db.sessionUserId)) {
      throw new Error('Platform accounts cannot register for club tournaments')
    }
    const cleanCode = tidyText(inviteCode).toUpperCase()
    if (!cleanCode) throw new Error('Enter a team invite code')

    const reg = (db.clubTournamentRegistrations ?? []).find(
      (r) => r.invite_code === cleanCode && r.status === 'pending_partner',
    )
    if (!reg) throw new Error('Invite code is invalid or already used')

    const t = (db.clubTournaments ?? []).find((row) => row.id === reg.tournament_id && row.club_id === reg.club_id)
    if (!t || t.status !== 'setup' || !t.registration_open || (t.is_published ?? true) === false) {
      throw new Error('Registration for this division is no longer open')
    }
    const nowMs = Date.now()
    if (t.registration_closes_at && nowMs > new Date(t.registration_closes_at).getTime()) {
      throw new Error('Registration deadline has passed')
    }

    const partnerId = requireTournamentEligibility(db, t, db.sessionUserId)
    sweepTournamentRegistrations(db, t, nowMs)
    if (partnerId === reg.member_id) throw new Error('You cannot join your own team invite')
    if (reg.invited_member_id && reg.invited_member_id !== partnerId) throw new Error('Invite code is invalid or already used')

    const duplicate = (db.clubTournamentRegistrations ?? []).some(
      (r) => r.tournament_id === t.id && (r.member_id === partnerId || r.partner_member_id === partnerId) && !['rejected', 'expired', 'cancelled'].includes(r.status),
    ) || (db.clubTournamentEntries ?? []).some(
      (e) => e.club_id === t.club_id && e.tournament_id === t.id && e.member_id === partnerId,
    )
    if (duplicate) throw new Error('You are already registered in this division')

    const occupied = occupiedSlotCount(db, t, nowMs)
    const isFull = t.max_entries != null && occupied >= t.max_entries
    const platFee = Math.max(0, Number(t.platform_fee_php ?? 0))
    let fee = computeRegistrationFee(t, true) + platFee
    let platformFee = platFee
    let holdExp: string | null = null
    let nextStatus: TournamentRegistrationStatus
    let waitlistPos: number | null = null
    if (isFull) {
      if (t.waitlist_enabled === false) throw new Error('This division is full')
      nextStatus = 'waitlisted'
      fee = 0
      platformFee = 0
      waitlistPos = nextWaitlistPosition(db, t.id)
    } else if (fee > 0) {
      nextStatus = 'pending_payment'
      holdExp = new Date(nowMs + EVENT_HOLD_MINUTES * 60000).toISOString()
    } else {
      nextStatus = 'confirmed'
      platformFee = 0
    }

    const now = new Date(nowMs).toISOString()
    reg.partner_member_id = partnerId
    reg.is_free_agent = false
    reg.invite_code = null
    reg.status = nextStatus
    reg.fee_amount = fee
    reg.platform_fee_php = platformFee
    reg.hold_expires_at = holdExp
    reg.confirmed_at = nextStatus === 'confirmed' ? now : null
    reg.waitlist_position = waitlistPos
    reg.updated_at = now
    if (nextStatus === 'confirmed') materializeConfirmedRegistration(db, reg)
    save(db)
    return { registration: toRegistrationSummary(db, reg), tournament: buildSummary(db, t) }
  },

  claimTournamentOffer(registrationId: string): TournamentRegistrationResult {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    if (!db.sessionUserId || isPlatformSuperadmin(db, db.sessionUserId)) {
      throw new Error('Please sign in as a player')
    }
    const reg = (db.clubTournamentRegistrations ?? []).find((r) => r.id === registrationId)
    if (!reg) throw new Error('Registration not found')
    const callerMember = db.members.find((m) => m.club_id === reg.club_id && m.user_id === db.sessionUserId)
    if (!callerMember || (callerMember.id !== reg.member_id && callerMember.id !== reg.partner_member_id)) {
      throw new Error('Only the registered player or partner can claim this offer')
    }
    const t = (db.clubTournaments ?? []).find((row) => row.id === reg.tournament_id && row.club_id === reg.club_id)
    if (!t) throw new Error('Tournament not found')
    const nowMs = Date.now()
    sweepTournamentRegistrations(db, t, nowMs)
    if (reg.status !== 'offered') {
      save(db)
      throw new Error('Your offer is no longer available or has expired')
    }
    if (reg.fee_amount === 0) {
      reg.status = 'confirmed'
      reg.confirmed_at = new Date(nowMs).toISOString()
      reg.offer_expires_at = null
      reg.hold_expires_at = null
      materializeConfirmedRegistration(db, reg)
    } else {
      reg.status = 'pending_payment'
      reg.offer_expires_at = null
      reg.hold_expires_at = new Date(nowMs + EVENT_HOLD_MINUTES * 60000).toISOString()
    }
    reg.updated_at = new Date(nowMs).toISOString()
    save(db)
    return { registration: toRegistrationSummary(db, reg), tournament: buildSummary(db, t) }
  },

  submitTournamentPayment(registrationId: string, paymentReference: string, paymentMethodId?: string | null, paymentProofPath?: string | null): TournamentRegistration {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    if (!db.sessionUserId || isPlatformSuperadmin(db, db.sessionUserId)) {
      throw new Error('Please sign in as a player to submit payment')
    }
    const cleanRef = tidyText(paymentReference)
    if (cleanRef.length < 2 || cleanRef.length > 80) {
      throw new Error('Enter the payment reference number from your payment app (2 to 80 characters)')
    }
    const reg = (db.clubTournamentRegistrations ?? []).find((r) => r.id === registrationId)
    if (!reg) throw new Error('Registration not found')
    const callerMember = db.members.find((m) => m.club_id === reg.club_id && m.user_id === db.sessionUserId)
    if (!callerMember || (callerMember.id !== reg.member_id && callerMember.id !== reg.partner_member_id)) {
      throw new Error('Only the registered player or partner can submit payment')
    }
    if (callerMember.status === 'suspended') {
      throw new Error('Your account at this club is on hold. Ask the desk.')
    }
    const t = (db.clubTournaments ?? []).find((row) => row.id === reg.tournament_id && row.club_id === reg.club_id)
    if (!t || t.status !== 'setup') throw new Error('Payments cannot be submitted after the division starts')
    if (reg.status === 'awaiting_confirmation') {
      throw new Error('You already sent a payment reference for this registration')
    }
    if (reg.status !== 'pending_payment') {
      throw new Error('This registration is not awaiting payment')
    }
    const nowMs = Date.now()
    if (reg.hold_expires_at && new Date(reg.hold_expires_at).getTime() <= nowMs) {
      sweepTournamentRegistrations(db, t, nowMs)
      save(db)
      throw new Error('Your 15 minutes to pay ran out, so your place was released.')
    }
    const methodId = paymentMethodId ?? null
    if (methodId && !(db.clubPaymentMethods ?? []).some((pm) => pm.id === methodId && pm.club_id === reg.club_id && pm.is_active)) {
      throw new Error('Selected payment method is not available for this club')
    }
    const refUsed = (db.clubTournamentRegistrations ?? []).some((r) =>
      r.club_id === reg.club_id && r.id !== reg.id && (r.status === 'awaiting_confirmation' || r.status === 'confirmed')
      && (r.payment_reference ?? '').toUpperCase() === cleanRef.toUpperCase())
    if (refUsed) throw new Error('That payment reference was already used. Check the number from your payment app.')
    const startMs = t.scheduled_at ? new Date(t.scheduled_at).getTime() : Number.NaN
    const confirmByMs = Number.isFinite(startMs) && startMs > nowMs
      ? Math.min(nowMs + 72 * 3600000, startMs)
      : nowMs + 72 * 3600000
    const now = new Date(nowMs).toISOString()
    reg.status = 'awaiting_confirmation'
    reg.payment_method_id = methodId
    reg.payment_reference = cleanRef
    reg.payment_proof_path = paymentProofPath ?? null
    reg.payment_submitted_at = now
    reg.confirm_by = new Date(confirmByMs).toISOString()
    reg.hold_expires_at = null
    reg.updated_at = now
    save(db)
    return toRegistrationSummary(db, reg)
  },

  withdrawTournamentRegistration(registrationId: string): TournamentRegistration {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    if (!db.sessionUserId || isPlatformSuperadmin(db, db.sessionUserId)) {
      throw new Error('Sign in to withdraw your registration')
    }
    const reg = (db.clubTournamentRegistrations ?? []).find((r) => r.id === registrationId)
    if (!reg) throw new Error('Registration not found')
    const callerMember = db.members.find((m) => m.club_id === reg.club_id && m.user_id === db.sessionUserId)
    if (!callerMember || (callerMember.id !== reg.member_id && callerMember.id !== reg.partner_member_id)) {
      throw new Error('Only the registered player or partner can withdraw')
    }
    const t = (db.clubTournaments ?? []).find((row) => row.id === reg.tournament_id && row.club_id === reg.club_id)
    if (!t || t.status !== 'setup') throw new Error('Cannot withdraw after the tournament has started')
    if (reg.status === 'awaiting_confirmation') {
      throw new Error('Your payment was already sent and is waiting for club staff to confirm. Ask the desk if you need help.')
    }
    if (reg.status === 'cancelled' || reg.status === 'rejected' || reg.status === 'expired') {
      throw new Error('Registration is already closed')
    }
    if (reg.status === 'confirmed') dematerializeRegistration(db, reg)
    reg.status = 'cancelled'
    reg.waitlist_position = null
    reg.hold_expires_at = null
    reg.offer_expires_at = null
    reg.invite_code = null
    reg.updated_at = todayISO()
    sweepTournamentRegistrations(db, t)
    save(db)
    return toRegistrationSummary(db, reg)
  },

  myTournamentRegistrations(): MyTournamentRegistration[] {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    if (!db.sessionUserId || isPlatformSuperadmin(db, db.sessionUserId)) {
      throw new Error('Sign in to view your registrations')
    }
    const myMemberIds = new Set(
      db.members.filter((m) => m.user_id === db.sessionUserId).map((m) => m.id),
    )
    return (db.clubTournamentRegistrations ?? [])
      .filter((r) => r.status !== 'cancelled' && (myMemberIds.has(r.member_id) || (r.partner_member_id && myMemberIds.has(r.partner_member_id))))
      .map((r): MyTournamentRegistration | null => {
        const t = (db.clubTournaments ?? []).find((row) => row.id === r.tournament_id && row.club_id === r.club_id)
        const c = db.clubs.find((row) => row.id === r.club_id)
        if (!t || !c || t.status === 'cancelled') return null
        const ev = t.event_id ? (db.clubTournamentEvents ?? []).find((row) => row.id === t.event_id && row.club_id === r.club_id) : undefined
        return {
          ...toRegistrationSummary(db, r),
          club_slug: c.slug,
          club_name: c.name,
          tournament_title: t.title,
          division_label: t.division_label ?? null,
          event_id: t.event_id ?? null,
          event_title: ev?.title ?? null,
          tournament_status: t.status,
          scheduled_at: t.scheduled_at ?? ev?.scheduled_at ?? null,
        }
      })
      .filter((row): row is MyTournamentRegistration => row !== null)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
  },

  listTournamentRegistrations(tournamentId: string): TournamentRegistration[] {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    const { club } = requireClubStaffOrAdmin(db)
    const t = (db.clubTournaments ?? []).find((row) => row.id === tournamentId && row.club_id === club.id)
    if (!t) throw new Error('Tournament not found')
    return sortRegistrations(
      (db.clubTournamentRegistrations ?? []).filter((r) => r.club_id === club.id && r.tournament_id === t.id),
    ).map((r) => toRegistrationSummary(db, r))
  },

  decideTournamentRegistration(
    registrationId: string,
    decision: TournamentRegistrationDecision,
    reason?: string | null,
  ): TournamentRegistrationDecisionResult {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    const { club, role } = requireClubStaffOrAdmin(db)
    if (!['confirm', 'promote', 'reject'].includes(decision)) {
      throw new Error('Choose confirm, promote, or reject')
    }
    const cleanReason = tidyText(reason) || null
    if (cleanReason && cleanReason.length > 200) throw new Error('Reason is limited to 200 characters')

    const reg = (db.clubTournamentRegistrations ?? []).find((r) => r.id === registrationId && r.club_id === club.id)
    if (!reg) throw new Error('Registration not found')
    const callerMember = db.members.find((m) => m.club_id === club.id && m.user_id === db.sessionUserId)
    if (callerMember && (callerMember.id === reg.member_id || callerMember.id === reg.partner_member_id)) {
      throw new Error('Another staff member or an admin must decide your own registration')
    }
    const t = (db.clubTournaments ?? []).find((row) => row.id === reg.tournament_id && row.club_id === club.id)
    if (!t || t.status !== 'setup') throw new Error('Registrations can only be updated before the tournament starts')
    if (role === 'staff' && t.venue_id) {
      const hasGrant = (db.staffVenueGrants ?? []).some(
        (g) => g.club_id === club.id && g.user_id === db.sessionUserId && g.venue_id === t.venue_id && g.is_active,
      )
      if (!hasGrant) throw new Error('Only staff assigned to this location can decide payments')
    }

    const nowMs = Date.now()
    sweepTournamentRegistrations(db, t, nowMs)
    const now = new Date(nowMs).toISOString()
    if (decision === 'confirm') {
      if (!['awaiting_confirmation', 'pending_payment', 'waitlisted'].includes(reg.status)) {
        throw new Error('This registration cannot be confirmed in its current state')
      }
      const wasWaitlisted = reg.status === 'waitlisted'
      const capUsed = wasWaitlisted ? occupiedSlotCount(db, t, nowMs) : confirmedSlotCount(db, t)
      if (t.max_entries != null && capUsed >= t.max_entries) {
        throw new Error('Division is already at capacity')
      }
      if (wasWaitlisted) {
        const baseFee = computeRegistrationFee(t, Boolean(reg.partner_member_id))
        const platFee = Math.max(0, Number(t.platform_fee_php ?? 0))
        const totalFee = baseFee + platFee
        reg.fee_amount = totalFee
        reg.platform_fee_php = totalFee > 0 ? platFee : 0
      }
      let txId = reg.transaction_id
      if (reg.fee_amount > 0 && !txId) {
        txId = uid('tx')
        db.transactions.unshift({
          id: txId,
          club_id: club.id,
          venue_id: t.venue_id,
          verification_status: 'unverified',
          member_id: reg.member_id,
          amount: reg.fee_amount,
          service_fee: Number(reg.platform_fee_php ?? 0),
          type: 'other',
          description: `${t.title} entry fee${reg.payment_reference ? ` · Ref ${reg.payment_reference}` : ''}`.slice(0, 200),
          created_at: now,
          created_by: db.sessionUserId,
        })
      }
      reg.status = 'confirmed'
      reg.confirmed_at = now
      reg.confirmed_by = db.sessionUserId
      reg.transaction_id = txId
      reg.hold_expires_at = null
      reg.offer_expires_at = null
      reg.waitlist_position = null
      reg.decision_reason = null
      reg.updated_at = now
      materializeConfirmedRegistration(db, reg)
      notifyTournamentMember(db, club.id, t.venue_id, reg.member_id, 'Tournament entry confirmed', `Your entry for ${t.title} is confirmed!`)
      notifyTournamentMember(db, club.id, t.venue_id, reg.partner_member_id, 'Tournament entry confirmed', `Your team entry for ${t.title} is confirmed!`)
    } else if (decision === 'promote') {
      if (reg.status !== 'waitlisted' && reg.status !== 'offered') {
        throw new Error('Only waitlisted or offered registrations can be promoted')
      }
      const wasOffered = reg.status === 'offered'
      const occupied = occupiedSlotCount(db, t, nowMs) - (wasOffered ? 1 : 0)
      if (t.max_entries != null && occupied >= t.max_entries) {
        throw new Error('Division is still at capacity')
      }
      const baseFee = computeRegistrationFee(t, Boolean(reg.partner_member_id))
      const platFee = Math.max(0, Number(t.platform_fee_php ?? 0))
      const totalFee = baseFee + platFee
      reg.waitlist_position = null
      reg.offer_expires_at = null
      reg.updated_at = now
      if (totalFee > 0) {
        reg.status = 'pending_payment'
        reg.fee_amount = totalFee
        reg.platform_fee_php = platFee
        reg.hold_expires_at = new Date(nowMs + EVENT_HOLD_MINUTES * 60000).toISOString()
      } else {
        reg.status = 'confirmed'
        reg.fee_amount = 0
        reg.platform_fee_php = 0
        reg.confirmed_at = now
        reg.confirmed_by = db.sessionUserId
        materializeConfirmedRegistration(db, reg)
      }
    } else {
      if (reg.status === 'rejected' || reg.status === 'cancelled' || reg.status === 'expired') {
        throw new Error('Registration is already closed')
      }
      if (reg.status === 'confirmed') dematerializeRegistration(db, reg)
      reg.status = 'rejected'
      reg.decision_reason = cleanReason
      reg.hold_expires_at = null
      reg.offer_expires_at = null
      reg.waitlist_position = null
      reg.invite_code = null
      reg.updated_at = now
      notifyTournamentMember(db, club.id, t.venue_id, reg.member_id, 'Tournament payment not confirmed', `Your entry for ${t.title} was declined${cleanReason ? `: ${cleanReason}` : '.'}`)
      notifyTournamentMember(db, club.id, t.venue_id, reg.partner_member_id, 'Tournament payment not confirmed', `Your team entry for ${t.title} was declined${cleanReason ? `: ${cleanReason}` : '.'}`)
      sweepTournamentRegistrations(db, t, nowMs)
    }
    auditIfSuperadmin(db, 'tournament.registration_decide', club.id, {
      tournament_id: t.id,
      registration_id: reg.id,
      decision,
    })
    save(db)
    return {
      registration: toRegistrationSummary(db, reg),
      detail: buildAuthenticatedDetail(db, club, t),
    }
  },

  pairTournamentFreeAgents(
    tournamentId: string,
    reg1Id: string,
    reg2Id: string,
    teamName?: string | null,
  ): TournamentRegistrationDecisionResult {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    const { club } = requireClubStaffOrAdmin(db)
    if (!reg1Id || !reg2Id || reg1Id === reg2Id) {
      throw new Error('Select two distinct free-agent registrations to pair')
    }
    const cleanTeamName = tidyText(teamName) || null
    if (cleanTeamName && cleanTeamName.length > 80) throw new Error('Team name is limited to 80 characters')
    const t = (db.clubTournaments ?? []).find((row) => row.id === tournamentId && row.club_id === club.id)
    if (!t) throw new Error('Tournament not found')
    if (t.status !== 'setup' || t.team_size !== 2) {
      throw new Error('Free agents can only be paired in a doubles division during setup')
    }
    const r1 = (db.clubTournamentRegistrations ?? []).find((r) => r.id === reg1Id && r.club_id === club.id && r.tournament_id === t.id)
    const r2 = (db.clubTournamentRegistrations ?? []).find((r) => r.id === reg2Id && r.club_id === club.id && r.tournament_id === t.id)
    if (!r1 || !r2) throw new Error('Both free-agent registrations must belong to this division')
    if (!r1.is_free_agent || !r2.is_free_agent || r1.status !== 'pending_partner' || r2.status !== 'pending_partner') {
      throw new Error('Both registrations must be waiting free agents')
    }
    if (r1.partner_member_id || r2.partner_member_id || r1.member_id === r2.member_id) {
      throw new Error('Selected registrations cannot be paired together')
    }

    const nowMs = Date.now()
    sweepTournamentRegistrations(db, t, nowMs)
    const occupied = occupiedSlotCount(db, t, nowMs)
    const isFull = t.max_entries != null && occupied >= t.max_entries
    const platFee = Math.max(0, Number(t.platform_fee_php ?? 0))
    let fee = computeRegistrationFee(t, true) + platFee
    let platformFee = platFee
    let holdExp: string | null = null
    let nextStatus: TournamentRegistrationStatus
    let waitlistPos: number | null = null
    if (isFull) {
      if (t.waitlist_enabled === false) throw new Error('This division is full')
      nextStatus = 'waitlisted'
      fee = 0
      platformFee = 0
      waitlistPos = nextWaitlistPosition(db, t.id)
    } else if (fee > 0) {
      nextStatus = 'pending_payment'
      holdExp = new Date(nowMs + EVENT_HOLD_MINUTES * 60000).toISOString()
    } else {
      nextStatus = 'confirmed'
      platformFee = 0
    }

    const now = new Date(nowMs).toISOString()
    r2.status = 'cancelled'
    r2.is_free_agent = false
    r2.decision_reason = 'Paired with partner'
    r2.updated_at = now

    r1.partner_member_id = r2.member_id
    r1.is_free_agent = false
    r1.invite_code = null
    r1.team_name = cleanTeamName ?? r1.team_name
    r1.status = nextStatus
    r1.fee_amount = fee
    r1.platform_fee_php = platformFee
    r1.hold_expires_at = holdExp
    r1.confirmed_at = nextStatus === 'confirmed' ? now : null
    r1.waitlist_position = waitlistPos
    r1.updated_at = now
    if (nextStatus === 'confirmed') materializeConfirmedRegistration(db, r1)
    auditIfSuperadmin(db, 'tournament.free_agents_pair', club.id, {
      tournament_id: t.id,
      registration_id: r1.id,
    })
    save(db)
    return {
      registration: toRegistrationSummary(db, r1),
      detail: buildAuthenticatedDetail(db, club, t),
    }
  },

  startLiveMatch(input: StartLiveMatchInput): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, input.tournament_id)
    const mode = (input.scoring_mode ?? 'rally').trim().toLowerCase() as LiveScoringMode
    if (mode !== 'rally' && mode !== 'side_out') {
      throw new Error('Choose rally or side-out scoring')
    }
    const target = Number(input.target_points ?? 11) as LiveTargetPoints
    if (target !== 11 && target !== 15 && target !== 21) {
      throw new Error('Target points must be 11, 15, or 21')
    }
    const serve = (input.serving_side ?? 'a').trim().toLowerCase()
    if (serve !== 'a' && serve !== 'b') {
      throw new Error('Choose Team A or Team B to serve first')
    }
    if (tournament.status !== 'live') {
      throw new Error('Start the tournament before scoring live matches')
    }
    const match = (db.clubTournamentMatches ?? []).find(
      (m) => m.id === input.match_id && m.tournament_id === tournament.id && m.club_id === club.id,
    )
    if (!match) throw new Error('Tournament match not found')
    if (match.status !== 'ready' && match.status !== 'playing') {
      throw new Error('Only an active or ready match can start live scoring')
    }
    const aLen = (match.team_a_entry_ids ?? match.team_a_player_ids ?? []).length
    const bLen = (match.team_b_entry_ids ?? match.team_b_player_ids ?? []).length
    if (aLen !== tournament.team_size || bLen !== tournament.team_size) {
      throw new Error('Both teams must be set before starting live scoring')
    }

    const courtId = input.court_id ?? match.court_id ?? null
    if (courtId) {
      const court = db.courts.find((c) => c.id === courtId && c.club_id === club.id)
      if (!court) throw new Error('Court not found in this club')
      if (tournament.venue_id && court.venue_id && court.venue_id !== tournament.venue_id) {
        throw new Error('Court belongs to another venue')
      }
      if (
        (db.clubTournamentMatches ?? []).some(
          (om) =>
            om.club_id === club.id
            && om.tournament_id === tournament.id
            && om.id !== match.id
            && om.status === 'playing'
            && om.court_id === courtId,
        )
      ) {
        throw new Error('That court already has a live match in progress')
      }
    }

    const now = todayISO()
    match.status = 'playing'
    match.court_id = courtId
    match.live_scoring_mode = mode
    match.live_target_points = target
    match.live_win_by_two = input.win_by_two ?? true
    match.live_score_a = 0
    match.live_score_b = 0
    match.live_set_number = 1
    match.live_sets_a = 0
    match.live_sets_b = 0
    match.live_completed_sets = []
    match.live_serving_side = serve
    match.live_server_number = mode === 'side_out' && tournament.team_size === 2 ? 2 : 1
    match.live_history = []
    match.live_started_at = now
    match.live_updated_at = now
    match.live_scorer_id = db.sessionUserId ?? null

    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  recordLivePoint(tournamentId: string, matchId: string, action: LivePointAction): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, tournamentId)
    if (!['rally_a', 'rally_b', 'point_a', 'point_b', 'switch_serve', 'end_set'].includes(action)) {
      throw new Error('Unknown live score action')
    }
    if (tournament.status !== 'live') throw new Error('Tournament is not live')
    const match = (db.clubTournamentMatches ?? []).find(
      (m) => m.id === matchId && m.tournament_id === tournament.id && m.club_id === club.id,
    )
    if (!match) throw new Error('Tournament match not found')
    if (match.status !== 'playing') throw new Error('Start live scoring before updating the score')

    const mode: LiveScoringMode = match.live_scoring_mode ?? 'rally'
    let a = Number(match.live_score_a ?? 0)
    let b = Number(match.live_score_b ?? 0)
    let setNumber = Number(match.live_set_number ?? 1)
    let setsA = Number(match.live_sets_a ?? 0)
    let setsB = Number(match.live_sets_b ?? 0)
    const completedSets = (match.live_completed_sets ?? []).map((s) => ({ a: Number(s.a), b: Number(s.b) }))
    let servingSide: 'a' | 'b' = match.live_serving_side ?? 'a'
    let serverNumber: 1 | 2 = match.live_server_number ?? 1

    const snapshot: DemoLiveMatchSnapshot = {
      a,
      b,
      set_number: setNumber,
      sets_a: setsA,
      sets_b: setsB,
      completed_sets: completedSets.map((s) => ({ ...s })),
      serving_side: servingSide,
      server_number: serverNumber,
    }

    if (action === 'rally_a') {
      if (mode === 'rally') {
        a += 1
        servingSide = 'a'
        serverNumber = 1
      } else if (servingSide === 'a') {
        a += 1
      } else if (tournament.team_size === 2 && serverNumber === 1) {
        serverNumber = 2
      } else {
        servingSide = 'a'
        serverNumber = 1
      }
    } else if (action === 'rally_b') {
      if (mode === 'rally') {
        b += 1
        servingSide = 'b'
        serverNumber = 1
      } else if (servingSide === 'b') {
        b += 1
      } else if (tournament.team_size === 2 && serverNumber === 1) {
        serverNumber = 2
      } else {
        servingSide = 'b'
        serverNumber = 1
      }
    } else if (action === 'point_a') {
      a += 1
    } else if (action === 'point_b') {
      b += 1
    } else if (action === 'switch_serve') {
      if (mode === 'side_out' && tournament.team_size === 2) {
        if (servingSide === 'a' && serverNumber === 1) serverNumber = 2
        else if (servingSide === 'a' && serverNumber === 2) {
          servingSide = 'b'
          serverNumber = 1
        } else if (servingSide === 'b' && serverNumber === 1) serverNumber = 2
        else {
          servingSide = 'a'
          serverNumber = 1
        }
      } else {
        servingSide = servingSide === 'a' ? 'b' : 'a'
        serverNumber = 1
      }
    } else if (action === 'end_set') {
      if ((tournament.match_format ?? 'single_game') !== 'best_of_3') {
        throw new Error('Set breaks are only used in Best-of-3 matches')
      }
      if (a === b) throw new Error('A set cannot end in a tie')
      if (setsA >= 2 || setsB >= 2 || setNumber >= 3) {
        throw new Error('Match is won — tap Finish match to submit')
      }
      if (a > b) setsA += 1
      else setsB += 1
      if (setsA >= 2 || setsB >= 2) {
        throw new Error('Match is won — tap Finish match to submit')
      }
      completedSets.push({ a, b })
      setNumber += 1
      a = 0
      b = 0
      servingSide = servingSide === 'a' ? 'b' : 'a'
      serverNumber = mode === 'side_out' && tournament.team_size === 2 ? 2 : 1
    }

    if (a > 99 || b > 99) throw new Error('Score limit reached')

    const nextHistory = [...(match.live_history ?? []).slice(-39), snapshot]
    match.live_score_a = a
    match.live_score_b = b
    match.live_set_number = setNumber
    match.live_sets_a = setsA
    match.live_sets_b = setsB
    match.live_completed_sets = completedSets
    match.live_serving_side = servingSide
    match.live_server_number = serverNumber
    match.live_history = nextHistory
    match.live_updated_at = todayISO()
    match.live_scorer_id = db.sessionUserId ?? null

    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  undoLivePoint(tournamentId: string, matchId: string): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, tournamentId)
    if (tournament.status !== 'live') throw new Error('Tournament is not live')
    const match = (db.clubTournamentMatches ?? []).find(
      (m) => m.id === matchId && m.tournament_id === tournament.id && m.club_id === club.id,
    )
    if (!match) throw new Error('Tournament match not found')
    if (match.status !== 'playing') throw new Error('Undo is only available during a live match')

    const history = match.live_history ?? []
    if (history.length === 0) throw new Error('Nothing to undo')
    const prev = history[history.length - 1]
    match.live_score_a = prev.a
    match.live_score_b = prev.b
    match.live_set_number = prev.set_number
    match.live_sets_a = prev.sets_a
    match.live_sets_b = prev.sets_b
    match.live_completed_sets = prev.completed_sets.map((s) => ({ ...s }))
    match.live_serving_side = prev.serving_side
    match.live_server_number = prev.server_number
    match.live_history = history.slice(0, -1)
    match.live_updated_at = todayISO()
    match.live_scorer_id = db.sessionUserId ?? null

    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  resetLiveMatch(tournamentId: string, matchId: string): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, tournamentId)
    if (tournament.status !== 'live') throw new Error('Tournament is not live')
    const match = (db.clubTournamentMatches ?? []).find(
      (m) => m.id === matchId && m.tournament_id === tournament.id && m.club_id === club.id,
    )
    if (!match) throw new Error('Tournament match not found')
    if (match.status !== 'playing') throw new Error('Only a live match can be reset')

    const mode: LiveScoringMode = match.live_scoring_mode ?? 'rally'
    match.status = 'ready'
    match.live_score_a = 0
    match.live_score_b = 0
    match.live_set_number = 1
    match.live_sets_a = 0
    match.live_sets_b = 0
    match.live_completed_sets = []
    match.live_server_number = mode === 'side_out' && tournament.team_size === 2 ? 2 : 1
    match.live_history = []
    match.live_started_at = null
    match.live_updated_at = null
    match.live_scorer_id = null
    match.is_featured_on_tv = false

    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  finalizeLiveMatch(tournamentId: string, matchId: string): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, tournamentId)
    if (tournament.status !== 'live') throw new Error('Tournament is not live')
    const match = (db.clubTournamentMatches ?? []).find(
      (m) => m.id === matchId && m.tournament_id === tournament.id && m.club_id === club.id,
    )
    if (!match) throw new Error('Tournament match not found')
    if (match.status !== 'playing') throw new Error('Start live scoring before finishing the match')

    const liveA = Number(match.live_score_a ?? 0)
    const liveB = Number(match.live_score_b ?? 0)

    if ((tournament.match_format ?? 'single_game') === 'single_game') {
      if (liveA === liveB) throw new Error('Scores cannot be tied when finishing a match')
      const winnerSide: 'a' | 'b' = liveA > liveB ? 'a' : 'b'
      scoreTournamentMatchInDb(db, club, tournament, {
        tournament_id: tournament.id,
        match_id: match.id,
        winner_side: winnerSide,
        score_a: liveA,
        score_b: liveB,
        court_id: match.court_id,
        is_walkover: false,
      })
    } else {
      const allSets = (match.live_completed_sets ?? []).map((s) => ({ a: Number(s.a), b: Number(s.b) }))
      if (liveA > 0 || liveB > 0) {
        if (liveA === liveB) throw new Error('Current set cannot end in a tie when finishing')
        allSets.push({ a: liveA, b: liveB })
      }
      let setsA = 0
      let setsB = 0
      for (const s of allSets) {
        if (s.a > s.b) setsA += 1
        else if (s.b > s.a) setsB += 1
      }
      if (!((setsA === 2 && setsB <= 1) || (setsB === 2 && setsA <= 1))) {
        throw new Error('Best-of-3 requires a team to win 2 sets before finishing')
      }
      const winnerSide: 'a' | 'b' = setsA > setsB ? 'a' : 'b'
      scoreTournamentMatchInDb(db, club, tournament, {
        tournament_id: tournament.id,
        match_id: match.id,
        winner_side: winnerSide,
        set_scores: allSets,
        court_id: match.court_id,
        is_walkover: false,
      })
    }

    match.is_featured_on_tv = false
    match.live_updated_at = todayISO()
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  setFeaturedLiveMatch(tournamentId: string, matchId: string, featured = true): TournamentDetail {
    const db = load()
    const { club, tournament } = requireTournamentScorer(db, tournamentId)
    const match = (db.clubTournamentMatches ?? []).find(
      (m) => m.id === matchId && m.tournament_id === tournament.id && m.club_id === club.id,
    )
    if (!match) throw new Error('Tournament match not found')

    if (featured) {
      if (match.status !== 'playing') {
        throw new Error('Only a live match in progress can be featured on the TV board')
      }
      for (const other of db.clubTournamentMatches ?? []) {
        if (other.club_id === club.id && other.id !== match.id && other.is_featured_on_tv) {
          other.is_featured_on_tv = false
        }
      }
      match.is_featured_on_tv = true
    } else {
      match.is_featured_on_tv = false
    }
    match.live_updated_at = todayISO()
    save(db)
    return buildAuthenticatedDetail(db, club, tournament)
  },

  publicClubLiveScoreboard(slug: string, venueId?: string | null): PublicClubLiveScoreboard | null {
    const db = load()
    ensureTournamentEntriesMigrated(db)
    const club = activePublicClubBySlug(db, slug)
    if (!club) return null

    const cleanVenue = venueId?.trim() || null
    const eventsById = new Map(
      (db.clubTournamentEvents ?? [])
        .filter((e) => e.club_id === club.id)
        .map((e) => [e.id, e]),
    )
    const relevantTournaments = new Map(
      (db.clubTournaments ?? [])
        .filter((t) => t.club_id === club.id && (t.status === 'live' || t.status === 'completed'))
        .map((t) => [t.id, t]),
    )
    const teamsById = new Map(
      (db.clubTournamentTeams ?? [])
        .filter((tt) => tt.club_id === club.id)
        .map((tt) => [tt.id, tt]),
    )
    const entriesById = new Map(
      (db.clubTournamentEntries ?? [])
        .filter((e) => e.club_id === club.id)
        .map((e) => [e.id, e]),
    )
    const courtsById = new Map(
      db.courts
        .filter((c) => c.club_id === club.id)
        .map((c) => [c.id, c]),
    )
    const venuesById = new Map(
      (db.venues ?? [])
        .filter((v) => v.club_id === club.id)
        .map((v) => [v.id, v]),
    )

    const roundsByTour = new Map<string, { main: number; loser: number }>()
    for (const [tourId] of relevantTournaments) {
      const rows = (db.clubTournamentMatches ?? []).filter(
        (m) => m.club_id === club.id && m.tournament_id === tourId && m.status !== 'voided',
      )
      const mainNums = rows.filter((m) => (m.stage ?? 'main') === 'main' || m.stage === 'winners').map((m) => m.round_number)
      const allNums = rows.map((m) => m.round_number)
      const loserNums = rows.filter((m) => m.stage === 'losers').map((m) => m.round_number)
      roundsByTour.set(tourId, {
        main: Math.max(1, ...(mainNums.length > 0 ? mainNums : allNums)),
        loser: Math.max(1, ...loserNums),
      })
    }

    const toPublicMatch = (m: DemoTournamentMatch): PublicLiveScoreboardMatch => {
      const t = relevantTournaments.get(m.tournament_id)!
      const ev = t.event_id ? eventsById.get(t.event_id) : undefined
      const court = m.court_id ? courtsById.get(m.court_id) : undefined
      const teamA = m.team_a_id ? teamsById.get(m.team_a_id) : undefined
      const teamB = m.team_b_id ? teamsById.get(m.team_b_id) : undefined
      const stage = (m.stage ?? 'main') as TournamentMatchStage
      const roundCounts = roundsByTour.get(t.id) ?? { main: 1, loser: 1 }
      const totalForLabel = stage === 'losers' ? roundCounts.loser : roundCounts.main
      const aEntries = m.team_a_entry_ids ?? []
      const bEntries = m.team_b_entry_ids ?? []

      const resolvedVenueId = court?.venue_id ?? t.venue_id ?? null

      return {
        id: m.id,
        tournament_id: t.id,
        tournament_title: t.title,
        division_label: t.division_label ?? null,
        event_id: t.event_id ?? null,
        event_title: ev?.title ?? null,
        format: t.format,
        team_size: t.team_size,
        match_format: t.match_format ?? 'single_game',
        round_label: roundLabel(t.format, stage, m.pool_label, m.round_number, totalForLabel, m.match_order),
        stage,
        pool_label: m.pool_label ?? null,
        court_id: m.court_id,
        court_name: court?.name ?? null,
        venue_id: resolvedVenueId,
        venue_name: (resolvedVenueId ? venuesById.get(resolvedVenueId)?.name : null) ?? null,
        team_a_name: teamA?.name ?? null,
        team_b_name: teamB?.name ?? null,
        team_a_seed: teamA?.seed ?? null,
        team_b_seed: teamB?.seed ?? null,
        team_a_players: aEntries
          .map((id) => entriesById.get(id))
          .filter((e): e is DemoTournamentEntry => Boolean(e))
          .map((e) => toCompatPlayerSummary(db, club.id, e)),
        team_b_players: bEntries
          .map((id) => entriesById.get(id))
          .filter((e): e is DemoTournamentEntry => Boolean(e))
          .map((e) => toCompatPlayerSummary(db, club.id, e)),
        status: m.status,
        winner_side: m.winner_side,
        score_a: m.score_a,
        score_b: m.score_b,
        set_scores: m.set_scores ?? null,
        is_walkover: Boolean(m.is_walkover),
        completed_at: m.completed_at,
        ...liveMatchFields(m),
      }
    }

    const matchesForVenue = (db.clubTournamentMatches ?? []).filter((m) => {
      if (m.club_id !== club.id) return false
      const t = relevantTournaments.get(m.tournament_id)
      if (!t) return false
      const court = m.court_id ? courtsById.get(m.court_id) : undefined
      const effectiveVenue = court?.venue_id ?? t.venue_id ?? null
      return !cleanVenue || effectiveVenue === cleanVenue
    })

    const liveMatches = matchesForVenue
      .filter((m) => relevantTournaments.get(m.tournament_id)?.status === 'live' && m.status === 'playing')
      .slice()
      .sort((a, b) => {
        const featDiff = (b.is_featured_on_tv ? 1 : 0) - (a.is_featured_on_tv ? 1 : 0)
        if (featDiff !== 0) return featDiff
        const ca = (a.court_id ? courtsById.get(a.court_id)?.name : null) ?? 'zzzz'
        const cb = (b.court_id ? courtsById.get(b.court_id)?.name : null) ?? 'zzzz'
        return ca.toLowerCase().localeCompare(cb.toLowerCase())
          || (a.live_started_at ?? '9999').localeCompare(b.live_started_at ?? '9999')
          || a.id.localeCompare(b.id)
      })
      .map(toPublicMatch)

    const featuredMatch = liveMatches.find((m) => m.is_featured_on_tv) ?? null

    const upNext = matchesForVenue
      .filter((m) => {
        const t = relevantTournaments.get(m.tournament_id)
        return (
          t?.status === 'live'
          && m.status === 'ready'
          && (m.team_a_entry_ids ?? []).length === t.team_size
          && (m.team_b_entry_ids ?? []).length === t.team_size
        )
      })
      .slice()
      .sort((a, b) => a.round_number - b.round_number || a.match_order - b.match_order || a.id.localeCompare(b.id))
      .slice(0, 8)
      .map(toPublicMatch)

    const recentResults = matchesForVenue
      .filter((m) => m.status === 'completed')
      .slice()
      .sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? '') || b.id.localeCompare(a.id))
      .slice(0, 6)
      .map(toPublicMatch)

    return {
      club: { id: club.id, slug: club.slug, name: club.name },
      updated_at: todayISO(),
      featured_match: featuredMatch,
      live_matches: liveMatches,
      up_next: upNext,
      recent_results: recentResults,
    }
  },

  platformTournamentRoster(clubId: string): Member[] {
    const db = load()
    requirePlatform(db)
    findClub(db, clubId)
    return db.members
      .filter((m) => m.club_id === clubId)
      .slice()
      .sort((a, b) => a.full_name.localeCompare(b.full_name) || a.id.localeCompare(b.id))
      .map((m) => ({
        ...m,
        email: null,
        phone: null,
      }))
  },
}
