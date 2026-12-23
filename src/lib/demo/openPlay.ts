import type {
  CheckoutPaymentMethod,
  Court,
  OpenPlayAvailableCourt,
  OpenPlayCreateInput,
  OpenPlaySession,
  OpenPlaySignup,
  Venue,
} from '../../types'
import { BOOKING_HOLD_MINUTES, fmtDateTime } from '../../types'
import { normalizeOpenPlayLevels, OPEN_PLAY_PAYMENT_REFERENCE, openPlayCourtIds } from '../openPlay'
import { activeClubId, clubRoleFor } from './access'
import { isSlotFree, retireLapsedHolds, todayISO, uid } from './common'
import type { DemoDB } from './model'
import { load, save } from './persistence'
import { audit, findClub, requirePlatform } from './platform'

function releaseLapsedOpenPlayHolds(db: DemoDB, clubId: string, now = Date.now()) {
  let changed = false
  for (const su of db.openPlaySignups) {
    if (su.club_id !== clubId) continue
    if (su.status !== 'joined') continue
    if (su.payment_status !== 'awaiting_payment' || su.payment_submitted_at) continue
    if (su.hold_expires_at && new Date(su.hold_expires_at).getTime() <= now) {
      su.status = 'cancelled'
      su.hold_expires_at = null
      changed = true
    }
  }
  return changed
}

function isPlatformUser(db: DemoDB): boolean {
  const user = db.profiles.find((u) => u.id === db.sessionUserId)
  return user?.role === 'superadmin'
}

/**
 * Only club admins or the Brinely superadmin can create, publish, delete drafts, cancel, or mark refunds.
 * Club staff and members are explicitly rejected.
 */
function requireManagerActor(db: DemoDB, clubId: string): { actor: 'admin' | 'platform'; actorId: string } {
  if (isPlatformUser(db)) {
    const actorId = requirePlatform(db)
    findClub(db, clubId)
    return { actor: 'platform', actorId }
  }
  if (!db.sessionUserId) {
    return { actor: 'admin', actorId: 'user_admin' }
  }
  const role = clubRoleFor(db, db.sessionUserId, clubId)
  if (role !== 'admin') {
    throw new Error('Only club admins or the Brinely superadmin can manage open play sessions')
  }
  return { actor: 'admin', actorId: db.sessionUserId }
}

/**
 * Staff (for their venue), club admins, or the Brinely superadmin can confirm or reject player payments.
 */
function requirePaymentStaffActor(
  db: DemoDB,
  clubId: string,
  venueId?: string,
): { actor: 'staff' | 'admin' | 'platform'; actorId: string } {
  if (isPlatformUser(db)) {
    const actorId = requirePlatform(db)
    findClub(db, clubId)
    return { actor: 'platform', actorId }
  }
  if (!db.sessionUserId) {
    return { actor: 'admin', actorId: 'user_admin' }
  }
  const role = clubRoleFor(db, db.sessionUserId, clubId)
  if (role === 'admin') return { actor: 'admin', actorId: db.sessionUserId }
  if (role === 'staff') {
    if (
      !venueId
      || db.staffVenueGrants.some(
        (g) => g.club_id === clubId && g.user_id === db.sessionUserId && g.venue_id === venueId && g.is_active,
      )
    ) {
      return { actor: 'staff', actorId: db.sessionUserId }
    }
  }
  throw new Error('Staff or admin access required for this location')
}

function clubPaymentMethodsFor(db: DemoDB, clubId: string): CheckoutPaymentMethod[] {
  return (db.clubPaymentMethods ?? [])
    .filter((m) => m.club_id === clubId)
    .slice()
    .map((m) => ({
      id: m.id,
      label: m.label,
      account_name: m.account_name,
      account_number: m.account_number,
      qr_url: m.qr_url,
    }))
}

