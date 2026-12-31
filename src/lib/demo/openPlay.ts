import type {
  AddOpenPlayWalkInInput,
  CheckoutPaymentMethod,
  Court,
  CreateOpenPlaySeriesInput,
  CreateOpenPlaySeriesResult,
  EventEligibility,
  OpenPlayAvailableCourt,
  OpenPlayRegistration,
  OpenPlayRosterVisibility,
  OpenPlaySession,
  OpenPlaySkillLevelOption,
  OpenPlaySignup,
  PendingEventPayment,
  PublicOpenPlayDetail,
  PublicOpenPlayFilter,
  PublicOpenPlayListing,
  PublicOpenPlayRosterPlayer,
  SaveOpenPlayInput,
  SkillLevel,
  Venue,
} from '../../types'
import {
  DEFAULT_WAITLIST_OFFER_MINUTES,
  EVENT_HOLD_MINUTES,
  fmtDateTime,
  legacySkillLevelFromSelections,
  openPlayMatchesSkillFilter,
  resolveOpenPlaySkillLevels,
} from '../../types'

function normalizeSkillSelection(input: {
  skill_level?: SkillLevel
  skill_levels?: OpenPlaySkillLevelOption[]
  skill_level_other?: string | null
}): {
  skill_level: SkillLevel
  skill_levels: OpenPlaySkillLevelOption[]
  skill_level_other: string | null
} {
  const levels = resolveOpenPlaySkillLevels({
    skill_level: input.skill_level ?? 'all',
    skill_levels: input.skill_levels,
  })
  const hasOther = levels.includes('other')
  const trimmedOther = (input.skill_level_other ?? '').trim()
  if (hasOther && !trimmedOther) {
    throw new Error('Please specify the other skill level')
  }
  if (hasOther && trimmedOther.length > 60) {
    throw new Error('Other skill level is limited to 60 characters')
  }
  return {
    skill_level: legacySkillLevelFromSelections(levels),
    skill_levels: levels,
    skill_level_other: hasOther ? trimmedOther : null,
  }
}
import { activeClubBySlug, activeClubId, clubRoleFor, isPlatformSuperadmin } from './access'
import { tidyName } from './account'
import { isSlotFree, todayISO, uid } from './common'
import { nextMemberCode } from './member'
import type { DemoDB } from './model'
import { load, save } from './persistence'
import { audit, findClub, requirePlatform } from './platform'
import { publicClubProfileFor } from './clubProfile'

const ACTIVE_OP_STATUSES = new Set<OpenPlayRegistration['status']>([
  'holding',
  'awaiting_confirmation',
  'confirmed',
  'waitlisted',
  'offered',
])

/** Court ids an open play session reserves (multi-court aware, falls back to the legacy single court). */
function demoOpenPlayCourtIds(op: Pick<OpenPlaySession, 'court_id' | 'court_ids'>): string[] {
  if (op.court_ids && op.court_ids.length > 0) return op.court_ids
  return op.court_id ? [op.court_id] : []
}

function resolveRequestedCourtIds(input: Pick<SaveOpenPlayInput, 'court_id' | 'court_ids'>): string[] {
  const raw = input.court_ids != null ? input.court_ids : (input.court_id ? [input.court_id] : [])
  const out: string[] = []
  for (const id of raw) if (id && !out.includes(id)) out.push(id)
  return out
}

/** All-or-none check: every chosen court must belong to the venue, be in service, and be free. */
function assertDemoCourtsFree(
  db: DemoDB,
  clubId: string,
  venueId: string,
  courtIds: string[],
  startAt: string,
  endAt: string,
  ignoreOpenPlayId?: string,
) {
  for (const courtId of courtIds) {
    const court = db.courts.find((c) => c.id === courtId && c.club_id === clubId)
    if (!court) throw new Error('Court not found in this club')
    if (court.status === 'maintenance') throw new Error(`${court.name} is out of service. Pick another court.`)
    if (court.venue_id !== venueId) throw new Error(`${court.name} belongs to another location`)
    if (!isSlotFree(db, { courtId, start_at: startAt, end_at: endAt, ignoreOpenPlayId })) {
      throw new Error(`${court.name} is already reserved during that time. Pick another court or time.`)
    }
  }
}


function ensureOpRegs(db: DemoDB): OpenPlayRegistration[] {
  if (!db.openPlayRegistrations) db.openPlayRegistrations = []
  return db.openPlayRegistrations
}

function isOccupying(r: OpenPlayRegistration, nowMs = Date.now()): boolean {
  if (r.status === 'confirmed' || r.status === 'awaiting_confirmation') return true
  if (r.status === 'holding') return !r.hold_expires_at || new Date(r.hold_expires_at).getTime() > nowMs
  if (r.status === 'offered') return !r.offer_expires_at || new Date(r.offer_expires_at).getTime() > nowMs
  return false
}

function openPlayConfirmedCount(db: DemoDB, opId: string): number {
  const regs = ensureOpRegs(db).filter((r) => r.open_play_id === opId && r.status === 'confirmed')
  const regMemberIds = new Set(regs.map((r) => r.member_id))
  const legacyJoined = db.openPlaySignups.filter(
    (s) => s.open_play_id === opId && s.status === 'joined' && !regMemberIds.has(s.member_id),
  )
  return regs.length + legacyJoined.length
}

function openPlayOccupiedCount(db: DemoDB, opId: string, nowMs = Date.now()): number {
  const regs = ensureOpRegs(db).filter((r) => r.open_play_id === opId && isOccupying(r, nowMs))
  const regMemberIds = new Set(regs.map((r) => r.member_id))
  const legacyJoined = db.openPlaySignups.filter(
    (s) => s.open_play_id === opId && s.status === 'joined' && !regMemberIds.has(s.member_id),
  )
  return regs.length + legacyJoined.length
}

