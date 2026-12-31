import type {
  CheckoutPaymentMethod,
  HostBookableVenueOption,
  OpenPlayManager,
  OpenPlayRegistration,
  OpenPlaySession,
  PlayerPaymentMethod,
  PlayerPaymentMethodInput,
  PublicOpenPlayDetail,
  PublicOpenPlayRosterPlayer,
  SavePlayerHostedOpenPlayInput,
} from '../../types'
import {
  DEFAULT_WAITLIST_OFFER_MINUTES,
  EVENT_HOLD_MINUTES,
  MAX_ACTIVE_HOSTED_OPEN_PLAYS,
  legacySkillLevelFromSelections,
  resolveOpenPlaySkillLevels,
} from '../../types'
import { activeClubId, clubRoleFor, isPlatformSuperadmin } from './access'
import { tidyName } from './account'
import { todayISO, uid } from './common'
import type { DemoDB } from './model'
import { load, save } from './persistence'
import { audit, requirePlatform } from './platform'

const ACTIVE_OP_STATUSES = new Set<OpenPlayRegistration['status']>([
  'holding',
  'awaiting_confirmation',
  'confirmed',
  'waitlisted',
  'offered',
])

function manilaYmd(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function formatPublicName(fullName?: string | null, nickname?: string | null, visibility?: string | null): string {
  if ((visibility ?? 'display_name') === 'hidden') return 'Anonymous player'
  const nick = tidyName(nickname)
  if (nick) return nick
  const full = tidyName(fullName)
  if (!full) return 'Player'
  const parts = full.split(' ')
  return parts.length <= 1 ? full : `${parts[0]} ${parts[parts.length - 1][0]}.`
}

function hostDisplayNameFor(db: DemoDB, userId?: string | null): string {
  if (!userId) return 'Community host'
  const p = db.profiles.find((x) => x.id === userId)
  return formatPublicName(p?.full_name, p?.nickname, 'display_name')
}

function isOccupying(r: OpenPlayRegistration, nowMs = Date.now()): boolean {
  if (r.status === 'confirmed' || r.status === 'awaiting_confirmation') return true
  if (r.status === 'holding') return !r.hold_expires_at || new Date(r.hold_expires_at).getTime() > nowMs
  if (r.status === 'offered') return !r.offer_expires_at || new Date(r.offer_expires_at).getTime() > nowMs
  return false
}

function sweepHostedRegistrations(db: DemoDB, op: OpenPlaySession, nowMs = Date.now()) {
  const regs = (db.openPlayRegistrations ?? []).filter((r) => r.open_play_id === op.id)
  for (const r of regs) {
    if (r.status === 'holding' && r.hold_expires_at && new Date(r.hold_expires_at).getTime() <= nowMs) {
      r.status = 'expired'
      r.hold_expires_at = null
      r.updated_at = new Date(nowMs).toISOString()
    }
    if (r.status === 'offered' && r.offer_expires_at && new Date(r.offer_expires_at).getTime() <= nowMs) {
      r.status = 'expired'
      r.offer_expires_at = null
      r.updated_at = new Date(nowMs).toISOString()
    }
  }
  const waitlisted = regs
    .filter((r) => r.status === 'waitlisted')
    .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))
  let occupied = regs.filter((r) => isOccupying(r, nowMs)).length
  const offerMins = op.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES
  while (occupied < op.capacity && waitlisted.length > 0) {
    const next = waitlisted.shift()!
    next.status = 'offered'
    next.waitlist_position = null
    next.offer_expires_at = new Date(nowMs + offerMins * 60000).toISOString()
    next.updated_at = new Date(nowMs).toISOString()
    occupied += 1
  }
  waitlisted.forEach((r, idx) => {
    r.waitlist_position = idx + 1
  })
}

function normalizePlaceName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function activeClubsMap(db: DemoDB) {
  const accountStatusByClub = new Map<string, string>()
  for (const acct of db.clubAccounts) {
    accountStatusByClub.set(acct.club_id, acct.status)
  }
  const activeClubs = new Map<string, (typeof db.clubs)[number]>()
  for (const club of db.clubs) {
    if (!club.is_active) continue
    const acctStatus = accountStatusByClub.get(club.id)
    if (acctStatus && acctStatus !== 'active') continue
    activeClubs.set(club.id, club)
  }
  return activeClubs
}

function findMatchingBrinelyPlaceName(db: DemoDB, customPlaceName: string): string | null {
  const normCustom = normalizePlaceName(customPlaceName)
  if (!normCustom) return null
  const activeClubs = activeClubsMap(db)
  for (const club of activeClubs.values()) {
    const normClub = normalizePlaceName(club.name)
    if (normClub.length >= 4 && (normCustom === normClub || normCustom.includes(normClub))) {
      return club.name
    }
  }
  for (const venue of db.venues) {
    if (venue.is_active === false) continue
    if (!activeClubs.has(venue.club_id)) continue
    const normVenue = normalizePlaceName(venue.name)
    if (normVenue.length >= 4 && (normCustom === normVenue || normCustom.includes(normVenue))) {
      return venue.name
    }
  }
  return null
}