function reserveCourtsAtomically(
  db: DemoDB,
  clubId: string,
  venueId: string,
  courtIds: string[],
  startAt: string,
  endAt: string,
  ignoreOpenPlayId?: string,
) {
  if (courtIds.length === 0) {
    throw new Error('Choose at least one court for this session')
  }
  retireLapsedHolds(db)
  releaseLapsedOpenPlayHolds(db, clubId)

  const uniqueIds = [...new Set(courtIds)]
  // Validate every court BEFORE mutating anything (atomic all-or-none)
  for (const cid of uniqueIds) {
    const court = db.courts.find((c) => c.id === cid && c.club_id === clubId)
    if (!court) throw new Error('Court not found in this club')
    if (court.status === 'maintenance') {
      throw new Error(`${court.name} is out of service. Pick another court.`)
    }
    if (court.venue_id && court.venue_id !== venueId) {
      throw new Error(`${court.name} belongs to another location`)
    }
    if (!isSlotFree(db, { courtId: cid, start_at: startAt, end_at: endAt, ignoreOpenPlayId })) {
      throw new Error(`${court.name} is already reserved during that time. Pick another court or time.`)
    }
  }
  return uniqueIds
}

function promoteNextWaitlist(db: DemoDB, op: OpenPlaySession) {
  if (op.status !== 'open' && op.status !== 'full') return
  const wait = db.openPlaySignups
    .filter((x) => x.open_play_id === op.id && x.status === 'waitlist')
    .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))[0]
  if (!wait) return
  wait.status = 'joined'
  if (op.fee > 0) {
    wait.payment_status = 'awaiting_payment'
    wait.hold_expires_at = new Date(Date.now() + BOOKING_HOLD_MINUTES * 60000).toISOString()
  } else {
    wait.payment_status = 'free'
    wait.hold_expires_at = null
  }
  const waitMember = db.members.find((m) => m.id === wait.member_id)
  if (waitMember?.user_id) {
    db.notifications.unshift({
      id: uid('n'),
      club_id: op.club_id,
      venue_id: op.venue_id ?? null,
      user_id: waitMember.user_id,
      title: 'Spot opened in open play',
      body: op.fee > 0
        ? `${op.title} — a spot opened! Complete payment within ${BOOKING_HOLD_MINUTES} minutes to confirm.`
        : `${op.title} — a spot opened and you are in!`,
      read: false,
      created_at: todayISO(),
    })
  }
}

function buildOpenPlayRecord(
  db: DemoDB,
  clubId: string,
  actor: 'admin' | 'platform',
  actorId: string,
  input: OpenPlayCreateInput,
): OpenPlaySession {
  const title = input.title.trim()
  if (!title || title.length > 120) throw new Error('Enter a session title (up to 120 characters)')
  const notes = input.notes?.trim() || null
  if (notes && notes.length > 300) throw new Error('Notes are limited to 300 characters')
  if (!input.start_at || !input.end_at || new Date(input.end_at) <= new Date(input.start_at)) {
    throw new Error('End time must be after start time')
  }
  if (input.capacity < 1 || input.capacity > 64) throw new Error('Capacity must be between 1 and 64')
  if (input.fee < 0 || input.fee > 100000) throw new Error('Fee must be between 0 and 100,000 PHP')

  const { skill_levels, skill_level_other, skill_level } = normalizeOpenPlayLevels(
    input.skill_levels,
    input.skill_level_other,
    input.skill_level,
  )

  const requestedCourtIds = input.court_ids && input.court_ids.length > 0
    ? [...new Set(input.court_ids)]
    : (input.court_id ? [input.court_id] : [])

  const firstCourt = requestedCourtIds[0]
    ? db.courts.find((c) => c.id === requestedCourtIds[0] && c.club_id === clubId)
    : undefined
  if (requestedCourtIds[0] && !firstCourt) throw new Error('Court not found in this club')

  const venueId = input.venue_id ?? firstCourt?.venue_id ?? db.venues.find((v) => v.club_id === clubId && v.is_active)?.id
  if (!venueId) throw new Error('Active location not found in this club')

  for (const cid of requestedCourtIds) {
    const c = db.courts.find((candidate) => candidate.id === cid && candidate.club_id === clubId)
    if (!c) throw new Error('Court not found in this club')
    if (c.venue_id && c.venue_id !== venueId) throw new Error(`${c.name} belongs to another location`)
  }

  const isDraft = Boolean(input.is_draft)
  if (!isDraft && requestedCourtIds.length > 0) {
    reserveCourtsAtomically(db, clubId, venueId, requestedCourtIds, input.start_at, input.end_at)
  }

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
    skill_level,
    skill_levels,
    skill_level_other,
    is_draft: isDraft,
    status: 'open',
    notes,
    cancelled_at: null,
    cancel_reason: null,
    created_by: input.created_by ?? actorId,
    created_at: todayISO(),
  }
  db.openPlays.unshift(op)

  if (actor === 'platform') {
    audit(db, actorId, isDraft ? 'open_play.create_draft' : 'open_play.create', clubId, {
      open_play_id: op.id,
      venue_id: venueId,
      court_ids: requestedCourtIds,
      skill_levels,
      is_draft: isDraft,
      title: op.title,
    })
  }
  save(db)
  return openPlayOperations.hydrateOpenPlay(db, op)
}