function notifyMember(db: DemoDB, clubId: string, venueId: string | undefined | null, memberId: string | null | undefined, title: string, body: string) {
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

function renumberOpenPlayWaitlist(db: DemoDB, opId: string) {
  const list = ensureOpRegs(db)
    .filter((r) => r.open_play_id === opId && r.status === 'waitlisted')
    .sort((a, b) => (a.waitlist_position ?? 999999) - (b.waitlist_position ?? 999999)
      || +new Date(a.created_at) - +new Date(b.created_at)
      || a.id.localeCompare(b.id))
  list.forEach((r, idx) => { r.waitlist_position = idx + 1 })
}

function sweepOpenPlay(db: DemoDB, op: OpenPlaySession, nowMs = Date.now()): boolean {
  const regs = ensureOpRegs(db)
  let changed = false

  for (const r of regs) {
    if (r.open_play_id !== op.id) continue
    const holdExpired = r.status === 'holding' && r.hold_expires_at && new Date(r.hold_expires_at).getTime() <= nowMs
    const offerExpired = r.status === 'offered' && r.offer_expires_at && new Date(r.offer_expires_at).getTime() <= nowMs
    if (holdExpired || offerExpired) {
      r.status = 'expired'
      r.hold_expires_at = null
      r.offer_expires_at = null
      r.waitlist_position = null
      r.updated_at = new Date(nowMs).toISOString()
      notifyMember(
        db,
        op.club_id ?? '',
        op.venue_id,
        r.member_id,
        'Open play hold expired',
        `Your time to claim or pay for ${op.title} ran out, so the place was released.`,
      )
      changed = true
    }
  }

  const deadlineOk = !op.signup_deadline || nowMs <= new Date(op.signup_deadline).getTime()
  const sessionOpen = (op.is_published ?? true)
    && (op.status === 'open' || op.status === 'full')
    && nowMs < new Date(op.start_at).getTime()
    && deadlineOk

  if (sessionOpen) {
    while (openPlayOccupiedCount(db, op.id, nowMs) < op.capacity) {
      const next = regs
        .filter((r) => r.open_play_id === op.id && r.status === 'waitlisted')
        .sort((a, b) => (a.waitlist_position ?? 999999) - (b.waitlist_position ?? 999999)
          || +new Date(a.created_at) - +new Date(b.created_at)
          || a.id.localeCompare(b.id))[0]
      if (!next) break

      const plat = Math.max(0, Number(op.platform_fee_php ?? 0))
      const total = Math.max(0, Number(op.fee ?? 0)) + plat

      if (total === 0) {
        next.status = 'confirmed'
        next.fee_amount = 0
        next.platform_fee_php = 0
        next.confirmed_at = new Date(nowMs).toISOString()
        next.waitlist_position = null
        next.hold_expires_at = null
        next.offer_expires_at = null
        next.updated_at = new Date(nowMs).toISOString()
        notifyMember(
          db,
          op.club_id ?? '',
          op.venue_id,
          next.member_id,
          'You are in for open play!',
          `A place opened in ${op.title} and your spot is now confirmed.`,
        )
        changed = true
      } else {
        const offerMins = op.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES
        const startMs = new Date(op.start_at).getTime()
        const deadlineMs = op.signup_deadline ? new Date(op.signup_deadline).getTime() : startMs
        const capMs = Math.min(startMs, deadlineMs)
        const expMs = Math.min(nowMs + offerMins * 60000, capMs)
        if (expMs <= nowMs) break
        next.status = 'offered'
        next.fee_amount = total
        next.platform_fee_php = plat
        next.offer_expires_at = new Date(expMs).toISOString()
        next.hold_expires_at = null
        next.waitlist_position = null
        next.updated_at = new Date(nowMs).toISOString()
        notifyMember(
          db,
          op.club_id ?? '',
          op.venue_id,
          next.member_id,
          'Place offered for open play',
          `A place opened in ${op.title}. Open the session link to claim and pay before ${fmtDateTime(next.offer_expires_at)} PH.`,
        )
        changed = true
      }
    }
  }

  renumberOpenPlayWaitlist(db, op.id)
  return changed
}

function manilaTodayYmd(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

function requireEligibleDemoMember(db: DemoDB, clubId: string, userId: string, eligibility: EventEligibility): string {
  if (!userId) throw new Error('Please sign in to join')
  if (isPlatformSuperadmin(db, userId)) throw new Error('Platform accounts cannot register for club events')
  const club = db.clubs.find((c) => c.id === clubId && c.is_active)
  const acct = db.clubAccounts.find((a) => a.club_id === clubId && a.status === 'active')
  if (!club || !acct) throw new Error('This club is not accepting registrations')

  let member = db.members.find((m) => m.club_id === clubId && m.user_id === userId)
  if (eligibility === 'members_only') {
    if (!member) throw new Error('This event is for active club members only')
    if (member.status === 'suspended') throw new Error('Your club membership is currently on hold')
    if (member.status !== 'active' || !member.membership_type || !member.expiry_date || member.expiry_date.slice(0, 10) < manilaTodayYmd()) {
      throw new Error('This event is for active club members only')
    }
    return member.id
  }

  if (member) {
    if (member.status === 'suspended') throw new Error('Your club membership is currently on hold')
    return member.id
  }

  const profile = db.profiles.find((p) => p.id === userId)
  if (!profile) throw new Error('Your profile is not ready yet')
  member = {
    id: uid('mem'),
    club_id: clubId,
    user_id: userId,
    member_code: nextMemberCode(db, clubId),
    full_name: profile.full_name,
    email: profile.email,
    phone: profile.phone ?? null,
    membership_type: null,
    status: 'active',
    join_date: manilaTodayYmd(),
    expiry_date: null,
    notes: null,
    qr_token: `q_${Math.random().toString(36).slice(2, 12)}`,
    created_at: todayISO(),
  }
  db.members.push(member)
  return member.id
}

function formatPublicRosterName(
  fullName: string | null | undefined,
  nickname: string | null | undefined,
  visibility: OpenPlayRosterVisibility | null | undefined,
): string {
  if ((visibility ?? 'display_name') === 'hidden') return 'Anonymous player'
  const nick = tidyName(nickname)
  if (nick) return nick
  const full = tidyName(fullName)
  if (!full) return 'Player'
  const parts = full.split(' ')
  if (parts.length <= 1) return full
  return `${parts[0]} ${parts[parts.length - 1][0]}.`
}

function buildPublicRoster(db: DemoDB, opId: string, limit = 64): PublicOpenPlayRosterPlayer[] {
  const confirmedRegs = ensureOpRegs(db).filter((r) => r.open_play_id === opId && r.status === 'confirmed')
  const regMemberIds = new Set(confirmedRegs.map((r) => r.member_id))
  const legacyJoined = db.openPlaySignups.filter(
    (s) => s.open_play_id === opId && s.status === 'joined' && !regMemberIds.has(s.member_id),
  )
  const combined = [
    ...confirmedRegs.map((r) => ({ id: r.id, member_id: r.member_id, guest_name: r.guest_name ?? null, joined_at: r.confirmed_at ?? r.created_at })),
    ...legacyJoined.map((s) => ({ id: s.id, member_id: s.member_id, guest_name: null as string | null, joined_at: s.created_at })),
  ].sort((a, b) => +new Date(a.joined_at) - +new Date(b.joined_at) || a.id.localeCompare(b.id))

  const cap = Math.max(1, Math.min(limit, 64))
  return combined.slice(0, cap).map((entry) => {
    const member = entry.member_id ? db.members.find((m) => m.id === entry.member_id) : undefined
    const profile = member?.user_id ? db.profiles.find((p) => p.id === member.user_id) : undefined
    const isAnon = (profile?.open_play_roster_visibility ?? 'display_name') === 'hidden'
    const guestName = 'guest_name' in entry ? (entry.guest_name as string | null | undefined) : null
    return {
      id: entry.id,
      display_name: formatPublicRosterName(member?.full_name ?? guestName, profile?.nickname, profile?.open_play_roster_visibility),
      photo_path: isAnon ? null : (profile?.photo_path ?? null),
      photo_url: isAnon ? null : (profile?.photo_path ?? null),
      is_anonymous: isAnon,
      joined_at: entry.joined_at,
    }
  })
}

function sanitizeRegForPlayer(r: OpenPlayRegistration): OpenPlayRegistration {
  return {
    id: r.id,
    club_id: r.club_id,
    venue_id: r.venue_id ?? null,
    open_play_id: r.open_play_id,
    member_id: r.member_id,
    status: r.status,
    fee_amount: r.fee_amount,
    platform_fee_php: r.platform_fee_php,
    hold_expires_at: r.hold_expires_at ?? null,
    offer_expires_at: r.offer_expires_at ?? null,
    payment_method_id: r.payment_method_id ?? null,
    payment_reference: r.payment_reference ?? null,
    payment_proof_path: r.payment_proof_path ?? null,
    payment_submitted_at: r.payment_submitted_at ?? null,
    confirm_by: r.confirm_by ?? null,
    confirmed_at: r.confirmed_at ?? null,
    decision_reason: r.decision_reason ?? null,
    transaction_id: r.transaction_id ?? null,
    waitlist_position: r.waitlist_position ?? null,
    created_at: r.created_at,
    updated_at: r.updated_at,
  }
}

function buildPublicOpenPlayPayload(db: DemoDB, clubId: string, op: OpenPlaySession, myMemberId: string | null): PublicOpenPlayDetail | null {
  if ((op.is_published ?? true) === false || op.status === 'cancelled') return null
  const club = db.clubs.find((c) => c.id === clubId)
  if (!club) return null
  const venueRow = op.venue_id ? db.venues.find((v) => v.club_id === clubId && v.id === op.venue_id) : undefined
  const courtRow = op.court_id ? db.courts.find((c) => c.club_id === clubId && c.id === op.court_id) : undefined
  const confirmed = openPlayConfirmedCount(db, op.id)
  const occupied = openPlayOccupiedCount(db, op.id)
  const waitlistCount = ensureOpRegs(db).filter((r) => r.open_play_id === op.id && r.status === 'waitlisted').length
  const plat = Math.max(0, Number(op.platform_fee_php ?? 0))
  const totalFee = Math.max(0, Number(op.fee ?? 0)) + plat
  const nowMs = Date.now()
  const signupOpen = (op.is_published ?? true)
    && (op.status === 'open' || op.status === 'full')
    && nowMs < new Date(op.start_at).getTime()
    && (!op.signup_deadline || nowMs <= new Date(op.signup_deadline).getTime())

  const myReg = myMemberId
    ? ensureOpRegs(db)
      .filter((r) => r.club_id === clubId && r.open_play_id === op.id && r.member_id === myMemberId && r.status !== 'cancelled')
      .sort((a, b) => {
        const aClosed = a.status === 'rejected' || a.status === 'expired' ? 1 : 0
        const bClosed = b.status === 'rejected' || b.status === 'expired' ? 1 : 0
        if (aClosed !== bClosed) return aClosed - bClosed
        return +new Date(b.updated_at ?? b.created_at) - +new Date(a.updated_at ?? a.created_at)
      })[0] ?? null
    : null

  const paymentMethods: CheckoutPaymentMethod[] = myMemberId
    && myReg
    && (myReg.status === 'holding' || myReg.status === 'offered')
    && myReg.fee_amount > 0
    ? publicClubProfileFor(db, clubId).payment_methods
    : []

  const logo = db.clubLogos?.[clubId]
  return {
    club: { id: club.id, slug: club.slug, name: club.name, ...(logo ? { logo_url: logo } : {}) },
    venue: venueRow
      ? {
          id: venueRow.id,
          name: venueRow.name,
          address: venueRow.address ?? null,
          city: venueRow.city ?? null,
          latitude: venueRow.latitude ?? null,
          longitude: venueRow.longitude ?? null,
        }
      : null,
    session: {
      id: op.id,
      club_id: clubId,
      club_slug: club.slug,
      venue_id: op.venue_id,
      title: op.title,
      court_id: op.court_id ?? null,
      court: courtRow ? { ...courtRow } : undefined,
      start_at: op.start_at,
      end_at: op.end_at,
      capacity: op.capacity,
      fee: Number(op.fee ?? 0),
      platform_fee_php: plat,
      total_fee: totalFee,
      skill_level: op.skill_level,
      skill_levels: resolveOpenPlaySkillLevels(op),
      skill_level_other: op.skill_level_other ?? null,
      status: op.status === 'open' && occupied >= op.capacity ? 'full' : op.status,
      notes: op.notes ?? null,
      is_published: op.is_published ?? true,
      signup_deadline: op.signup_deadline ?? null,
      eligibility: op.eligibility ?? 'everyone',
      waitlist_offer_minutes: op.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES,
      signup_open: signupOpen,
      confirmed_seats: confirmed,
      occupied_seats: occupied,
      seats_taken: occupied,
      spots_left: Math.max(op.capacity - occupied, 0),
      waitlist_count: waitlistCount,
      created_at: op.created_at,
      // Explicitly omit raw signups and registrations.
    },
    my_registration: myReg ? sanitizeRegForPlayer(myReg) : null,
    payment_methods: paymentMethods,
    roster: buildPublicRoster(db, op.id, 64),
  }
}

function hydrateStaffOpenPlay(db: DemoDB, op: OpenPlaySession): OpenPlaySession {
  const club = db.clubs.find((c) => c.id === op.club_id)
  const signups = db.openPlaySignups
    .filter((s) => s.open_play_id === op.id && s.status !== 'cancelled')
    .map((s) => ({ ...s, member: db.members.find((m) => m.id === s.member_id) }))
  const priority: Record<OpenPlayRegistration['status'], number> = {
    awaiting_confirmation: 0,
    holding: 1,
    offered: 2,
    waitlisted: 3,
    confirmed: 4,
    rejected: 5,
    expired: 6,
    cancelled: 7,
  }
  const regs = ensureOpRegs(db)
    .filter((r) => r.open_play_id === op.id)
    .sort((a, b) => priority[a.status] - priority[b.status]
      || (a.waitlist_position ?? 999999) - (b.waitlist_position ?? 999999)
      || +new Date(a.created_at) - +new Date(b.created_at))
    .map((r) => {
      const m = r.member_id ? db.members.find((row) => row.id === r.member_id) : undefined
      return {
        ...r,
        member_name: m?.full_name ?? r.guest_name ?? 'Walk-in guest',
        member_code: m?.member_code ?? (r.guest_name ? 'Guest' : ''),
      }
    })
  const confirmed = openPlayConfirmedCount(db, op.id)
  const occupied = openPlayOccupiedCount(db, op.id)
  return {
    ...op,
    skill_levels: resolveOpenPlaySkillLevels(op),
    skill_level_other: op.skill_level_other ?? null,
    club_slug: club?.slug,
    is_published: op.is_published ?? true,
    eligibility: op.eligibility ?? 'everyone',
    platform_fee_php: Number(op.platform_fee_php ?? 0),
    waitlist_offer_minutes: op.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES,
    court: op.court_id ? db.courts.find((c) => c.id === op.court_id) : undefined,
    court_ids: demoOpenPlayCourtIds(op),
    courts: demoOpenPlayCourtIds(op)
      .map((id) => db.courts.find((c) => c.id === id))
      .filter((c): c is Court => Boolean(c)),
    manual_refund_count: ensureOpRegs(db).filter((r) => r.open_play_id === op.id && r.refund_status === 'manual_refund_required').length,
    signups,
    registrations: regs,
    seats_taken: occupied,
    confirmed_seats: confirmed,
    occupied_seats: occupied,
    spots_left: Math.max(op.capacity - occupied, 0),
    waitlist_count: regs.filter((r) => r.status === 'waitlisted').length,
    pending_payment_count: regs.filter((r) => r.status === 'awaiting_confirmation').length,
    checked_in_count: regs.filter((r) => r.status === 'confirmed' && Boolean(r.checked_in_at)).length,
    walk_in_count: regs.filter((r) => r.status === 'confirmed' && Boolean(r.is_walk_in)).length,
    status: op.status === 'open' && occupied >= op.capacity ? 'full' : op.status,
  }
}

export const openPlayOperations = {
  hydrateOpenPlay(db: DemoDB, op: OpenPlaySession): OpenPlaySession {
    return hydrateStaffOpenPlay(db, op)
  },
  listPublicOpenPlays(filter: PublicOpenPlayFilter = {}): PublicOpenPlayListing[] {
    const db = load()
    const nowMs = Date.now()
    const cityFilter = filter.city?.trim().toLowerCase() || ''
    const skillFilter = filter.skill_level?.trim().toLowerCase() || ''
    const dateFrom = filter.date_from?.trim() || ''
    const dateTo = filter.date_to?.trim() || ''
    const maxFee = filter.max_fee != null && filter.max_fee >= 0 ? Number(filter.max_fee) : null
    const openOnly = Boolean(filter.open_only)
    const clubSlug = filter.club_slug?.trim().toLowerCase() || ''
    const limit = Math.max(1, Math.min(Number(filter.limit ?? 60), 120))

    let dirty = false
    const listings: PublicOpenPlayListing[] = []
    for (const op of db.openPlays) {
      if ((op.is_published ?? true) === false) continue
      if (op.hidden_by_platform) continue
      if (op.status !== 'open' && op.status !== 'full') continue
      if (new Date(op.end_at).getTime() < nowMs) continue

      if (op.host_user_id) {
        if (clubSlug) continue
        if (op.hosted_venue_id && (op.venue_approval_status ?? 'approved') !== 'approved') continue
        if (skillFilter && !openPlayMatchesSkillFilter(op, skillFilter)) continue
        const startYmd = manilaTodayYmd(new Date(op.start_at))
        if (dateFrom && startYmd < dateFrom) continue
        if (dateTo && startYmd > dateTo) continue
        const totalFee = Math.max(0, Number(op.fee ?? 0))
        if (maxFee != null && totalFee > maxFee) continue
        const venueRow = op.hosted_venue_id ? db.venues.find((v) => v.id === op.hosted_venue_id) : undefined
        const resolvedCity = venueRow?.city ?? op.custom_place_city ?? null
        if (cityFilter && (resolvedCity ?? '').trim().toLowerCase() !== cityFilter) continue
        const regs = ensureOpRegs(db).filter((r) => r.open_play_id === op.id)
        const confirmed = regs.filter((r) => r.status === 'confirmed').length
        const occupied = regs.filter((r) => isOccupying(r, nowMs)).length
        const signupOpen = (op.is_published ?? true)
          && (op.status === 'open' || op.status === 'full')
          && nowMs < new Date(op.start_at).getTime()
          && (!op.signup_deadline || nowMs <= new Date(op.signup_deadline).getTime())
        if (openOnly && (!signupOpen || occupied >= op.capacity)) continue
        const waitlistCount = regs.filter((r) => r.status === 'waitlisted').length
        const hostProfile = db.profiles.find((p) => p.id === op.host_user_id)
        const hostName = hostProfile
          ? (tidyName(hostProfile.nickname) || (hostProfile.full_name.split(' ')[0] + (hostProfile.full_name.split(' ').length > 1 ? ` ${hostProfile.full_name.split(' ').pop()![0]}.` : '')))
          : 'Community host'
        const rosterPreview: PublicOpenPlayRosterPlayer[] = regs
          .filter((r) => r.status === 'confirmed')
          .slice(0, 6)
          .map((r) => {
            const p = r.user_id ? db.profiles.find((x) => x.id === r.user_id) : undefined
            const vis = p?.open_play_roster_visibility ?? 'display_name'
            const full = p?.full_name ?? r.guest_name ?? 'Player'
            const parts = tidyName(full).split(' ')
            const disp = vis === 'hidden'
              ? 'Anonymous player'
              : (tidyName(p?.nickname) || (parts.length <= 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0]}.`))
            return {
              id: r.id,
              display_name: disp,
              photo_path: vis === 'hidden' ? null : (p?.photo_path ?? null),
              photo_url: vis === 'hidden' ? null : (p?.photo_path ?? null),
              is_anonymous: vis === 'hidden',
              joined_at: r.confirmed_at ?? r.created_at,
            }
          })
        listings.push({
          club: { id: '', slug: '', name: `Hosted by ${hostName}`, logo_url: null },
          venue: venueRow
            ? {
                id: venueRow.id,
                name: venueRow.name,
                address: venueRow.address ?? null,
                city: resolvedCity,
                latitude: venueRow.latitude ?? null,
                longitude: venueRow.longitude ?? null,
              }
            : {
                id: op.id,
                name: op.custom_place_name ?? 'Open floor',
                address: op.custom_place_address ?? null,
                city: op.custom_place_city ?? null,
                latitude: op.custom_place_lat ?? null,
                longitude: op.custom_place_lng ?? null,
              },
          session: {
            ...op,
            club_id: null,
            club_slug: null,
            is_player_hosted: true,
            host_display_name: hostName,
            platform_fee_php: 0,
            total_fee: totalFee,
            skill_levels: resolveOpenPlaySkillLevels(op),
            skill_level_other: op.skill_level_other ?? null,
            status: op.status === 'open' && occupied >= op.capacity ? 'full' : op.status,
            signup_open: signupOpen,
            confirmed_seats: confirmed,
            occupied_seats: occupied,
            seats_taken: occupied,
            spots_left: Math.max(op.capacity - occupied, 0),
            waitlist_count: waitlistCount,
          },
          roster_preview: rosterPreview,
          is_player_hosted: true,
          host_display_name: hostName,
        })
        continue
      }

      const club = db.clubs.find((c) => c.id === op.club_id && c.is_active)
      const acct = club ? db.clubAccounts.find((a) => a.club_id === club.id && a.status === 'active') : undefined
      if (!club || !acct) continue
      if (clubSlug && club.slug.toLowerCase() !== clubSlug) continue

      if (sweepOpenPlay(db, op, nowMs)) dirty = true
      const venueRow = op.venue_id ? db.venues.find((v) => v.club_id === club.id && v.id === op.venue_id) : undefined
      const resolvedCity = venueRow?.city ?? acct.city ?? null
      if (cityFilter && (resolvedCity ?? '').trim().toLowerCase() !== cityFilter) continue
      if (skillFilter && !openPlayMatchesSkillFilter(op, skillFilter)) continue

      const startYmd = manilaTodayYmd(new Date(op.start_at))
      if (dateFrom && startYmd < dateFrom) continue
      if (dateTo && startYmd > dateTo) continue

      const totalFee = Math.max(0, Number(op.fee ?? 0)) + Math.max(0, Number(op.platform_fee_php ?? 0))
      if (maxFee != null && totalFee > maxFee) continue

      const confirmed = openPlayConfirmedCount(db, op.id)
      const occupied = openPlayOccupiedCount(db, op.id, nowMs)
      const signupOpen = (op.is_published ?? true)
        && (op.status === 'open' || op.status === 'full')
        && nowMs < new Date(op.start_at).getTime()
        && (!op.signup_deadline || nowMs <= new Date(op.signup_deadline).getTime())
      if (openOnly && (!signupOpen || occupied >= op.capacity)) continue

      const courtRow = op.court_id ? db.courts.find((c) => c.club_id === club.id && c.id === op.court_id) : undefined
      const waitlistCount = ensureOpRegs(db).filter((r) => r.open_play_id === op.id && r.status === 'waitlisted').length
      const logo = db.clubLogos?.[club.id] ?? null

      listings.push({
        club: { id: club.id, slug: club.slug, name: club.name, logo_url: logo },
        venue: venueRow
          ? {
              id: venueRow.id,
              name: venueRow.name,
              address: venueRow.address ?? null,
              city: resolvedCity,
              latitude: venueRow.latitude ?? null,
              longitude: venueRow.longitude ?? null,
            }
          : resolvedCity
            ? { id: club.id, name: club.name, address: null, city: resolvedCity, latitude: null, longitude: null }
            : null,
        session: {
          id: op.id,
          club_id: club.id,
          club_slug: club.slug,
          venue_id: op.venue_id,
          title: op.title,
          court_id: op.court_id ?? null,
          court: courtRow ? { ...courtRow } : undefined,
          start_at: op.start_at,
          end_at: op.end_at,
          capacity: op.capacity,
          fee: Number(op.fee ?? 0),
          platform_fee_php: Math.max(0, Number(op.platform_fee_php ?? 0)),
          total_fee: totalFee,
          skill_level: op.skill_level,
          skill_levels: resolveOpenPlaySkillLevels(op),
          skill_level_other: op.skill_level_other ?? null,
          status: op.status === 'open' && occupied >= op.capacity ? 'full' : op.status,
          notes: op.notes ?? null,
          is_published: op.is_published ?? true,
          signup_deadline: op.signup_deadline ?? null,
          eligibility: op.eligibility ?? 'everyone',
          waitlist_offer_minutes: op.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES,
          signup_open: signupOpen,
          confirmed_seats: confirmed,
          occupied_seats: occupied,
          seats_taken: occupied,
          spots_left: Math.max(op.capacity - occupied, 0),
          waitlist_count: waitlistCount,
          created_at: op.created_at,
        },
        roster_preview: buildPublicRoster(db, op.id, 6),
      })
    }

    if (dirty) save(db)
    return listings
      .sort((a, b) => +new Date(a.session.start_at) - +new Date(b.session.start_at) || a.session.id.localeCompare(b.session.id))
      .slice(0, limit)
  },
  listOpenPlays(includePast = false, venueId?: string) {
    const db = load()
    const clubId = activeClubId(db)
    const now = Date.now() - 30 * 60000
    let dirty = false
    const sessions = db.openPlays
      .filter((op) => op.club_id === clubId && (!venueId || op.venue_id === venueId) && (includePast || (op.status !== 'cancelled' && new Date(op.end_at).getTime() >= now)))
      .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at))
    for (const op of sessions) {
      if (sweepOpenPlay(db, op)) dirty = true
    }
    if (dirty) save(db)
    return sessions.map((op) => hydrateStaffOpenPlay(db, op))
  },
  listMemberOpenPlays(venueId?: string): OpenPlaySession[] {
    const db = load()
    const clubId = activeClubId(db)
    const userId = db.sessionUserId
    if (!userId || isPlatformSuperadmin(db, userId)) throw new Error('Please sign in as a player')
    const member = db.members.find((m) => m.club_id === clubId && m.user_id === userId)
    const now = Date.now() - 30 * 60000
    let dirty = false
    const rows = db.openPlays
      .filter((op) => op.club_id === clubId && (op.is_published ?? true) && op.status !== 'cancelled' && new Date(op.end_at).getTime() >= now && (!venueId || op.venue_id === venueId))
      .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at))
    for (const op of rows) {
      if (sweepOpenPlay(db, op)) dirty = true
    }
    if (dirty) save(db)
    return rows
      .reduce<OpenPlaySession[]>((acc, op) => {
        const payload = buildPublicOpenPlayPayload(db, clubId, op, member?.id ?? null)
        if (payload) acc.push({ ...payload.session, my_registration: payload.my_registration })
        return acc
      }, [])
  },
  publicOpenPlay(slug: string, openPlayId: string): PublicOpenPlayDetail | null {
    const db = load()
    const club = activeClubBySlug(db, slug)
    if (!club) return null
    const acct = db.clubAccounts.find((a) => a.club_id === club.id)
    if (acct && acct.status !== 'active') return null
    const op = db.openPlays.find((x) => x.club_id === club.id && x.id === openPlayId)
    if (!op) return null
    if (sweepOpenPlay(db, op)) save(db)
    const userId = db.sessionUserId
    const myMember = userId && !isPlatformSuperadmin(db, userId)
      ? db.members.find((m) => m.club_id === club.id && m.user_id === userId) ?? null
      : null
    return buildPublicOpenPlayPayload(db, club.id, op, myMember?.id ?? null)
  },
  saveOpenPlay(input: SaveOpenPlayInput): OpenPlaySession {
    const db = load()
    const clubId = input.club_id ?? activeClubId(db)
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const isSuper = isPlatformSuperadmin(db, userId)
    const role = clubRoleFor(db, userId, clubId)
    if (!isSuper && role !== 'admin') {
      throw new Error('Only this club\'s admins or the Brinely superadmin can manage open play')
    }
    const title = input.title.trim()
    if (!title || title.length > 120) throw new Error('Enter a session title (up to 120 characters)')
    const notes = input.notes?.trim() || null
    if (notes && notes.length > 300) throw new Error('Notes are limited to 300 characters')
    if (new Date(input.end_at).getTime() <= new Date(input.start_at).getTime()) {
      throw new Error('End time must be after start time')
    }
    if (!Number.isFinite(input.capacity) || input.capacity < 2 || input.capacity > 64) {
      throw new Error('Capacity must be between 2 and 64')
    }
    if (!Number.isFinite(input.fee) || input.fee < 0 || input.fee > 100000) {
      throw new Error('Fee must be between 0 and 100,000 PHP')
    }
    const platformFee = Number(input.platform_fee_php ?? 0)
    if (!Number.isFinite(platformFee) || platformFee < 0 || platformFee > 10000) {
      throw new Error('Platform fee must be between 0 and 10,000 PHP')
    }
    const offerMinutes = Number(input.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES)
    if (!Number.isFinite(offerMinutes) || offerMinutes < 15 || offerMinutes > 1440) {
      throw new Error('Waitlist offer time must be between 15 minutes and 24 hours')
    }
    const eligibility: EventEligibility = input.eligibility ?? 'everyone'
    if (eligibility !== 'everyone' && eligibility !== 'members_only') {
      throw new Error('Choose who may join: everyone or members only')
    }
    if (input.signup_deadline && new Date(input.signup_deadline).getTime() > new Date(input.end_at).getTime()) {
      throw new Error('Sign-up deadline must be before the session ends')
    }
    const normalizedSkill = normalizeSkillSelection(input)
    const requestedCourtIds = resolveRequestedCourtIds(input)
    const court = requestedCourtIds[0]
      ? db.courts.find((c) => c.id === requestedCourtIds[0] && c.club_id === clubId)
      : undefined
    if (requestedCourtIds[0] && !court) throw new Error('Court not found in this club')
    if (court?.status === 'maintenance') throw new Error('This court is out of service. Pick another court.')
    const venueId = input.venue_id ?? court?.venue_id ?? db.venues.find((v) => v.club_id === clubId && v.is_active)?.id
    if (!venueId) throw new Error('Active location not found in this club')

    if (input.id) {
      const existing = db.openPlays.find((x) => x.id === input.id && x.club_id === clubId)
      if (!existing) throw new Error('Open play session not found')
      if (existing.status === 'cancelled') throw new Error('Only an upcoming session can be changed')
      assertDemoCourtsFree(db, clubId, venueId, requestedCourtIds, input.start_at, input.end_at, existing.id)
      sweepOpenPlay(db, existing)
      const occupied = openPlayOccupiedCount(db, existing.id)
      if (input.capacity < occupied) {
        throw new Error(`Player limit cannot be lower than the ${occupied} places already taken or held`)
      }
      existing.title = title
      existing.venue_id = venueId
      existing.court_id = requestedCourtIds[0] ?? null
      existing.court_ids = requestedCourtIds
      existing.start_at = input.start_at
      existing.end_at = input.end_at
      existing.capacity = input.capacity
      existing.fee = input.fee
      existing.skill_level = normalizedSkill.skill_level
      existing.skill_levels = normalizedSkill.skill_levels
      existing.skill_level_other = normalizedSkill.skill_level_other
      existing.notes = notes
      existing.is_published = input.is_published ?? true
      existing.signup_deadline = input.signup_deadline ?? null
      existing.eligibility = eligibility
      existing.platform_fee_php = platformFee
      existing.waitlist_offer_minutes = offerMinutes
      if (existing.status === 'open' || existing.status === 'full') {
        existing.status = occupied >= input.capacity ? 'full' : 'open'
      }
      sweepOpenPlay(db, existing)
      if (isSuper) {
        audit(db, userId, 'open_play.update', clubId, {
          open_play_id: existing.id,
          title,
          is_published: existing.is_published,
          eligibility,
          platform_fee_php: platformFee,
          waitlist_offer_minutes: offerMinutes,
        })
      }
      save(db)
      return hydrateStaffOpenPlay(db, existing)
    }

    assertDemoCourtsFree(db, clubId, venueId, requestedCourtIds, input.start_at, input.end_at)

    const op: OpenPlaySession = {
      id: uid('op'),
      club_id: clubId,
      venue_id: venueId,
      title,
      court_id: requestedCourtIds[0] ?? null,
      court_ids: requestedCourtIds,
      start_at: input.start_at,
      end_at: input.end_at,
      capacity: input.capacity,
      fee: input.fee,
      skill_level: normalizedSkill.skill_level,
      skill_levels: normalizedSkill.skill_levels,
      skill_level_other: normalizedSkill.skill_level_other,
      status: 'open',
      notes,
      is_published: input.is_published ?? true,
      signup_deadline: input.signup_deadline ?? null,
      eligibility,
      platform_fee_php: platformFee,
      waitlist_offer_minutes: offerMinutes,
      created_by: input.created_by ?? userId,
      created_at: todayISO(),
    }
    db.openPlays.unshift(op)
    if (isSuper) {
      audit(db, userId, 'open_play.create', clubId, {
        open_play_id: op.id,
        venue_id: venueId,
        court_id: input.court_id ?? null,
        title,
        is_published: op.is_published,
        eligibility,
        platform_fee_php: platformFee,
        waitlist_offer_minutes: offerMinutes,
      })
    }
    save(db)
    return hydrateStaffOpenPlay(db, op)
  },
  joinOpenPlayLink(openPlayId: string): { registration: OpenPlayRegistration; detail: PublicOpenPlayDetail } {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in to join')
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op || (op.is_published ?? true) === false || op.status === 'cancelled' || !op.club_id) {
      throw new Error('Open play session not found')
    }
    const nowMs = Date.now()
    if (op.status === 'completed' || nowMs >= new Date(op.start_at).getTime()) {
      throw new Error('This session has already started or ended')
    }
    if (op.signup_deadline && nowMs > new Date(op.signup_deadline).getTime()) {
      throw new Error('The sign-up deadline has passed')
    }
    const memberId = requireEligibleDemoMember(db, op.club_id, userId, op.eligibility ?? 'everyone')
    sweepOpenPlay(db, op, nowMs)
    const regs = ensureOpRegs(db)
    if (regs.some((r) => r.open_play_id === op.id && r.member_id === memberId && ACTIVE_OP_STATUSES.has(r.status))) {
      throw new Error('You already have an active spot or waitlist entry for this session')
    }
    const occupied = openPlayOccupiedCount(db, op.id, nowMs)
    const plat = Math.max(0, Number(op.platform_fee_php ?? 0))
    const total = Math.max(0, Number(op.fee ?? 0)) + plat
    let status: OpenPlayRegistration['status']
    let feeAmount = total
    let platformFee = plat
    let holdExp: string | null = null
    let wlPos: number | null = null

    if (occupied < op.capacity) {
      if (total === 0) {
        status = 'confirmed'
        platformFee = 0
      } else {
        status = 'holding'
        holdExp = new Date(nowMs + EVENT_HOLD_MINUTES * 60000).toISOString()
      }
    } else {
      status = 'waitlisted'
      feeAmount = 0
      platformFee = 0
      wlPos = regs.filter((r) => r.open_play_id === op.id && r.status === 'waitlisted').length + 1
    }

    const reg: OpenPlayRegistration = {
      id: uid('opr'),
      club_id: op.club_id,
      venue_id: op.venue_id ?? null,
      open_play_id: op.id,
      member_id: memberId,
      status,
      fee_amount: feeAmount,
      platform_fee_php: platformFee,
      hold_expires_at: holdExp,
      offer_expires_at: null,
      confirmed_at: status === 'confirmed' ? new Date(nowMs).toISOString() : null,
      waitlist_position: wlPos,
      created_at: new Date(nowMs).toISOString(),
      updated_at: new Date(nowMs).toISOString(),
    }
    regs.push(reg)
    if (status === 'confirmed') {
      notifyMember(db, op.club_id, op.venue_id, memberId, 'Open play confirmed', `Your spot in ${op.title} is confirmed.`)
    } else if (status === 'waitlisted') {
      notifyMember(db, op.club_id, op.venue_id, memberId, 'Added to waitlist', `${op.title} is full. You are #${wlPos} on the waitlist — no payment needed until a place opens.`)
    }
    save(db)
    const detail = buildPublicOpenPlayPayload(db, op.club_id, op, memberId)!
    return { registration: sanitizeRegForPlayer(reg), detail }
  },
  claimOpenPlayOffer(openPlayId: string): { registration: OpenPlayRegistration; detail: PublicOpenPlayDetail } {
    const db = load()
    const userId = db.sessionUserId
    if (!userId || isPlatformSuperadmin(db, userId)) throw new Error('Please sign in as a player')
    const op = db.openPlays.find((x) => x.id === openPlayId && x.club_id)
    if (!op || op.status === 'cancelled' || !op.club_id) throw new Error('Open play session not found')
    const member = db.members.find((m) => m.club_id === op.club_id && m.user_id === userId)
    if (!member) throw new Error('Offer not found')
    const nowMs = Date.now()
    sweepOpenPlay(db, op, nowMs)
    const reg = ensureOpRegs(db).find((r) => r.open_play_id === op.id && r.member_id === member.id && r.status === 'offered')
    if (!reg) {
      save(db)
      throw new Error('Your offer is no longer available or has expired')
    }
    if (reg.fee_amount === 0) {
      reg.status = 'confirmed'
      reg.confirmed_at = new Date(nowMs).toISOString()
      reg.offer_expires_at = null
      reg.hold_expires_at = null
    } else {
      reg.status = 'holding'
      reg.offer_expires_at = null
      reg.hold_expires_at = new Date(nowMs + EVENT_HOLD_MINUTES * 60000).toISOString()
    }
    reg.updated_at = new Date(nowMs).toISOString()
    save(db)
    return {
      registration: sanitizeRegForPlayer(reg),
      detail: buildPublicOpenPlayPayload(db, op.club_id, op, member.id)!,
    }
  },
  submitOpenPlayPayment(registrationId: string, paymentReference: string, paymentMethodId?: string | null, paymentProofPath?: string | null): OpenPlayRegistration {
    const db = load()
    const userId = db.sessionUserId
    if (!userId || isPlatformSuperadmin(db, userId)) throw new Error('Please sign in as a player to submit payment')
    const cleanRef = paymentReference.trim()
    if (cleanRef.length < 2 || cleanRef.length > 80) {
      throw new Error('Enter the payment reference number from your payment app (2 to 80 characters)')
    }
    const regs = ensureOpRegs(db)
    const reg = regs.find((r) => r.id === registrationId)
    if (!reg) throw new Error('Registration not found')
    const op = db.openPlays.find((x) => x.id === reg.open_play_id)
    if (!op) throw new Error('Open play session not found')
    if (op.host_user_id) {
      if (reg.user_id !== userId) throw new Error('Only the player who holds this place can submit payment')
    } else {
      const member = db.members.find((m) => m.club_id === reg.club_id && m.user_id === userId)
      if (!member || member.id !== reg.member_id) throw new Error('Only the player who holds this place can submit payment')
      if (member.status === 'suspended') throw new Error('Your account at this club is on hold. Ask the desk.')
    }
    if (reg.status === 'awaiting_confirmation') throw new Error('You already sent a payment reference for this session')
    if (reg.status !== 'holding') throw new Error('This registration is not waiting for payment')
    const nowMs = Date.now()
    if (reg.hold_expires_at && new Date(reg.hold_expires_at).getTime() <= nowMs) {
      sweepOpenPlay(db, op, nowMs)
      save(db)
      throw new Error('Your 15 minutes to pay ran out, so your place was released.')
    }
    if (
      !op.host_user_id
      && regs.some((r) => r.club_id === reg.club_id && r.id !== reg.id && r.payment_reference?.toUpperCase() === cleanRef.toUpperCase() && (r.status === 'awaiting_confirmation' || r.status === 'confirmed'))
    ) {
      throw new Error('That payment reference was already used. Check the number from your payment app.')
    }
    const startMs = new Date(op.start_at).getTime()
    const confirmByMs = startMs > nowMs ? Math.min(nowMs + 72 * 3600000, startMs) : nowMs + 72 * 3600000
    reg.status = 'awaiting_confirmation'
    if (op.host_user_id) {
      reg.host_payment_method_id = paymentMethodId ?? null
    } else {
      reg.payment_method_id = paymentMethodId ?? null
    }
    reg.payment_reference = cleanRef
    reg.payment_proof_path = paymentProofPath ?? null
    reg.payment_submitted_at = new Date(nowMs).toISOString()
    reg.confirm_by = new Date(confirmByMs).toISOString()
    reg.hold_expires_at = null
    reg.updated_at = new Date(nowMs).toISOString()
    save(db)
    return sanitizeRegForPlayer(reg)
  },
  leaveOpenPlayLink(openPlayId: string): OpenPlayRegistration {
    const db = load()
    const userId = db.sessionUserId
    if (!userId || isPlatformSuperadmin(db, userId)) throw new Error('Please sign in as a player')
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found')
    if (op.host_user_id) {
      const reg = ensureOpRegs(db).find((r) => r.open_play_id === op.id && r.user_id === userId && ACTIVE_OP_STATUSES.has(r.status))
      if (!reg) throw new Error('No active registration found for this session')
      if (reg.status === 'awaiting_confirmation') {
        throw new Error('Your payment was already sent and is waiting for the host to confirm.')
      }
      const nowMs = Date.now()
      if (reg.status === 'confirmed' && nowMs >= new Date(op.start_at).getTime()) {
        throw new Error('Cannot leave after the session has started')
      }
      reg.status = 'cancelled'
      reg.waitlist_position = null
      reg.hold_expires_at = null
      reg.offer_expires_at = null
      reg.updated_at = new Date(nowMs).toISOString()
      save(db)
      return { ...reg }
    }
    if (!op.club_id) throw new Error('Open play session not found')
    const member = db.members.find((m) => m.club_id === op.club_id && m.user_id === userId)
    if (!member) throw new Error('Registration not found')
    const reg = ensureOpRegs(db).find((r) => r.open_play_id === op.id && r.member_id === member.id && ACTIVE_OP_STATUSES.has(r.status))
    if (!reg) throw new Error('No active registration found for this session')
    if (reg.status === 'awaiting_confirmation') {
      throw new Error('Your payment was already sent and is waiting for club staff to confirm. Ask the desk if you need help.')
    }
    const nowMs = Date.now()
    if (reg.status === 'confirmed' && nowMs >= new Date(op.start_at).getTime()) {
      throw new Error('Cannot leave after the session has started')
    }
    reg.status = 'cancelled'
    reg.waitlist_position = null
    reg.hold_expires_at = null
    reg.offer_expires_at = null
    reg.updated_at = new Date(nowMs).toISOString()
    sweepOpenPlay(db, op, nowMs)
    save(db)
    return sanitizeRegForPlayer(reg)
  },
  decideOpenPlayRegistration(registrationId: string, decision: 'confirm' | 'reject', reason?: string | null): OpenPlayRegistration {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const reg = ensureOpRegs(db).find((r) => r.id === registrationId)
    if (!reg) throw new Error('Registration not found')
    const op = db.openPlays.find((x) => x.id === reg.open_play_id)
    if (!op) throw new Error('Open play session not found')
    if (op.host_user_id) {
      const isHost = op.host_user_id === userId
      const mgr = (db.openPlayManagers ?? []).find((m) => m.open_play_id === op.id && m.user_id === userId && m.can_confirm_payments)
      if (!isHost && !mgr) {
        throw new Error('Only the event host can decide payments')
      }
      if (reg.user_id === userId) {
        throw new Error('Another manager must decide your own registration')
      }
      const nowMs = Date.now()
      const cleanReason = reason?.trim() || ''
      if (decision === 'reject' && (!cleanReason || cleanReason.length > 200)) {
        throw new Error('Enter a short reason (1 to 200 characters)')
      }
      if (decision === 'confirm') {
        if (op.status === 'cancelled') throw new Error('Cannot confirm a registration for a cancelled session')
        if (reg.status !== 'awaiting_confirmation' && reg.status !== 'holding') {
          throw new Error('This registration is not waiting for payment confirmation')
        }
        reg.status = 'confirmed'
        reg.confirmed_at = new Date(nowMs).toISOString()
        reg.hold_expires_at = null
        reg.offer_expires_at = null
        reg.waitlist_position = null
        reg.decision_reason = null
        reg.updated_at = new Date(nowMs).toISOString()
      } else {
        if (reg.status === 'rejected' || reg.status === 'cancelled' || reg.status === 'expired') {
          throw new Error('Registration is already closed')
        }
        reg.status = 'rejected'
        reg.decision_reason = cleanReason
        reg.hold_expires_at = null
        reg.offer_expires_at = null
        reg.waitlist_position = null
        reg.updated_at = new Date(nowMs).toISOString()
      }
      save(db)
      return { ...reg }
    }
    if (!reg.club_id) throw new Error('Open play session not found')
    const isSuper = isPlatformSuperadmin(db, userId)
    const role = clubRoleFor(db, userId, reg.club_id)
    if (!isSuper && role !== 'admin' && role !== 'staff') {
      throw new Error('Club staff or admin access required')
    }
    if (!isSuper && role === 'staff' && reg.venue_id) {
      const hasGrant = db.staffVenueGrants.some(
        (g) => g.club_id === reg.club_id && g.user_id === userId && g.venue_id === reg.venue_id && g.is_active,
      )
      if (!hasGrant) throw new Error('Only staff assigned to this location can decide payments')
    }
    const ownMember = db.members.find((m) => m.club_id === reg.club_id && m.user_id === userId)
    if (ownMember && ownMember.id === reg.member_id) {
      throw new Error('Another staff member or an admin must decide your own registration')
    }
    const nowMs = Date.now()
    sweepOpenPlay(db, op, nowMs)
    const cleanReason = reason?.trim() || ''
    if (decision === 'reject' && (!cleanReason || cleanReason.length > 200)) {
      throw new Error('Enter a short reason (1 to 200 characters)')
    }
    if (decision === 'confirm') {
      if (op.status === 'cancelled') {
        throw new Error('Cannot confirm a registration for a cancelled session')
      }
      if (reg.status !== 'awaiting_confirmation' && reg.status !== 'holding') {
        throw new Error('This registration is not waiting for payment confirmation')
      }
      if (reg.fee_amount > 0 && !reg.transaction_id) {
        const txId = uid('tx')
        db.transactions.unshift({
          id: txId,
          club_id: reg.club_id,
          venue_id: op.venue_id ?? null,
          verification_status: 'unverified',
          member_id: reg.member_id,
          amount: reg.fee_amount,
          service_fee: reg.platform_fee_php,
          type: 'other',
          description: `Open play: ${op.title}${reg.payment_reference ? ` · Ref ${reg.payment_reference}` : ''}`,
          created_at: new Date(nowMs).toISOString(),
          created_by: userId,
        })
        reg.transaction_id = txId
      }
      reg.status = 'confirmed'
      reg.confirmed_at = new Date(nowMs).toISOString()
      reg.hold_expires_at = null
      reg.offer_expires_at = null
      reg.waitlist_position = null
      reg.decision_reason = null
      reg.updated_at = new Date(nowMs).toISOString()
      notifyMember(db, reg.club_id, op.venue_id, reg.member_id ?? '', 'Open play payment confirmed', `Your payment for ${op.title} was confirmed. You are in!`)
    } else {
      if (reg.status === 'rejected' || reg.status === 'cancelled' || reg.status === 'expired') {
        throw new Error('Registration is already closed')
      }
      reg.status = 'rejected'
      reg.decision_reason = cleanReason
      reg.hold_expires_at = null
      reg.offer_expires_at = null
      reg.waitlist_position = null
      reg.updated_at = new Date(nowMs).toISOString()
      notifyMember(db, reg.club_id, op.venue_id, reg.member_id ?? '', 'Open play payment not confirmed', `Your payment for ${op.title} could not be confirmed: ${cleanReason}`)
      sweepOpenPlay(db, op, nowMs)
    }
    if (isSuper) {
      audit(db, userId, 'open_play.registration_decide', reg.club_id, {
        open_play_id: op.id,
        registration_id: reg.id,
        decision,
      })
    }
    save(db)
    const m = db.members.find((row) => row.id === reg.member_id)
    return { ...reg, member_name: m?.full_name ?? 'Player', member_code: m?.member_code ?? '' }
  },
  listPendingEventPayments(venueId?: string): PendingEventPayment[] {
    const db = load()
    const clubId = activeClubId(db)
    const userId = db.sessionUserId
    if (!userId || isPlatformSuperadmin(db, userId)) throw new Error('Club staff or admin access required')
    const role = clubRoleFor(db, userId, clubId)
    if (role !== 'staff' && role !== 'admin') throw new Error('Club staff or admin access required')

    const canSeeVenue = (vid: string | null | undefined) => {
      if (role === 'admin' || !vid) return true
      return db.staffVenueGrants.some(
        (g) => g.club_id === clubId && g.user_id === userId && g.venue_id === vid && g.is_active,
      )
    }

    const opItems: PendingEventPayment[] = ensureOpRegs(db)
      .filter((r) => r.club_id === clubId && r.status === 'awaiting_confirmation')
      .map((r) => {
        const op = db.openPlays.find((x) => x.id === r.open_play_id && x.club_id === clubId)
        if (!op || op.status === 'cancelled' || (venueId && op.venue_id !== venueId) || !canSeeVenue(op.venue_id)) return null
        const m = db.members.find((row) => row.id === r.member_id)
        return {
          kind: 'open_play' as const,
          registration_id: r.id,
          event_id: op.id,
          event_title: op.title,
          venue_id: op.venue_id ?? null,
          starts_at: op.start_at,
          member_name: m?.full_name ?? 'Player',
          member_code: m?.member_code ?? '',
          fee_amount: r.fee_amount,
          platform_fee_php: r.platform_fee_php,
          payment_reference: r.payment_reference ?? null,
          payment_proof_path: r.payment_proof_path ?? null,
          payment_submitted_at: r.payment_submitted_at ?? null,
          confirm_by: r.confirm_by ?? null,
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)

    const tItems: PendingEventPayment[] = (db.clubTournamentRegistrations ?? [])
      .filter((r) => r.club_id === clubId && r.status === 'awaiting_confirmation')
      .map((r) => {
        const t = (db.clubTournaments ?? []).find((x) => x.id === r.tournament_id && x.club_id === clubId)
        if (!t || (venueId && t.venue_id !== venueId) || !canSeeVenue(t.venue_id)) return null
        const m1 = db.members.find((row) => row.id === r.member_id)
        const m2 = r.partner_member_id ? db.members.find((row) => row.id === r.partner_member_id) : undefined
        return {
          kind: 'tournament' as const,
          registration_id: r.id,
          event_id: t.id,
          event_title: t.title,
          venue_id: t.venue_id ?? null,
          starts_at: t.scheduled_at ?? null,
          member_name: `${m1?.full_name ?? 'Player'}${m2 ? ` & ${m2.full_name}` : ''}`,
          member_code: m1?.member_code ?? '',
          fee_amount: r.fee_amount,
          platform_fee_php: r.platform_fee_php ?? 0,
          payment_reference: r.payment_reference ?? null,
          payment_proof_path: r.payment_proof_path ?? null,
          payment_submitted_at: r.payment_submitted_at ?? null,
          confirm_by: r.confirm_by ?? null,
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)

    return [...opItems, ...tItems].sort((a, b) => {
      const ca = a.confirm_by ? new Date(a.confirm_by).getTime() : Number.MAX_SAFE_INTEGER
      const cb = b.confirm_by ? new Date(b.confirm_by).getTime() : Number.MAX_SAFE_INTEGER
      if (ca !== cb) return ca - cb
      return (a.payment_submitted_at ? new Date(a.payment_submitted_at).getTime() : 0)
        - (b.payment_submitted_at ? new Date(b.payment_submitted_at).getTime() : 0)
    })
  },
  createOpenPlay(input: {
    title: string
    court_id?: string | null
    venue_id?: string | null
    start_at: string
    end_at: string
    capacity: number
    fee: number
    skill_level: SkillLevel
    skill_levels?: OpenPlaySkillLevelOption[]
    skill_level_other?: string | null
    notes?: string | null
    is_published?: boolean
    signup_deadline?: string | null
    eligibility?: EventEligibility
    platform_fee_php?: number
    waitlist_offer_minutes?: number
    created_by?: string
  }) {
    const db = load()
    const clubId = activeClubId(db)
    const court = input.court_id
      ? db.courts.find((candidate) => candidate.id === input.court_id && candidate.club_id === clubId)
      : undefined
    if (input.court_id && !court) throw new Error('Court not found')
    const normalizedSkill = normalizeSkillSelection(input)
    const op: OpenPlaySession = {
      id: uid('op'),
      club_id: court?.club_id ?? clubId,
      venue_id: input.venue_id ?? court?.venue_id,
      title: input.title,
      court_id: input.court_id ?? null,
      start_at: input.start_at,
      end_at: input.end_at,
      capacity: input.capacity,
      fee: input.fee,
      skill_level: normalizedSkill.skill_level,
      skill_levels: normalizedSkill.skill_levels,
      skill_level_other: normalizedSkill.skill_level_other,
      status: 'open',
      notes: input.notes ?? null,
      is_published: input.is_published ?? true,
      signup_deadline: input.signup_deadline ?? null,
      eligibility: input.eligibility ?? 'everyone',
      platform_fee_php: Number(input.platform_fee_php ?? 0),
      waitlist_offer_minutes: Number(input.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES),
      created_by: input.created_by ?? null,
      created_at: todayISO(),
    }
    db.openPlays.unshift(op)
    save(db)
    return hydrateStaffOpenPlay(db, op)
  },
  joinOpenPlay(openPlayId: string, memberId: string, userId: string) {
    const db = load()
    const clubId = activeClubId(db)
    const op = db.openPlays.find((x) => x.id === openPlayId && x.club_id === clubId)
    if (!op || !op.club_id) throw new Error('Session not found')
    const opClubId = op.club_id
    if (op.status === 'cancelled' || op.status === 'completed') throw new Error('Session closed')
    const member = db.members.find((m) => m.id === memberId)
    if (member && member.club_id !== opClubId) throw new Error('Member belongs to another club')
    const existing = db.openPlaySignups.find(
      (s) => s.open_play_id === openPlayId && s.member_id === memberId && s.status !== 'cancelled',
    )
    if (existing) throw new Error('Already signed up')
    const joined = openPlayOccupiedCount(db, openPlayId)
    const status = joined >= op.capacity ? 'waitlist' : 'joined'
    const row: OpenPlaySignup = {
      id: uid('ops'),
      club_id: opClubId,
      venue_id: op.venue_id ?? undefined,
      open_play_id: openPlayId,
      member_id: memberId,
      status,
      created_at: todayISO(),
    }
    db.openPlaySignups.push(row)
    if (status === 'joined' && op.fee > 0) {
      db.transactions.unshift({
        id: uid('tx'),
        club_id: opClubId,
        venue_id: op.venue_id ?? null,
        verification_status: 'unverified',
        member_id: memberId,
        amount: op.fee,
        type: 'other',
        description: `Open play: ${op.title}`,
        created_at: todayISO(),
        created_by: userId,
      })
    }
    db.notifications.unshift({
      id: uid('n'),
      club_id: opClubId,
      venue_id: op.venue_id ?? null,
      user_id: userId,
      title: status === 'joined' ? 'Open play joined' : 'Waitlisted',
      body:
        status === 'joined'
          ? `${op.title} · ${fmtDateTime(op.start_at)}. You're in!`
          : `${op.title} is full — you're on the waitlist.`,
      read: false,
      created_at: todayISO(),
    })
    if (status === 'joined') {
      const fire = new Date(new Date(op.start_at).getTime() - 60 * 60000)
      db.reminders.push({
        id: uid('rm'),
        club_id: opClubId,
        venue_id: op.venue_id ?? null,
        user_id: userId,
        kind: 'open_play_reminder',
        title: 'Open play in 1 hour',
        body: op.title,
        fire_at: fire.toISOString(),
        sent_at: null,
        open_play_id: op.id,
      })
    }
    save(db)
    return { signup: row, session: hydrateStaffOpenPlay(db, op) }
  },
  leaveOpenPlay(openPlayId: string, memberId: string) {
    const db = load()
    const s = db.openPlaySignups.find(
      (x) => x.open_play_id === openPlayId && x.member_id === memberId && x.status !== 'cancelled',
    )
    if (!s) return
    s.status = 'cancelled'
    const wait = db.openPlaySignups
      .filter((x) => x.open_play_id === openPlayId && x.status === 'waitlist')
      .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))[0]
    if (wait) wait.status = 'joined'
    save(db)
  },
  platformOpenPlayOptions(clubId: string): { venues: Venue[]; courts: Court[] } {
    const db = load()
    requirePlatform(db)
    findClub(db, clubId)
    const venues = db.venues
      .filter((v) => v.club_id === clubId && v.is_active)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
    const courts = db.courts
      .filter((c) => c.club_id === clubId)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
    return { venues, courts }
  },
  platformListOpenPlays(clubId: string, includePast = false, venueId?: string): OpenPlaySession[] {
    const db = load()
    requirePlatform(db)
    findClub(db, clubId)
    const now = Date.now() - 30 * 60000
    let dirty = false
    const rows = db.openPlays
      .filter((op) => op.club_id === clubId && (!venueId || op.venue_id === venueId) && (includePast || (op.status !== 'cancelled' && new Date(op.end_at).getTime() >= now)))
      .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at))
    for (const op of rows) {
      if (sweepOpenPlay(db, op)) dirty = true
    }
    if (dirty) save(db)
    return rows.map((op) => hydrateStaffOpenPlay(db, op))
  },
  platformCreateOpenPlay(
    clubId: string,
    input: SaveOpenPlayInput,
  ): OpenPlaySession {
    return this.saveOpenPlay({ ...input, club_id: clubId })
  },
  addOpenPlayWalkIn(input: AddOpenPlayWalkInInput): OpenPlayRegistration {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const op = db.openPlays.find((x) => x.id === input.open_play_id)
    if (!op) throw new Error('Open play session not found')
    if (op.host_user_id) {
      const isHost = op.host_user_id === userId
      const isMgr = (db.openPlayManagers ?? []).some((m) => m.open_play_id === op.id && m.user_id === userId)
      if (!isHost && !isMgr) throw new Error('You do not have permission to manage this session')
      if (op.status === 'cancelled' || op.status === 'completed') {
        throw new Error('Cannot add walk-ins to a closed or cancelled session')
      }
      const guestName = input.guest_name ? tidyName(input.guest_name) : ''
      if (!guestName) throw new Error('Enter the walk-in guest name')
      const nowMs = Date.now()
      const regs = ensureOpRegs(db)
      const occupied = regs.filter((r) => r.open_play_id === op.id && isOccupying(r, nowMs)).length
      const isOver = occupied >= op.capacity
      if (isOver && !input.allow_over_capacity) {
        throw new Error('Session is full. Turn on "Seat past capacity" to add a walk-in.')
      }
      const amount = input.payment_method === 'comped'
        ? 0
        : Math.round(Math.max(0, Number(input.amount ?? op.fee ?? 0)) * 100) / 100
      const reg: OpenPlayRegistration = {
        id: uid('opr'),
        club_id: null,
        venue_id: null,
        open_play_id: op.id,
        member_id: null,
        guest_name: guestName,
        is_walk_in: true,
        is_over_capacity: isOver,
        door_payment_method: input.payment_method,
        checked_in_at: new Date(nowMs).toISOString(),
        status: 'confirmed',
        fee_amount: amount,
        platform_fee_php: 0,
        confirmed_at: new Date(nowMs).toISOString(),
        created_at: new Date(nowMs).toISOString(),
        updated_at: new Date(nowMs).toISOString(),
      }
      regs.push(reg)
      save(db)
      return { ...reg, member_name: guestName, member_code: 'Guest' }
    }
    if (!op.club_id) throw new Error('Open play session not found')
    const isSuper = isPlatformSuperadmin(db, userId)
    const role = clubRoleFor(db, userId, op.club_id)
    const isMgr = (db.openPlayManagers ?? []).some((m) => m.club_id === op.club_id && m.open_play_id === op.id && m.user_id === userId)
    if (!isSuper && !isMgr && role !== 'admin' && role !== 'staff') {
      throw new Error('You do not have permission to manage this session')
    }
    if (op.status === 'cancelled' || op.status === 'completed') {
      throw new Error('Cannot add walk-ins to a closed or cancelled session')
    }
    const guestName = input.guest_name ? tidyName(input.guest_name) : ''
    if (Boolean(input.member_id) === Boolean(guestName)) {
      throw new Error('Pick a club member or enter a guest name')
    }
    const nowMs = Date.now()
    sweepOpenPlay(db, op, nowMs)
    const regs = ensureOpRegs(db)
    let memberName: string | undefined
    if (input.member_id) {
      const m = db.members.find((row) => row.club_id === op.club_id && row.id === input.member_id)
      if (!m) throw new Error('Member not found in this club')
      memberName = m.full_name
      if (regs.some((r) => r.open_play_id === op.id && r.member_id === m.id && ACTIVE_OP_STATUSES.has(r.status))) {
        throw new Error('This player already has a spot or waitlist entry in this session')
      }
    }
    const occupied = openPlayOccupiedCount(db, op.id, nowMs)
    const isOver = occupied >= op.capacity
    if (isOver && !input.allow_over_capacity) {
      throw new Error('Session is full. Turn on "Seat past capacity" to add a walk-in.')
    }
    const amount = input.payment_method === 'comped'
      ? 0
      : Math.round(Math.max(0, Number(input.amount ?? op.fee ?? 0)) * 100) / 100
    if (!Number.isFinite(amount) || amount < 0 || amount > 100000) {
      throw new Error('Amount must be between 0 and 100,000 PHP')
    }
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
        description: `Open play walk-in: ${op.title} · ${memberName ?? guestName} (${input.payment_method})`,
        created_at: new Date(nowMs).toISOString(),
        created_by: userId,
      })
    }
    const reg: OpenPlayRegistration = {
      id: uid('opr'),
      club_id: op.club_id,
      venue_id: op.venue_id ?? null,
      open_play_id: op.id,
      member_id: input.member_id ?? null,
      guest_name: guestName || null,
      is_walk_in: true,
      is_over_capacity: isOver,
      door_payment_method: input.payment_method,
      checked_in_at: new Date(nowMs).toISOString(),
      status: 'confirmed',
      fee_amount: amount,
      platform_fee_php: 0,
      confirmed_at: new Date(nowMs).toISOString(),
      transaction_id: txId,
      created_at: new Date(nowMs).toISOString(),
      updated_at: new Date(nowMs).toISOString(),
    }
    regs.push(reg)
    save(db)
    return {
      ...reg,
      member_name: memberName ?? guestName ?? 'Walk-in guest',
      member_code: input.member_id ? (db.members.find((m) => m.id === input.member_id)?.member_code ?? '') : 'Guest',
    }
  },
  toggleOpenPlayCheckIn(registrationId: string, checkedIn: boolean): OpenPlayRegistration {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const reg = ensureOpRegs(db).find((r) => r.id === registrationId)
    if (!reg) throw new Error('Registration not found')
    const op = db.openPlays.find((x) => x.id === reg.open_play_id)
    if (!op) throw new Error('Open play session not found')
    if (op.host_user_id) {
      const isHost = op.host_user_id === userId
      const isMgr = (db.openPlayManagers ?? []).some((m) => m.open_play_id === op.id && m.user_id === userId)
      if (!isHost && !isMgr) throw new Error('You do not have permission to manage this session')
      if (reg.status !== 'confirmed') throw new Error('Only confirmed players can be checked in')
      reg.checked_in_at = checkedIn ? todayISO() : null
      reg.updated_at = todayISO()
      save(db)
      const p = reg.user_id ? db.profiles.find((row) => row.id === reg.user_id) : undefined
      return { ...reg, member_name: p?.full_name ?? reg.guest_name ?? 'Walk-in guest', member_code: reg.guest_name ? 'Guest' : '' }
    }
    if (!op.club_id) throw new Error('Open play session not found')
    const isSuper = isPlatformSuperadmin(db, userId)
    const role = clubRoleFor(db, userId, op.club_id)
    const isMgr = (db.openPlayManagers ?? []).some((m) => m.club_id === op.club_id && m.open_play_id === op.id && m.user_id === userId)
    if (!isSuper && !isMgr && role !== 'admin' && role !== 'staff') {
      throw new Error('You do not have permission to manage this session')
    }
    if (reg.status !== 'confirmed') throw new Error('Only confirmed players can be checked in')
    reg.checked_in_at = checkedIn ? todayISO() : null
    reg.updated_at = todayISO()
    save(db)
    const m = reg.member_id ? db.members.find((row) => row.id === reg.member_id) : undefined
    return { ...reg, member_name: m?.full_name ?? reg.guest_name ?? 'Walk-in guest', member_code: m?.member_code ?? 'Guest' }
  },
  removeOpenPlayPlayer(registrationId: string, reason?: string | null): OpenPlayRegistration {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const reg = ensureOpRegs(db).find((r) => r.id === registrationId)
    if (!reg) throw new Error('Registration not found')
    const op = db.openPlays.find((x) => x.id === reg.open_play_id)
    if (!op) throw new Error('Open play session not found')
    if (op.host_user_id) {
      const isHost = op.host_user_id === userId
      const isMgr = (db.openPlayManagers ?? []).some((m) => m.open_play_id === op.id && m.user_id === userId)
      if (!isHost && !isMgr) throw new Error('You do not have permission to manage this session')
      reg.status = 'cancelled'
      reg.decision_reason = reason?.trim() || 'Removed by host'
      reg.waitlist_position = null
      reg.hold_expires_at = null
      reg.offer_expires_at = null
      reg.checked_in_at = null
      reg.updated_at = todayISO()
      save(db)
      const p = reg.user_id ? db.profiles.find((row) => row.id === reg.user_id) : undefined
      return { ...reg, member_name: p?.full_name ?? reg.guest_name ?? 'Walk-in guest', member_code: reg.guest_name ? 'Guest' : '' }
    }
    if (!op.club_id) throw new Error('Open play session not found')
    const isSuper = isPlatformSuperadmin(db, userId)
    const role = clubRoleFor(db, userId, op.club_id)
    const isMgr = (db.openPlayManagers ?? []).some((m) => m.club_id === op.club_id && m.open_play_id === op.id && m.user_id === userId)
    if (!isSuper && !isMgr && role !== 'admin' && role !== 'staff') {
      throw new Error('You do not have permission to manage this session')
    }
    reg.status = 'cancelled'
    reg.decision_reason = reason?.trim() || 'Removed by host'
    reg.waitlist_position = null
    reg.hold_expires_at = null
    reg.offer_expires_at = null
    reg.checked_in_at = null
    reg.updated_at = todayISO()
    sweepOpenPlay(db, op)
    save(db)
    const m = reg.member_id ? db.members.find((row) => row.id === reg.member_id) : undefined
    return { ...reg, member_name: m?.full_name ?? reg.guest_name ?? 'Walk-in guest', member_code: m?.member_code ?? 'Guest' }
  },
  createOpenPlaySeries(input: CreateOpenPlaySeriesInput): CreateOpenPlaySeriesResult {
    const db = load()
    const clubId = input.club_id ?? activeClubId(db)
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const isSuper = isPlatformSuperadmin(db, userId)
    if (!isSuper && clubRoleFor(db, userId, clubId) !== 'admin') {
      throw new Error('Club admin access required')
    }
    const weeks = Math.round(Number(input.repeat_weeks))
    if (!Number.isFinite(weeks) || weeks < 2 || weeks > 26) {
      throw new Error('Repeat weeks must be between 2 and 26')
    }
    const normalizedSkill = normalizeSkillSelection(input)
    const seriesId = uid('opsr')
    db.openPlaySeries ??= []
    db.openPlaySeries.push({ id: seriesId, club_id: clubId, title: input.title.trim(), session_count: weeks, created_at: todayISO() })
    const startMs = new Date(input.start_at).getTime()
    const endMs = new Date(input.end_at).getTime()
    const deadlineOffset = input.signup_deadline ? startMs - new Date(input.signup_deadline).getTime() : null
    const seriesCourtIds = resolveRequestedCourtIds(input)
    const venueId = input.venue_id
      ?? (seriesCourtIds[0] ? db.courts.find((c) => c.id === seriesCourtIds[0] && c.club_id === clubId)?.venue_id : undefined)
      ?? db.venues.find((v) => v.club_id === clubId && v.is_active)?.id
    const sessionIds: string[] = []
    for (let i = 0; i < weeks; i += 1) {
      const sMs = startMs + i * 7 * 86400000
      const eMs = endMs + i * 7 * 86400000
      if (venueId && seriesCourtIds.length > 0) {
        try {
          assertDemoCourtsFree(db, clubId, venueId, seriesCourtIds, new Date(sMs).toISOString(), new Date(eMs).toISOString())
        } catch (err) {
          throw new Error(`Week ${i + 1}: ${err instanceof Error ? err.message : 'court conflict'}`)
        }
      }
      const op: OpenPlaySession = {
        id: uid('op'),
        club_id: clubId,
        venue_id: venueId,
        series_id: seriesId,
        title: input.title.trim(),
        court_id: seriesCourtIds[0] ?? null,
        court_ids: seriesCourtIds,
        start_at: new Date(sMs).toISOString(),
        end_at: new Date(eMs).toISOString(),
        capacity: input.capacity,
        fee: input.fee,
        platform_fee_php: Number(input.platform_fee_php ?? 0),
        skill_level: normalizedSkill.skill_level,
        skill_levels: normalizedSkill.skill_levels,
        skill_level_other: normalizedSkill.skill_level_other,
        status: 'open',
        notes: input.notes?.trim() || null,
        is_published: input.is_published ?? true,
        signup_deadline: deadlineOffset != null ? new Date(sMs - deadlineOffset).toISOString() : null,
        eligibility: input.eligibility ?? 'everyone',
        waitlist_offer_minutes: Number(input.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES),
        created_by: userId,
        created_at: todayISO(),
      }
      db.openPlays.push(op)
      sessionIds.push(op.id)
    }
    save(db)
    return { series_id: seriesId, created_count: weeks, session_ids: sessionIds }
  },
  cancelOpenPlaySeries(seriesId: string, fromStartAt?: string | null): { series_id: string; cancelled_count: number } {
    const db = load()
    const clubId = activeClubId(db)
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const isSuper = isPlatformSuperadmin(db, userId)
    if (!isSuper && clubRoleFor(db, userId, clubId) !== 'admin') {
      throw new Error('Club admin access required')
    }
    const cutoff = fromStartAt ? new Date(fromStartAt).getTime() : Date.now()
    let count = 0
    for (const op of db.openPlays) {
      if (
        op.series_id === seriesId
        && (isSuper || op.club_id === clubId)
        && (op.status === 'open' || op.status === 'full')
        && new Date(op.start_at).getTime() >= cutoff
      ) {
        op.status = 'cancelled'
        count += 1
      }
    }
    save(db)
    return { series_id: seriesId, cancelled_count: count }
  },
  openPlayAvailableCourts(
    clubId: string,
    venueId: string,
    startAt: string,
    endAt: string,
    excludeOpenPlayId?: string,
  ): OpenPlayAvailableCourt[] {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    if (!isPlatformSuperadmin(db, userId)) {
      const role = clubRoleFor(db, userId, clubId)
      if (role !== 'admin' && role !== 'staff') throw new Error('Staff or admin access required')
    }
    if (!venueId || !startAt || !endAt || new Date(endAt).getTime() <= new Date(startAt).getTime()) {
      throw new Error('Choose a valid location and time range')
    }
    return db.courts
      .filter((c) => c.club_id === clubId && c.venue_id === venueId)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((c) => ({
        ...c,
        is_available: c.status !== 'maintenance'
          && isSlotFree(db, { courtId: c.id, start_at: startAt, end_at: endAt, ignoreOpenPlayId: excludeOpenPlayId }),
      }))
  },

  markOpenPlayRefunded(registrationId: string): OpenPlayRegistration {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const reg = ensureOpRegs(db).find((r) => r.id === registrationId)
    if (!reg) throw new Error('Registration not found')
    const isSuper = isPlatformSuperadmin(db, userId)
    if (!isSuper && clubRoleFor(db, userId, reg.club_id) !== 'admin') {
      throw new Error('Club admin access required')
    }
    if (reg.refund_status !== 'manual_refund_required') {
      throw new Error('This registration is not flagged for a manual refund')
    }
    reg.refund_status = 'refunded'
    reg.refunded_at = todayISO()
    reg.updated_at = todayISO()
    if (isSuper) {
      audit(db, userId, 'open_play.refund_marked', reg.club_id ?? null, { registration_id: reg.id, open_play_id: reg.open_play_id })
    }
    save(db)
    return { ...reg }
  },

  cancelOpenPlay(openPlayId: string, clubIdOverride?: string): { id: string; status: 'cancelled' } {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (op?.host_user_id) {
      if (op.host_user_id !== userId) {
        throw new Error('Only the event host can cancel this session')
      }
      if (op.status === 'cancelled') return { id: op.id, status: 'cancelled' }
      op.status = 'cancelled'
      op.is_published = false
      op.cancelled_at = todayISO()
      save(db)
      return { id: op.id, status: 'cancelled' }
    }
    const isSuper = isPlatformSuperadmin(db, userId)
    const clubId = clubIdOverride ?? activeClubId(db)
    const clubOp = db.openPlays.find((x) => x.id === openPlayId && (isSuper ? (!clubIdOverride || x.club_id === clubIdOverride) : x.club_id === clubId))
    if (!clubOp || !clubOp.club_id) throw new Error('Open play session not found')
    if (!isSuper && clubRoleFor(db, userId, clubOp.club_id) !== 'admin') {
      throw new Error('Club admin access required')
    }
    const targetOp = clubOp
    if (targetOp.status === 'cancelled') {
      return { id: targetOp.id, status: 'cancelled' }
    }
    if ((targetOp.status !== 'open' && targetOp.status !== 'full') || new Date(targetOp.end_at).getTime() <= Date.now()) {
      throw new Error('This session has already ended, so it cannot be cancelled')
    }
    targetOp.status = 'cancelled'
    targetOp.is_published = false
    targetOp.cancelled_at = todayISO()
    const notifiedUsers = new Set<string>()
    for (const r of ensureOpRegs(db)) {
      if (r.open_play_id !== targetOp.id || r.club_id !== targetOp.club_id) continue
      if (['confirmed', 'awaiting_confirmation', 'holding', 'offered', 'waitlisted'].includes(r.status)) {
        const member = r.member_id ? db.members.find((m) => m.club_id === targetOp.club_id && m.id === r.member_id) : undefined
        const paid = (r.status === 'awaiting_confirmation' || r.status === 'confirmed')
          && Boolean(r.payment_submitted_at || r.payment_reference)
          && Number(r.fee_amount ?? 0) + Number(r.platform_fee_php ?? 0) > 0
        if (paid && r.refund_status !== 'refunded') {
          r.refund_status = 'manual_refund_required'
          r.refund_flagged_at = todayISO()
        }
        if (member?.user_id && !notifiedUsers.has(member.user_id)) {
          notifiedUsers.add(member.user_id)
          notifyMember(
            db, targetOp.club_id!, targetOp.venue_id ?? undefined, member.id, 'Open play cancelled',
            paid
              ? `${targetOp.title} has been cancelled by the club. Your payment is flagged for a manual refund.`
              : `${targetOp.title} has been cancelled by the club.`,
          )
        }
      }
      if (r.status === 'holding' || r.status === 'offered' || r.status === 'waitlisted') {
        r.status = 'cancelled'
        r.hold_expires_at = null
        r.offer_expires_at = null
        r.waitlist_position = null
        r.decision_reason = 'Session cancelled by club'
        r.updated_at = todayISO()
      }
    }
    if (isSuper) {
      audit(db, userId, 'open_play.cancel', targetOp.club_id ?? null, { open_play_id: targetOp.id, title: targetOp.title })
    }
    save(db)
    return { id: targetOp.id, status: 'cancelled' }
  },
  deleteOpenPlay(openPlayId: string, clubIdOverride?: string): { id: string; deleted: true } {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const hostedIdx = db.openPlays.findIndex((x) => x.id === openPlayId && Boolean(x.host_user_id))
    if (hostedIdx >= 0) {
      const hostedOp = db.openPlays[hostedIdx]
      if (hostedOp.host_user_id !== userId) {
        throw new Error('Only the event host can delete this session')
      }
      const hasRegs = ensureOpRegs(db).some((r) => r.open_play_id === hostedOp.id)
      const rallyIds = new Set((db.rallySessions ?? []).filter((rs) => rs.open_play_id === hostedOp.id).map((rs) => rs.id))
      const hasRallyMatches = rallyIds.size > 0 && (db.rallyMatches ?? []).some((rm) => rallyIds.has(rm.rally_session_id))
      if (hasRegs || hasRallyMatches) {
        throw new Error('This session already has player registrations or game history. Cancel it instead.')
      }
      db.openPlays.splice(hostedIdx, 1)
      if (rallyIds.size > 0) {
        db.rallySessions = (db.rallySessions ?? []).filter((rs) => !rallyIds.has(rs.id))
        db.rallyPlayers = (db.rallyPlayers ?? []).filter((rp) => !rallyIds.has(rp.rally_session_id))
      }
      db.openPlayManagers = (db.openPlayManagers ?? []).filter((m) => m.open_play_id !== hostedOp.id)
      db.openPlayMessages = (db.openPlayMessages ?? []).filter((m) => m.open_play_id !== hostedOp.id)
      save(db)
      return { id: hostedOp.id, deleted: true }
    }
    const isSuper = isPlatformSuperadmin(db, userId)
    const clubId = clubIdOverride ?? activeClubId(db)
    const idx = db.openPlays.findIndex((x) => x.id === openPlayId && (isSuper ? (!clubIdOverride || x.club_id === clubIdOverride) : x.club_id === clubId))
    if (idx < 0) throw new Error('Open play session not found')
    const op = db.openPlays[idx]
    if (!op.club_id) throw new Error('Open play session not found')
    if (!isSuper && clubRoleFor(db, userId, op.club_id) !== 'admin') {
      throw new Error('Club admin access required')
    }
    const hasRegs = ensureOpRegs(db).some((r) => r.club_id === op.club_id && r.open_play_id === op.id)
    const hasSignups = db.openPlaySignups.some((s) => s.club_id === op.club_id && s.open_play_id === op.id)
    const rallyIds = new Set((db.rallySessions ?? []).filter((rs) => rs.club_id === op.club_id && rs.open_play_id === op.id).map((rs) => rs.id))
    const hasRallyMatches = rallyIds.size > 0 && (db.rallyMatches ?? []).some((rm) => rallyIds.has(rm.rally_session_id))
    if (hasRegs || hasSignups || hasRallyMatches) {
      throw new Error('This session already has player registrations or game history. Cancel it instead.')
    }
    db.openPlays.splice(idx, 1)
    if (rallyIds.size > 0) {
      db.rallySessions = (db.rallySessions ?? []).filter((rs) => !rallyIds.has(rs.id))
      db.rallyPlayers = (db.rallyPlayers ?? []).filter((rp) => !rallyIds.has(rp.rally_session_id))
    }
    db.openPlayManagers = (db.openPlayManagers ?? []).filter((m) => !(m.club_id === op.club_id && m.open_play_id === op.id))
    db.openPlayMessages = (db.openPlayMessages ?? []).filter((m) => !(m.club_id === op.club_id && m.open_play_id === op.id))
    if (isSuper) {
      audit(db, userId, 'open_play.delete', op.club_id, { open_play_id: op.id, title: op.title })
    }
    save(db)
    return { id: op.id, deleted: true }
  },
}