function findCoveringConfirmedBooking(
  db: DemoDB,
  userId: string,
  venueId: string,
  startIso: string,
  endIso: string,
) {
  const memberIds = new Set(db.members.filter((m) => m.user_id === userId).map((m) => m.id))
  if (memberIds.size === 0) return null
  const startMs = new Date(startIso).getTime()
  const endMs = new Date(endIso).getTime()
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null

  let best: (typeof db.bookings)[number] | null = null
  for (const b of db.bookings) {
    if (!memberIds.has(b.member_id)) continue
    if (b.status !== 'confirmed') continue
    const court = db.courts.find((c) => c.id === b.court_id)
    const bVenueId = court?.venue_id ?? b.venue_id
    if (bVenueId !== venueId) continue
    const bStartMs = new Date(b.start_at).getTime()
    const bEndMs = new Date(b.end_at).getTime()
    if (bStartMs <= startMs && bEndMs >= endMs) {
      if (!best || bStartMs < new Date(best.start_at).getTime()) {
        best = b
      }
    }
  }
  return best
}

export function hostActiveOpenPlayCount(db: DemoDB, userId: string): number {
  const nowMs = Date.now()
  const keys = new Set<string>()
  for (const op of db.openPlays) {
    if (op.host_user_id !== userId) continue
    if (op.status !== 'open') continue
    if (op.venue_approval_status === 'declined') continue
    if (new Date(op.end_at).getTime() <= nowMs) continue
    if (op.hidden_by_platform) continue
    keys.add(op.series_id ?? op.id)
  }
  return keys.size
}

function hostBookableVenuesFor(
  db: DemoDB,
  userId: string,
  dateYmd: string,
  startAt?: string | null,
  endAt?: string | null,
): HostBookableVenueOption[] {
  const memberIds = new Set(db.members.filter((m) => m.user_id === userId).map((m) => m.id))
  const bookingsByVenue = new Map<string, (typeof db.bookings)[number]>()
  const hasRange = Boolean(startAt && endAt)
  const reqStartMs = startAt ? new Date(startAt).getTime() : NaN
  const reqEndMs = endAt ? new Date(endAt).getTime() : NaN
  const validRange = hasRange && Number.isFinite(reqStartMs) && Number.isFinite(reqEndMs) && reqEndMs > reqStartMs

  if (memberIds.size > 0 && (validRange || dateYmd)) {
    for (const b of db.bookings) {
      if (!memberIds.has(b.member_id)) continue
      // Only confirmed (paid/club-approved) bookings count — never pending holds or cancelled rows.
      if (b.status !== 'confirmed') continue
      if (validRange) {
        const bStartMs = new Date(b.start_at).getTime()
        const bEndMs = new Date(b.end_at).getTime()
        if (bStartMs > reqStartMs || bEndMs < reqEndMs) continue
      } else if (manilaYmd(new Date(b.start_at)) !== dateYmd) {
        continue
      }
      const court = db.courts.find((c) => c.id === b.court_id)
      const venueId = court?.venue_id ?? b.venue_id
      if (!venueId) continue
      const prev = bookingsByVenue.get(venueId)
      if (!prev || +new Date(b.start_at) < +new Date(prev.start_at)) {
        bookingsByVenue.set(venueId, b)
      }
    }
  }

  const activeClubs = activeClubsMap(db)

  const out: HostBookableVenueOption[] = []
  for (const venue of db.venues) {
    if (venue.is_active === false) continue
    const club = activeClubs.get(venue.club_id)
    if (!club) continue
    const booking = bookingsByVenue.get(venue.id)
    out.push({
      venue_id: venue.id,
      venue_name: venue.name,
      club_id: club.id,
      club_name: club.name,
      club_slug: club.slug,
      address: venue.address ?? null,
      city: venue.city ?? null,
      latitude: venue.latitude ?? null,
      longitude: venue.longitude ?? null,
      has_booking: Boolean(booking),
      booking_id: booking?.id ?? null,
      booking_start_at: booking?.start_at ?? null,
      booking_end_at: booking?.end_at ?? null,
    })
  }

  return out.sort((a, b) => {
    const aBooked = a.has_booking ? 1 : 0
    const bBooked = b.has_booking ? 1 : 0
    if (aBooked !== bBooked) return bBooked - aBooked
    const clubCmp = a.club_name.localeCompare(b.club_name, undefined, { sensitivity: 'base' })
    if (clubCmp !== 0) return clubCmp
    return a.venue_name.localeCompare(b.venue_name, undefined, { sensitivity: 'base' })
  })
}