export const openPlayOperations = {
  hydrateOpenPlay(db: DemoDB, op: OpenPlaySession): OpenPlaySession {
    const club = db.clubs.find((c) => c.id === op.club_id)
    const venue = db.venues.find((v) => v.id === op.venue_id)
    const courtIds = openPlayCourtIds(op)
    const courts = courtIds
      .map((cid) => db.courts.find((c) => c.id === cid))
      .filter((c): c is Court => Boolean(c))
      .sort((a, b) => a.name.localeCompare(b.name))
    const signups = db.openPlaySignups
      .filter((s) => s.open_play_id === op.id && (s.status !== 'cancelled' || (s.refund_status && s.refund_status !== 'none')))
      .map((s) => ({
        payment_status: 'free' as const,
        refund_status: 'none' as const,
        fee_amount: op.fee,
        ...s,
        member: db.members.find((m) => m.id === s.member_id),
      }))
    const seats = signups.filter((s) => s.status === 'joined').length
    const waitlistCount = signups.filter((s) => s.status === 'waitlist').length
    const pendingPaymentCount = signups.filter((s) => s.status === 'joined' && s.payment_status === 'payment_sent').length
    const manualRefundCount = signups.filter((s) => s.refund_status === 'manual_refund_required').length

    return {
      ...op,
      club_slug: club?.slug,
      club_name: club?.name,
      venue_name: venue?.name,
      court_id: courts[0]?.id ?? op.court_id ?? null,
      court_ids: courts.map((c) => c.id),
      courts,
      court: courts[0],
      skill_levels: op.skill_levels && op.skill_levels.length > 0 ? op.skill_levels : [op.skill_level],
      is_draft: Boolean(op.is_draft),
      signups,
      seats_taken: seats,
      waitlist_count: waitlistCount,
      pending_payment_count: pendingPaymentCount,
      manual_refund_count: manualRefundCount,
      payment_methods: op.club_id ? clubPaymentMethodsFor(db, op.club_id) : [],
      status: op.status === 'open' && !op.is_draft && seats >= op.capacity ? 'full' : op.status,
    }
  },

  listOpenPlays(includePast = false, venueId?: string) {
    const db = load()
    const clubId = activeClubId(db)
    if (releaseLapsedOpenPlayHolds(db, clubId)) save(db)
    const now = Date.now() - 30 * 60000
    const role = db.sessionUserId ? clubRoleFor(db, db.sessionUserId, clubId) : 'admin'
    const canSeeDrafts = includePast && (role === 'admin' || isPlatformUser(db) || !db.sessionUserId)
    return db.openPlays
      .filter((op) =>
        op.club_id === clubId
        && (!venueId || op.venue_id === venueId)
        && (canSeeDrafts || !op.is_draft)
        && (includePast || (op.status !== 'cancelled' && new Date(op.end_at).getTime() >= now)),
      )
      .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at))
      .map((op) => this.hydrateOpenPlay(db, op))
  },

  openPlayAvailableCourts(
    clubId: string,
    venueId: string,
    startAt: string,
    endAt: string,
    excludeOpenPlayId?: string,
  ): OpenPlayAvailableCourt[] {
    const db = load()
    requireManagerActor(db, clubId)
    retireLapsedHolds(db)
    releaseLapsedOpenPlayHolds(db, clubId)
    return db.courts
      .filter((c) => c.club_id === clubId && c.venue_id === venueId)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((court) => ({
        ...court,
        is_available:
          court.status !== 'maintenance'
          && isSlotFree(db, { courtId: court.id, start_at: startAt, end_at: endAt, ignoreOpenPlayId: excludeOpenPlayId }),
      }))
  },

  createOpenPlay(input: OpenPlayCreateInput) {
    const db = load()
    const clubId = activeClubId(db)
    const { actor, actorId } = requireManagerActor(db, clubId)
    return buildOpenPlayRecord(db, clubId, actor, actorId, input)
  },

  publishOpenPlay(clubId: string, openPlayId: string): OpenPlaySession {
    const db = load()
    const { actor, actorId } = requireManagerActor(db, clubId)
    const op = db.openPlays.find((x) => x.id === openPlayId && x.club_id === clubId)
    if (!op) throw new Error('Open play session not found')
    if (!op.is_draft) throw new Error('This session is already published')
    if (op.status !== 'open') throw new Error('Only open drafts can be published')
    const courtIds = openPlayCourtIds(op)
    reserveCourtsAtomically(db, clubId, op.venue_id ?? '', courtIds, op.start_at, op.end_at, op.id)
    op.is_draft = false
    if (actor === 'platform') {
      audit(db, actorId, 'open_play.publish', clubId, {
        open_play_id: op.id,
        venue_id: op.venue_id ?? null,
        court_ids: courtIds,
        title: op.title,
      })
    }
    save(db)
    return this.hydrateOpenPlay(db, op)
  },

  deleteOpenPlayDraft(clubId: string, openPlayId: string): void {
    const db = load()
    const { actor, actorId } = requireManagerActor(db, clubId)
    const idx = db.openPlays.findIndex((x) => x.id === openPlayId && x.club_id === clubId)
    if (idx === -1) throw new Error('Open play session not found')
    const op = db.openPlays[idx]
    if (!op.is_draft) {
      throw new Error('Published sessions cannot be deleted. Cancel the session instead.')
    }
    const hasPaid = db.openPlaySignups.some(
      (s) => s.open_play_id === op.id && (s.payment_status === 'payment_sent' || s.payment_status === 'confirmed'),
    )
    if (hasPaid) {
      throw new Error('A session with sent or confirmed payments cannot be deleted. Cancel it instead.')
    }
    db.openPlays.splice(idx, 1)
    if (actor === 'platform') {
      audit(db, actorId, 'open_play.delete_draft', clubId, {
        open_play_id: op.id,
        title: op.title,
      })
    }
    save(db)
  },

  cancelOpenPlay(clubId: string, openPlayId: string, reason?: string): OpenPlaySession {
    const db = load()
    const { actor, actorId } = requireManagerActor(db, clubId)
    const op = db.openPlays.find((x) => x.id === openPlayId && x.club_id === clubId)
    if (!op) throw new Error('Open play session not found')
    if (op.is_draft) throw new Error('Drafts can be deleted directly instead of cancelled')
    if (op.status === 'cancelled' || op.status === 'completed') {
      throw new Error(`This session is already ${op.status}`)
    }
    const cleanReason = reason?.trim() || null
    op.status = 'cancelled'
    op.cancelled_at = todayISO()
    op.cancel_reason = cleanReason

    let flaggedRefunds = 0
    let notified = 0
    for (const su of db.openPlaySignups) {
      if (su.open_play_id !== op.id || su.status === 'cancelled') continue
      const member = db.members.find((m) => m.id === su.member_id)
      const isPaidOrSent = su.payment_status === 'payment_sent' || su.payment_status === 'confirmed'
      su.status = 'cancelled'
      su.hold_expires_at = null
      if (isPaidOrSent) {
        su.refund_status = 'manual_refund_required'
        su.refund_flagged_at = todayISO()
        flaggedRefunds += 1
        if (member?.user_id) {
          db.notifications.unshift({
            id: uid('n'),
            club_id: clubId,
            venue_id: op.venue_id ?? null,
            user_id: member.user_id,
            title: 'Open play cancelled — refund flagged',
            body: `${op.title} was cancelled${cleanReason ? `: ${cleanReason}` : ''}. Your payment${su.payment_reference ? ` (Ref ${su.payment_reference})` : ''} has been flagged for a manual refund by the club.`,
            read: false,
            created_at: todayISO(),
          })
          notified += 1
        }
      } else if (member?.user_id) {
        db.notifications.unshift({
          id: uid('n'),
          club_id: clubId,
          venue_id: op.venue_id ?? null,
          user_id: member.user_id,
          title: 'Open play cancelled',
          body: `${op.title} was cancelled${cleanReason ? `: ${cleanReason}` : '.'}`,
          read: false,
          created_at: todayISO(),
        })
        notified += 1
      }
    }

    if (actor === 'platform') {
      audit(db, actorId, 'open_play.cancel', clubId, {
        open_play_id: op.id,
        title: op.title,
        reason: cleanReason,
        courts_released: openPlayCourtIds(op).length,
        flagged_refunds: flaggedRefunds,
        players_notified: notified,
      })
    }
    save(db)
    return this.hydrateOpenPlay(db, op)
  },

  markOpenPlayRefunded(clubId: string, signupId: string): OpenPlaySession {
    const db = load()
    const { actor, actorId } = requireManagerActor(db, clubId)
    const su = db.openPlaySignups.find((x) => x.id === signupId && x.club_id === clubId)
    if (!su) throw new Error('Open play signup not found')
    if (su.refund_status !== 'manual_refund_required') {
      throw new Error('This payment is not waiting for a manual refund')
    }
    su.refund_status = 'refunded'
    su.refunded_at = todayISO()
    const op = db.openPlays.find((x) => x.id === su.open_play_id)
    if (!op) throw new Error('Open play session not found')
    const member = db.members.find((m) => m.id === su.member_id)
    if (member?.user_id) {
      db.notifications.unshift({
        id: uid('n'),
        club_id: clubId,
        venue_id: op.venue_id ?? null,
        user_id: member.user_id,
        title: 'Open play refund completed',
        body: `Your manual refund for ${op.title} has been marked completed.`,
        read: false,
        created_at: todayISO(),
      })
    }
    if (actor === 'platform') {
      audit(db, actorId, 'open_play.mark_refunded', clubId, {
        open_play_id: op.id,
        signup_id: su.id,
        member_id: su.member_id,
      })
    }
    save(db)
    return this.hydrateOpenPlay(db, op)
  },

  joinOpenPlay(openPlayId: string, memberId: string, userId: string) {
    const db = load()
    const clubId = activeClubId(db)
    releaseLapsedOpenPlayHolds(db, clubId)
    const op = db.openPlays.find((x) => x.id === openPlayId && x.club_id === clubId)
    if (!op || op.is_draft) throw new Error('Session not found')
    if (op.status === 'cancelled' || op.status === 'completed') throw new Error('Session closed')
    const member = db.members.find((m) => m.id === memberId)
    if (member && member.club_id !== op.club_id) throw new Error('Member belongs to another club')
    if (member?.status === 'suspended') throw new Error('Your account at this club is on hold. Ask the desk.')
    const existing = db.openPlaySignups.find(
      (s) => s.open_play_id === openPlayId && s.member_id === memberId && s.status !== 'cancelled',
    )
    if (existing) throw new Error('Already signed up')
    const joined = db.openPlaySignups.filter((s) => s.open_play_id === openPlayId && s.status === 'joined').length
    const status = joined >= op.capacity ? 'waitlist' : 'joined'
    const isPaidSpot = status === 'joined' && op.fee > 0
    const row: OpenPlaySignup = {
      id: uid('ops'),
      club_id: op.club_id,
      venue_id: op.venue_id,
      open_play_id: openPlayId,
      member_id: memberId,
      status,
      payment_status: isPaidSpot ? 'awaiting_payment' : 'free',
      fee_amount: op.fee,
      hold_expires_at: isPaidSpot ? new Date(Date.now() + BOOKING_HOLD_MINUTES * 60000).toISOString() : null,
      refund_status: 'none',
      created_at: todayISO(),
    }
    db.openPlaySignups.push(row)
    if (status === 'waitlist') {
      db.notifications.unshift({
        id: uid('n'),
        club_id: op.club_id,
        venue_id: op.venue_id ?? null,
        user_id: userId,
        title: 'Waitlisted',
        body: `${op.title} is full — you're on the waitlist.`,
        read: false,
        created_at: todayISO(),
      })
    } else if (!isPaidSpot) {
      db.notifications.unshift({
        id: uid('n'),
        club_id: op.club_id,
        venue_id: op.venue_id ?? null,
        user_id: userId,
        title: 'Open play joined',
        body: `${op.title} · ${fmtDateTime(op.start_at)}. You're in!`,
        read: false,
        created_at: todayISO(),
      })
      const fire = new Date(new Date(op.start_at).getTime() - 60 * 60000)
      db.reminders.push({
        id: uid('rm'),
        club_id: op.club_id,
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
    return { signup: row, session: this.hydrateOpenPlay(db, op) }
  },

  submitOpenPlayPayment(signupId: string, paymentReference: string, paymentMethodId?: string | null) {
    const db = load()
    const su = db.openPlaySignups.find((x) => x.id === signupId)
    if (!su) throw new Error('Open play signup not found')
    const op = db.openPlays.find((x) => x.id === su.open_play_id)
    if (!op || op.status === 'cancelled' || op.status === 'completed') {
      throw new Error('This open play session is closed')
    }
    if (su.status !== 'joined' || su.payment_status !== 'awaiting_payment') {
      if (su.payment_status === 'payment_sent') {
        throw new Error('You already sent this payment. The club is checking it.')
      }
      throw new Error('This spot is not awaiting payment')
    }
    if (su.hold_expires_at && new Date(su.hold_expires_at).getTime() <= Date.now()) {
      su.status = 'cancelled'
      su.hold_expires_at = null
      save(db)
      throw new Error('Your 15 minutes to pay ran out, so your spot was released. Join again to hold a new spot.')
    }
    const cleanRef = paymentReference.replace(/\s+/g, '')
    if (!OPEN_PLAY_PAYMENT_REFERENCE.test(cleanRef)) {
      throw new Error('Enter the 6 to 30 character payment reference number')
    }
    const duplicate = db.openPlaySignups.some(
      (other) =>
        other.id !== su.id
        && other.club_id === su.club_id
        && (other.payment_status === 'payment_sent' || other.payment_status === 'confirmed')
        && other.payment_reference?.toUpperCase() === cleanRef.toUpperCase(),
    )
    if (duplicate) {
      throw new Error('This payment reference was already used for another open play entry')
    }
    su.payment_status = 'payment_sent'
    su.payment_reference = cleanRef
    su.payment_method_id = paymentMethodId ?? null
    su.payment_submitted_at = todayISO()
    su.hold_expires_at = null
    su.confirm_by = new Date(Math.min(Date.now() + 72 * 3600000, new Date(op.start_at).getTime())).toISOString()
    save(db)
    return { signup: { ...su }, session: this.hydrateOpenPlay(db, op) }
  },

  confirmOpenPlayPayment(signupId: string): OpenPlaySession {
    const db = load()
    const su = db.openPlaySignups.find((x) => x.id === signupId)
    if (!su) throw new Error('Open play signup not found')
    const op = db.openPlays.find((x) => x.id === su.open_play_id)
    if (!op) throw new Error('Open play session not found')
    const { actor, actorId } = requirePaymentStaffActor(db, op.club_id!, op.venue_id)
    if (su.status !== 'joined' || su.payment_status !== 'payment_sent') {
      throw new Error('This payment was already checked')
    }
    su.payment_status = 'confirmed'
    su.payment_confirmed_at = todayISO()
    if ((su.fee_amount ?? op.fee) > 0) {
      db.transactions.unshift({
        id: uid('tx'),
        club_id: op.club_id,
        venue_id: op.venue_id ?? null,
        verification_status: 'unverified',
        member_id: su.member_id,
        amount: su.fee_amount ?? op.fee,
        service_fee: 0,
        type: 'other',
        description: `Open play: ${op.title}${su.payment_reference ? ` (Ref ${su.payment_reference})` : ''}`,
        created_at: todayISO(),
        created_by: actorId,
      })
    }
    const member = db.members.find((m) => m.id === su.member_id)
    if (member?.user_id) {
      db.notifications.unshift({
        id: uid('n'),
        club_id: op.club_id,
        venue_id: op.venue_id ?? null,
        user_id: member.user_id,
        title: 'Open play payment confirmed',
        body: `${op.title} · Ref ${su.payment_reference ?? 'verified'}. Your spot is confirmed!`,
        read: false,
        created_at: todayISO(),
      })
      const fire = new Date(new Date(op.start_at).getTime() - 60 * 60000)
      db.reminders.push({
        id: uid('rm'),
        club_id: op.club_id,
        venue_id: op.venue_id ?? null,
        user_id: member.user_id,
        kind: 'open_play_reminder',
        title: 'Open play in 1 hour',
        body: op.title,
        fire_at: fire.toISOString(),
        sent_at: null,
        open_play_id: op.id,
      })
    }
    if (actor === 'platform') {
      audit(db, actorId, 'open_play.confirm_payment', op.club_id!, {
        open_play_id: op.id,
        signup_id: su.id,
        member_id: su.member_id,
      })
    }
    save(db)
    return this.hydrateOpenPlay(db, op)
  },

  rejectOpenPlayPayment(signupId: string, reason: string): OpenPlaySession {
    const db = load()
    const cleanReason = reason.trim()
    if (!cleanReason || cleanReason.length > 200) {
      throw new Error('Enter a short reason (1 to 200 characters)')
    }
    const su = db.openPlaySignups.find((x) => x.id === signupId)
    if (!su) throw new Error('Open play signup not found')
    const op = db.openPlays.find((x) => x.id === su.open_play_id)
    if (!op) throw new Error('Open play session not found')
    const { actor, actorId } = requirePaymentStaffActor(db, op.club_id!, op.venue_id)
    if (su.status !== 'joined' || su.payment_status !== 'payment_sent') {
      throw new Error('This payment was already checked')
    }
    su.payment_status = 'rejected'
    su.payment_rejected_reason = cleanReason
    su.status = 'cancelled'
    su.hold_expires_at = null
    const member = db.members.find((m) => m.id === su.member_id)
    if (member?.user_id) {
      db.notifications.unshift({
        id: uid('n'),
        club_id: op.club_id,
        venue_id: op.venue_id ?? null,
        user_id: member.user_id,
        title: 'Open play payment not confirmed',
        body: `${op.title}: ${cleanReason}`,
        read: false,
        created_at: todayISO(),
      })
    }
    promoteNextWaitlist(db, op)
    if (actor === 'platform') {
      audit(db, actorId, 'open_play.reject_payment', op.club_id!, {
        open_play_id: op.id,
        signup_id: su.id,
        reason: cleanReason,
      })
    }
    save(db)
    return this.hydrateOpenPlay(db, op)
  },

  leaveOpenPlay(openPlayId: string, memberId: string) {
    const db = load()
    const s = db.openPlaySignups.find(
      (x) => x.open_play_id === openPlayId && x.member_id === memberId && x.status !== 'cancelled',
    )
    if (!s) return
    const wasJoined = s.status === 'joined'
    s.status = 'cancelled'
    s.hold_expires_at = null
    if (s.payment_status === 'payment_sent' || s.payment_status === 'confirmed') {
      s.refund_status = 'manual_refund_required'
      s.refund_flagged_at = todayISO()
    }
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (wasJoined && op) promoteNextWaitlist(db, op)
    save(db)
  },

  publicClubOpenPlays(clubSlug: string): OpenPlaySession[] {
    const db = load()
    const club = db.clubs.find((c) => c.slug.toLowerCase() === clubSlug.trim().toLowerCase() && c.is_active)
    if (!club) return []
    const now = Date.now() - 30 * 60000
    return db.openPlays
      .filter((op) => op.club_id === club.id && !op.is_draft && op.status !== 'cancelled' && new Date(op.end_at).getTime() >= now)
      .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at))
      .map((op) => {
        const hydrated = this.hydrateOpenPlay(db, op)
        return { ...hydrated, signups: [] }
      })
  },

  publicOpenPlayDetail(clubSlug: string, openPlayId: string): OpenPlaySession | null {
    const db = load()
    const club = db.clubs.find((c) => c.slug.toLowerCase() === clubSlug.trim().toLowerCase() && c.is_active)
    if (!club) return null
    const op = db.openPlays.find((x) => x.id === openPlayId && x.club_id === club.id && !x.is_draft)
    if (!op) return null
    const hydrated = this.hydrateOpenPlay(db, op)
    const ownMember = db.sessionUserId
      ? db.members.find((m) => m.club_id === club.id && m.user_id === db.sessionUserId)
      : undefined
    return {
      ...hydrated,
      signups: ownMember ? (hydrated.signups ?? []).filter((s) => s.member_id === ownMember.id) : [],
    }
  },

  openPlayDetail(openPlayId: string): OpenPlaySession | null {
    const db = load()
    const clubId = activeClubId(db)
    if (releaseLapsedOpenPlayHolds(db, clubId)) save(db)
    const op = db.openPlays.find((x) => x.id === openPlayId && x.club_id === clubId && !x.is_draft)
    if (!op) return null
    return this.hydrateOpenPlay(db, op)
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
    if (releaseLapsedOpenPlayHolds(db, clubId)) save(db)
    const now = Date.now() - 30 * 60000
    return db.openPlays
      .filter((op) => op.club_id === clubId && (!venueId || op.venue_id === venueId) && (includePast || (op.status !== 'cancelled' && new Date(op.end_at).getTime() >= now)))
      .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at))
      .map((op) => this.hydrateOpenPlay(db, op))
  },

  platformCreateOpenPlay(clubId: string, input: OpenPlayCreateInput): OpenPlaySession {
    const db = load()
    const actorId = requirePlatform(db)
    findClub(db, clubId)
    return buildOpenPlayRecord(db, clubId, 'platform', actorId, input)
  },
}