function playerCanManageHosted(db: DemoDB, userId: string | null, op: OpenPlaySession): boolean {
  if (!userId || !op.host_user_id) return false
  if (op.host_user_id === userId) return true
  return (db.openPlayManagers ?? []).some((m) => m.open_play_id === op.id && m.user_id === userId)
}

function requireConfirmedHostInDemo(db: DemoDB): string {
  const userId = db.sessionUserId
  if (!userId) throw new Error('Please sign in first.')
  if (isPlatformSuperadmin(db, userId)) {
    throw new Error('Use the club Open Play desk for official club events.')
  }
  const profile = db.profiles.find((p) => p.id === userId) as (typeof db.profiles[number] & { email_confirmed?: boolean }) | undefined
  if (!profile) throw new Error('Account not found.')
  if (profile.email_confirmed === false) {
    throw new Error('Confirm your email address before hosting an Open Play session.')
  }
  return userId
}

function hydrateHostedSession(db: DemoDB, op: OpenPlaySession, viewerId: string | null): OpenPlaySession {
  const nowMs = Date.now()
  const regs = (db.openPlayRegistrations ?? []).filter((r) => r.open_play_id === op.id)
  const confirmedCount = regs.filter((r) => r.status === 'confirmed').length
  const occupiedCount = regs.filter((r) => isOccupying(r, nowMs)).length
  const waitlistCount = regs.filter((r) => r.status === 'waitlisted').length
  const pendingCount = regs.filter((r) => r.status === 'awaiting_confirmation').length
  const checkedInCount = regs.filter((r) => r.status === 'confirmed' && Boolean(r.checked_in_at)).length
  const walkInCount = regs.filter((r) => r.status === 'confirmed' && Boolean(r.is_walk_in)).length
  const venue = op.hosted_venue_id ? db.venues.find((v) => v.id === op.hosted_venue_id) : undefined
  const canManage = playerCanManageHosted(db, viewerId, op)
  const isOwner = Boolean(viewerId && op.host_user_id === viewerId)
  const mgrRow = viewerId ? (db.openPlayManagers ?? []).find((m) => m.open_play_id === op.id && m.user_id === viewerId) : undefined

  const hydratedRegs = canManage
    ? regs
        .slice()
        .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))
        .map((r) => {
          const profile = r.user_id ? db.profiles.find((p) => p.id === r.user_id) : undefined
          const member = r.member_id ? db.members.find((m) => m.id === r.member_id) : undefined
          return {
            ...r,
            member_name: profile?.full_name ?? member?.full_name ?? r.guest_name ?? 'Player',
            member_code: r.guest_name ? 'Guest' : (member?.member_code ?? ''),
            payment_proof_url: r.payment_proof_url ?? r.payment_proof_path ?? null,
          }
        })
    : undefined

  return {
    ...op,
    club_id: null,
    club_slug: null,
    is_player_hosted: true,
    host_display_name: hostDisplayNameFor(db, op.host_user_id),
    venue_name: venue?.name ?? op.custom_place_name ?? null,
    platform_fee_php: 0,
    total_fee: Math.max(0, Number(op.fee ?? 0)),
    skill_levels: resolveOpenPlaySkillLevels(op),
    skill_level_other: op.skill_level_other ?? null,
    confirmed_seats: confirmedCount,
    occupied_seats: occupiedCount,
    seats_taken: occupiedCount,
    spots_left: Math.max(op.capacity - occupiedCount, 0),
    waitlist_count: waitlistCount,
    pending_payment_count: pendingCount,
    checked_in_count: checkedInCount,
    walk_in_count: walkInCount,
    can_confirm_payments: isOwner || Boolean(mgrRow?.can_confirm_payments),
    registrations: hydratedRegs,
  }
}

export const playerHostedOpenPlayOperations = {
  listMyPlayerPaymentMethods(): PlayerPaymentMethod[] {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) return []
    return (db.playerPaymentMethods ?? [])
      .filter((pm) => pm.user_id === userId && pm.is_active)
      .map((pm) => ({ ...pm }))
  },

  saveMyPlayerPaymentMethod(input: PlayerPaymentMethodInput): PlayerPaymentMethod {
    const db = load()
    const userId = requireConfirmedHostInDemo(db)
    const label = tidyName(input.label)
    const accountName = tidyName(input.account_name)
    const accountNumber = input.account_number.trim()
    if (!label || label.length > 80) throw new Error('Enter a payment label (1–80 characters).')
    if (!accountName) throw new Error('Enter the account name.')
    if (!accountNumber) throw new Error('Enter the account number.')
    db.playerPaymentMethods ??= []

    if (input.id) {
      const existing = db.playerPaymentMethods.find((pm) => pm.id === input.id && pm.user_id === userId)
      if (!existing) throw new Error('Payment method not found.')
      existing.label = label
      existing.provider = input.provider
      existing.account_name = accountName
      existing.account_number = accountNumber
      existing.instructions = input.instructions?.trim() || null
      if (input.clear_qr) existing.qr_url = null
      else if (input.qr_data_url) existing.qr_url = input.qr_data_url
      existing.updated_at = todayISO()
      save(db)
      return { ...existing }
    }

    const row: PlayerPaymentMethod = {
      id: uid('ppm'),
      user_id: userId,
      label,
      provider: input.provider,
      account_name: accountName,
      account_number: accountNumber,
      instructions: input.instructions?.trim() || null,
      qr_url: input.qr_data_url ?? null,
      is_active: true,
      created_at: todayISO(),
      updated_at: todayISO(),
    }
    db.playerPaymentMethods.push(row)
    save(db)
    return { ...row }
  },

  deleteMyPlayerPaymentMethod(methodId: string): void {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in first.')
    const pm = (db.playerPaymentMethods ?? []).find((x) => x.id === methodId && x.user_id === userId)
    if (pm) {
      pm.is_active = false
      pm.updated_at = todayISO()
      save(db)
    }
  },

  listMyHostBookableVenues(
    dateYmd: string,
    startAt?: string | null,
    endAt?: string | null,
  ): HostBookableVenueOption[] {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) return []
    return hostBookableVenuesFor(db, userId, dateYmd, startAt, endAt)
  },

  savePlayerHostedOpenPlay(input: SavePlayerHostedOpenPlayInput): OpenPlaySession {
    const db = load()
    const userId = requireConfirmedHostInDemo(db)
    const title = tidyName(input.title)
    if (!title || title.length < 2 || title.length > 120) {
      throw new Error('Enter a title (2–120 characters).')
    }
    const startMs = new Date(input.start_at).getTime()
    const endMs = new Date(input.end_at).getTime()
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new Error('Enter valid start and end times.')
    }
    const capacity = Math.round(Number(input.capacity))
    if (!Number.isFinite(capacity) || capacity < 2 || capacity > 64) {
      throw new Error('Maximum players must be between 2 and 64.')
    }
    const fee = Math.round(Math.max(0, Number(input.fee ?? 0)) * 100) / 100
    if (!Number.isFinite(fee) || fee < 0 || fee > 100000) {
      throw new Error('Enter a valid price per player.')
    }
    const levels = resolveOpenPlaySkillLevels({ skill_level: 'all', skill_levels: input.skill_levels })
    const otherTrimmed = (input.skill_level_other ?? '').trim()
    if (levels.includes('other') && !otherTrimmed) {
      throw new Error('Please specify the other skill level.')
    }

    const payIds = (input.host_payment_method_ids ?? []).filter((id) =>
      (db.playerPaymentMethods ?? []).some((pm) => pm.id === id && pm.user_id === userId && pm.is_active),
    )
    if (fee > 0 && !input.accepts_cash && payIds.length === 0) {
      throw new Error('Select at least one payment method (Cash or your QR).')
    }

    let hostedVenueId: string | null = null
    let customName: string | null = null
    let customAddress: string | null = null
    let customCity: string | null = null
    let customLat: number | null = null
    let customLng: number | null = null

    if (input.place_mode === 'brinely') {
      if (!input.hosted_venue_id) {
        throw new Error('Pick a Brinely location or choose Other place.')
      }
      const allowed = hostBookableVenuesFor(db, userId, manilaYmd(new Date(startMs)), input.start_at, input.end_at)
      if (!allowed.some((v) => v.venue_id === input.hosted_venue_id)) {
        throw new Error('That Brinely location is not available. Pick another location or choose Other place.')
      }
      hostedVenueId = input.hosted_venue_id
    } else {
      customName = tidyName(input.custom_place_name)
      customAddress = tidyName(input.custom_place_address) || null
      customCity = tidyName(input.custom_place_city) || null
      if (!customName) {
        throw new Error('Enter the place name.')
      }
      const matchedBrinely = findMatchingBrinelyPlaceName(db, customName)
      if (matchedBrinely) {
        throw new Error(
          `That looks like a Brinely location (${matchedBrinely}). Switch to Brinely location so your booking or club approval can be verified.`,
        )
      }
      customLat = typeof input.custom_place_lat === 'number' && Number.isFinite(input.custom_place_lat) ? input.custom_place_lat : null
      customLng = typeof input.custom_place_lng === 'number' && Number.isFinite(input.custom_place_lng) ? input.custom_place_lng : null
    }

    if (input.id) {
      const existing = db.openPlays.find((x) => x.id === input.id)
      if (!existing || existing.host_user_id !== userId) {
        throw new Error('You can only edit your own hosted Open Play sessions.')
      }
      const slotUnchanged = existing.hosted_venue_id === hostedVenueId
        && new Date(existing.start_at).getTime() === startMs
        && new Date(existing.end_at).getTime() === endMs

      if (input.place_mode === 'brinely' && hostedVenueId) {
        const covering = findCoveringConfirmedBooking(db, userId, hostedVenueId, input.start_at, input.end_at)
        if (covering) {
          existing.venue_approval_status = 'approved'
          existing.venue_approved_by_booking_id = covering.id
          existing.venue_approval_reason = null
        } else if (slotUnchanged && existing.venue_approval_status === 'approved' && !existing.venue_approved_by_booking_id) {
          // Preserve existing club admin approval when the venue and time window did not change.
        } else {
          existing.venue_approval_status = 'pending'
          existing.venue_approved_by_booking_id = null
          existing.venue_approval_reason = null
          existing.venue_approval_decided_at = null
          existing.venue_approval_decided_by = null
        }
      } else {
        existing.venue_approval_status = 'not_required'
        existing.venue_approved_by_booking_id = null
        existing.venue_approval_reason = null
        existing.venue_approval_decided_at = null
        existing.venue_approval_decided_by = null
      }

      existing.title = title
      existing.start_at = input.start_at
      existing.end_at = input.end_at
      existing.capacity = capacity
      existing.fee = fee
      existing.platform_fee_php = 0
      existing.total_fee = fee
      existing.accepts_cash = input.accepts_cash
      existing.host_payment_method_ids = payIds
      existing.skill_level = legacySkillLevelFromSelections(levels)
      existing.skill_levels = levels
      existing.skill_level_other = levels.includes('other') ? otherTrimmed : null
      existing.hosted_venue_id = hostedVenueId
      existing.custom_place_name = customName
      existing.custom_place_address = customAddress
      existing.custom_place_city = customCity
      existing.custom_place_lat = customLat
      existing.custom_place_lng = customLng
      existing.notes = input.notes?.trim() || null
      existing.waitlist_offer_minutes = input.waitlist_offer_minutes ?? existing.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES
      existing.signup_deadline = input.signup_deadline ?? null
      existing.is_published = input.is_published ?? true
      save(db)
      return hydrateHostedSession(db, existing, userId)
    }

    if (hostActiveOpenPlayCount(db, userId) >= MAX_ACTIVE_HOSTED_OPEN_PLAYS) {
      throw new Error(`You can have at most ${MAX_ACTIVE_HOSTED_OPEN_PLAYS} open hosted events at a time.`)
    }

    const weeks = Math.max(1, Math.min(26, Math.round(Number(input.repeat_weeks ?? 1))))
    let seriesId: string | null = null
    if (weeks > 1) {
      seriesId = uid('ops')
      db.openPlaySeries ??= []
      db.openPlaySeries.push({
        id: seriesId,
        club_id: null,
        host_user_id: userId,
        title,
        session_count: weeks,
        created_at: todayISO(),
      })
    }

    let first: OpenPlaySession | null = null
    for (let i = 0; i < weeks; i += 1) {
      const offsetMs = i * 7 * 86400000
      const occStart = new Date(startMs + offsetMs).toISOString()
      const occEnd = new Date(endMs + offsetMs).toISOString()
      const covering = hostedVenueId ? findCoveringConfirmedBooking(db, userId, hostedVenueId, occStart, occEnd) : null
      const approvalStatus = hostedVenueId ? (covering ? 'approved' : 'pending') : 'not_required'
      const op: OpenPlaySession = {
        id: uid('op'),
        club_id: null,
        club_slug: null,
        host_user_id: userId,
        is_player_hosted: true,
        series_id: seriesId,
        title,
        court_id: null,
        court_ids: [],
        hosted_venue_id: hostedVenueId,
        venue_approval_status: approvalStatus,
        venue_approved_by_booking_id: covering?.id ?? null,
        venue_approval_reason: null,
        venue_approval_decided_at: null,
        venue_approval_decided_by: null,
        custom_place_name: customName,
        custom_place_address: customAddress,
        custom_place_city: customCity,
        custom_place_lat: customLat,
        custom_place_lng: customLng,
        start_at: occStart,
        end_at: occEnd,
        capacity,
        fee,
        platform_fee_php: 0,
        total_fee: fee,
        accepts_cash: input.accepts_cash,
        host_payment_method_ids: payIds,
        skill_level: legacySkillLevelFromSelections(levels),
        skill_levels: levels,
        skill_level_other: levels.includes('other') ? otherTrimmed : null,
        status: 'open',
        eligibility: 'everyone',
        notes: input.notes?.trim() || null,
        is_published: input.is_published ?? true,
        signup_deadline: input.signup_deadline ? new Date(new Date(input.signup_deadline).getTime() + offsetMs).toISOString() : null,
        waitlist_offer_minutes: input.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES,
        hidden_by_platform: false,
        created_by: userId,
        created_at: todayISO(),
      }
      db.openPlays.push(op)
      if (!first) first = op
    }
    save(db)
    return hydrateHostedSession(db, first!, userId)
  },

  listMyHostedOpenPlays(): OpenPlaySession[] {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) return []
    const cutoff = Date.now() - 24 * 3600000
    return db.openPlays
      .filter((op) => {
        if (!op.host_user_id) return false
        const isMine = op.host_user_id === userId
        const isMgr = (db.openPlayManagers ?? []).some((m) => m.open_play_id === op.id && m.user_id === userId)
        if (!isMine && !isMgr) return false
        return new Date(op.end_at).getTime() >= cutoff || op.status === 'open'
      })
      .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at))
      .map((op) => hydrateHostedSession(db, op, userId))
  },

  playerHostedOpenPlayDetail(openPlayId: string): PublicOpenPlayDetail | null {
    const db = load()
    const viewerId = db.sessionUserId
    const op = db.openPlays.find((x) => x.id === openPlayId && Boolean(x.host_user_id))
    if (!op) return null
    const isSuper = viewerId ? isPlatformSuperadmin(db, viewerId) : false
    const canManage = playerCanManageHosted(db, viewerId, op)
    const isOwner = Boolean(viewerId && op.host_user_id === viewerId)
    const isVenueClubAdmin = Boolean(
      viewerId && op.hosted_venue_id && (() => {
        const v = db.venues.find((x) => x.id === op.hosted_venue_id)
        return v ? clubRoleFor(db, viewerId, v.club_id) === 'admin' : false
      })(),
    )
    if (op.hidden_by_platform && !canManage && !isSuper) return null
    if ((op.is_published ?? true) === false && !canManage && !isSuper) return null
    if (op.hosted_venue_id && (op.venue_approval_status ?? 'approved') !== 'approved' && !canManage && !isSuper && !isVenueClubAdmin) {
      return null
    }

    sweepHostedRegistrations(db, op)
    save(db)

    const session = hydrateHostedSession(db, op, viewerId)
    const venue = op.hosted_venue_id ? db.venues.find((v) => v.id === op.hosted_venue_id) : undefined
    const regs = (db.openPlayRegistrations ?? []).filter((r) => r.open_play_id === op.id)

    const toPublicPlayer = (r: OpenPlayRegistration): PublicOpenPlayRosterPlayer => {
      const profile = r.user_id ? db.profiles.find((p) => p.id === r.user_id) : undefined
      const member = r.member_id ? db.members.find((m) => m.id === r.member_id) : undefined
      const vis = profile?.open_play_roster_visibility ?? 'display_name'
      const fullName = profile?.full_name ?? member?.full_name ?? r.guest_name ?? 'Guest'
      return {
        id: r.id,
        display_name: formatPublicName(fullName, profile?.nickname, vis),
        photo_path: vis === 'hidden' ? null : (profile?.photo_path ?? null),
        photo_url: vis === 'hidden' ? null : (profile?.photo_path ?? null),
        is_anonymous: vis === 'hidden',
        joined_at: r.confirmed_at ?? r.created_at,
      }
    }

    const roster = regs.filter((r) => r.status === 'confirmed').map(toPublicPlayer)
    const waitlist = regs
      .filter((r) => r.status === 'waitlisted')
      .sort((a, b) => (a.waitlist_position ?? 999) - (b.waitlist_position ?? 999))
      .map(toPublicPlayer)

    const myReg = viewerId
      ? regs.find((r) => r.user_id === viewerId && ACTIVE_OP_STATUSES.has(r.status))
        ?? regs.find((r) => r.user_id === viewerId)
        ?? null
      : null

    const paymentMethods: CheckoutPaymentMethod[] = viewerId
      ? (op.host_payment_method_ids ?? [])
          .map((id) => (db.playerPaymentMethods ?? []).find((pm) => pm.id === id && pm.is_active))
          .filter((pm): pm is PlayerPaymentMethod => Boolean(pm))
          .map((pm) => ({
            id: pm.id,
            label: pm.label,
            account_name: pm.account_name,
            account_number: pm.account_number,
            qr_url: pm.qr_url ?? null,
          }))
      : []

    return {
      club: { id: '', slug: '', name: 'Community Open Play', logo_url: null },
      venue: venue
        ? {
            id: venue.id,
            name: venue.name,
            address: venue.address ?? null,
            city: venue.city ?? null,
            latitude: venue.latitude ?? null,
            longitude: venue.longitude ?? null,
          }
        : {
            id: op.id,
            name: op.custom_place_name ?? 'Open floor',
            address: op.custom_place_address ?? null,
            city: op.custom_place_city ?? null,
            latitude: op.custom_place_lat ?? null,
            longitude: op.custom_place_lng ?? null,
          },
      session,
      my_registration: myReg ? { ...myReg } : null,
      payment_methods: paymentMethods,
      roster,
      public_waitlist: waitlist,
      can_manage: canManage,
      is_host_owner: isOwner,
      host_display_name: session.host_display_name ?? null,
      is_player_hosted: true,
      accepts_cash: op.accepts_cash ?? true,
      hidden_by_platform: Boolean(op.hidden_by_platform),
      hidden_reason: op.hidden_reason ?? null,
      registrations: canManage ? session.registrations : undefined,
    }
  },

  joinPlayerHostedOpenPlay(openPlayId: string): { registration: OpenPlayRegistration; detail: PublicOpenPlayDetail } {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in to join this session.')
    if (isPlatformSuperadmin(db, userId)) {
      throw new Error('Platform accounts cannot register for Open Play events.')
    }
    const op = db.openPlays.find((x) => x.id === openPlayId && Boolean(x.host_user_id))
    if (!op || op.hidden_by_platform) throw new Error('Open play session not found.')
    if (op.status !== 'open') throw new Error('This session is no longer open for registration.')
    if (op.hosted_venue_id && op.venue_approval_status === 'pending') {
      throw new Error('This session is waiting for the club to approve the venue before players can join.')
    }
    if (op.hosted_venue_id && op.venue_approval_status === 'declined') {
      throw new Error('This session was declined by the venue and is not open for registration.')
    }

    db.openPlayRegistrations ??= []
    const nowMs = Date.now()
    sweepHostedRegistrations(db, op, nowMs)

    const existing = db.openPlayRegistrations.find(
      (r) => r.open_play_id === op.id && r.user_id === userId && ACTIVE_OP_STATUSES.has(r.status),
    )
    if (existing) {
      save(db)
      return { registration: { ...existing }, detail: this.playerHostedOpenPlayDetail(op.id)! }
    }

    const occupied = db.openPlayRegistrations.filter((r) => r.open_play_id === op.id && isOccupying(r, nowMs)).length
    let status: OpenPlayRegistration['status']
    let holdExpiresAt: string | null = null
    let waitlistPos: number | null = null

    if (occupied >= op.capacity) {
      status = 'waitlisted'
      waitlistPos = db.openPlayRegistrations.filter((r) => r.open_play_id === op.id && r.status === 'waitlisted').length + 1
    } else if (Number(op.fee ?? 0) > 0) {
      status = 'holding'
      holdExpiresAt = new Date(nowMs + EVENT_HOLD_MINUTES * 60000).toISOString()
    } else {
      status = 'confirmed'
    }

    const reg: OpenPlayRegistration = {
      id: uid('opr'),
      club_id: null,
      open_play_id: op.id,
      member_id: null,
      user_id: userId,
      status,
      fee_amount: Math.max(0, Number(op.fee ?? 0)),
      platform_fee_php: 0,
      hold_expires_at: holdExpiresAt,
      waitlist_position: waitlistPos,
      confirmed_at: status === 'confirmed' ? new Date(nowMs).toISOString() : null,
      created_at: new Date(nowMs).toISOString(),
      updated_at: new Date(nowMs).toISOString(),
    }
    db.openPlayRegistrations.push(reg)
    save(db)
    return { registration: { ...reg }, detail: this.playerHostedOpenPlayDetail(op.id)! }
  },

  setPlayerHostedOpenPlayManagerByEmail(
    openPlayId: string,
    email: string,
    canConfirmPayments = false,
  ): OpenPlayManager[] {
    const db = load()
    const actor = db.sessionUserId
    if (!actor) throw new Error('Please sign in.')
    const op = db.openPlays.find((x) => x.id === openPlayId && Boolean(x.host_user_id))
    if (!op) throw new Error('Hosted Open Play session not found.')
    if (actor !== op.host_user_id) {
      throw new Error('Only the event host can add managers.')
    }
    const cleanEmail = email.trim().toLowerCase()
    const target = db.profiles.find((p) => p.email.toLowerCase() === cleanEmail)
    if (!target) throw new Error('No registered Brinely player found with that email.')
    if (target.id === op.host_user_id) throw new Error('You are already the host of this event.')
    if (isPlatformSuperadmin(db, target.id)) {
      throw new Error('Platform accounts cannot be assigned as session managers.')
    }
    db.openPlayManagers ??= []
    const current = db.openPlayManagers.filter((m) => m.open_play_id === op.id)
    const existing = current.find((m) => m.user_id === target.id)
    if (!existing) {
      if (current.length >= 5) throw new Error('A session can have at most 5 session managers.')
      db.openPlayManagers.push({
        club_id: null,
        open_play_id: op.id,
        user_id: target.id,
        full_name: target.full_name,
        nickname: target.nickname ?? null,
        photo_path: target.photo_path ?? null,
        can_confirm_payments: canConfirmPayments,
        created_at: todayISO(),
      })
    } else {
      existing.can_confirm_payments = canConfirmPayments
    }
    save(db)
    return db.openPlayManagers.filter((m) => m.open_play_id === op.id)
  },

  listClubHostedVenueRequests(venueId?: string, clubId?: string): OpenPlaySession[] {
    const db = load()
    const actorId = db.sessionUserId
    if (!actorId) throw new Error('Please sign in first.')
    const targetClubId = clubId || activeClubId(db)
    const isSuper = isPlatformSuperadmin(db, actorId)
    if (!isSuper && clubRoleFor(db, actorId, targetClubId) !== 'admin') {
      throw new Error('Only club admins can review venue requests.')
    }
    const clubVenueIds = new Set(
      db.venues
        .filter((v) => v.club_id === targetClubId && (!venueId || v.id === venueId))
        .map((v) => v.id),
    )
    return db.openPlays
      .filter((op) => {
        if (!op.host_user_id || !op.hosted_venue_id) return false
        if (!clubVenueIds.has(op.hosted_venue_id)) return false
        if (op.status !== 'open' || op.hidden_by_platform) return false
        return op.venue_approval_status === 'pending' || op.venue_approval_status === 'declined'
      })
      .sort((a, b) => {
        const aRank = a.venue_approval_status === 'pending' ? 0 : 1
        const bRank = b.venue_approval_status === 'pending' ? 0 : 1
        if (aRank !== bRank) return aRank - bRank
        return +new Date(a.start_at) - +new Date(b.start_at)
      })
      .map((op) => ({
        ...hydrateHostedSession(db, op, null),
        registrations: undefined,
        can_confirm_payments: false,
      }))
  },

  decideClubHostedVenueRequest(
    openPlayId: string,
    decision: 'approve' | 'decline',
    reason?: string | null,
    applyToSeries = false,
  ): OpenPlaySession {
    const db = load()
    const actorId = db.sessionUserId
    if (!actorId) throw new Error('Please sign in first.')
    const op = db.openPlays.find((x) => x.id === openPlayId && Boolean(x.host_user_id) && Boolean(x.hosted_venue_id))
    if (!op || !op.hosted_venue_id) throw new Error('Venue request not found.')
    const venue = db.venues.find((v) => v.id === op.hosted_venue_id)
    if (!venue) throw new Error('Venue not found.')
    const isSuper = isPlatformSuperadmin(db, actorId)
    if (!isSuper && clubRoleFor(db, actorId, venue.club_id) !== 'admin') {
      throw new Error("Only an admin of this venue's club can decide this request.")
    }

    const nextStatus = decision === 'approve' ? 'approved' : 'declined'
    const cleanReason = decision === 'decline' ? (reason?.trim() || 'Declined by the club') : null
    const nowIso = todayISO()

    const targets = applyToSeries && op.series_id
      ? db.openPlays.filter(
          (x) =>
            x.series_id === op.series_id
            && x.hosted_venue_id === op.hosted_venue_id
            && x.host_user_id === op.host_user_id
            && x.venue_approval_status === 'pending',
        )
      : [op]
    if (!targets.includes(op)) targets.unshift(op)

    for (const target of targets) {
      target.venue_approval_status = nextStatus
      target.venue_approval_reason = cleanReason
      target.venue_approval_decided_at = nowIso
      target.venue_approval_decided_by = actorId
      if (decision === 'decline') target.venue_approved_by_booking_id = null
    }

    audit(
      db,
      actorId,
      decision === 'approve' ? 'open_play.venue_request_approve' : 'open_play.venue_request_decline',
      venue.club_id,
      {
        open_play_id: op.id,
        venue_id: venue.id,
        affected_count: targets.length,
        reason: cleanReason,
      },
    )
    save(db)
    return {
      ...hydrateHostedSession(db, op, null),
      registrations: undefined,
      can_confirm_payments: false,
    }
  },

  platformListPlayerHostedOpenPlays(): OpenPlaySession[] {
    const db = load()
    requirePlatform(db)
    return db.openPlays
      .filter((op) => Boolean(op.host_user_id))
      .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at))
      .map((op) => hydrateHostedSession(db, op, db.sessionUserId))
  },

  platformSetOpenPlayHidden(openPlayId: string, hidden: boolean, reason?: string | null): OpenPlaySession {
    const db = load()
    const actorId = requirePlatform(db)
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found.')
    op.hidden_by_platform = hidden
    op.hidden_reason = hidden ? (reason?.trim() || 'Hidden by Brinely moderation') : null
    op.hidden_at = hidden ? todayISO() : null
    audit(db, actorId, hidden ? 'open_play.platform_hide' : 'open_play.platform_unhide', op.club_id ?? null, {
      open_play_id: op.id,
      reason: op.hidden_reason,
    })
    save(db)
    return hydrateHostedSession(db, op, actorId)
  },
}
