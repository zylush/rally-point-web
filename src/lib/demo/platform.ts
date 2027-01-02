import type { ClosedClub, ClubVisibility, ClubVisibilityAction, ClubVisibilityResult, PublicClubState, PublicClubVisibility, ClubAccount, ClubStatus, PlatformAction, PlatformClub, PlatformClubAdmin, PlatformCommission, ProvisionClubInput, SupportSession, SupportSnapshot } from '../../types'
import { isPlatformSuperadmin, normalizeSlug } from './access'
import { todayISO, uid } from './common'
import { defaultClubAccount, round2 } from './commissions'
import { normalizeDemoEmail } from './credentials'
import type { DemoDB } from './model'
import { load, save } from './persistence'
import { demoHistory } from './history'

const CLUB_STATUSES: ClubStatus[] = ['provisioning', 'active', 'suspended']

function account0(db: DemoDB, clubId: string): ClubStatus | undefined {
  return db.clubAccounts.find((row) => row.club_id === clubId)?.status
}

function upcomingBookings(db: DemoDB, clubId: string): number {
  const now = Date.now()
  return db.bookings.filter((b) => b.club_id === clubId && new Date(b.start_at).getTime() > now
    && (b.status === 'pending_payment' || b.status === 'confirmed')).length
}

function unpaidFeeBills(db: DemoDB, clubId: string): number {
  return (db.feeBills ?? []).filter((b) => b.club_id === clubId && (b.status === 'unpaid' || b.status === 'payment_sent')).length
}

/** Hidden clubs stay open for members and links but leave the public lists. */
export function isClubHidden(db: DemoDB, clubId: string): boolean {
  return Boolean(db.clubAccounts.find((row) => row.club_id === clubId)?.is_hidden)
}
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/

/** Mirrors private.require_platform_superadmin: only a trusted platform role may act. */
export function requirePlatform(db: DemoDB): string {
  const actor = db.sessionUserId
  if (!actor || !db.platformRoles.some((row) => row.user_id === actor && row.role === 'superadmin')) {
    throw new Error('Platform access required')
  }
  return actor
}

export function audit(db: DemoDB, actorId: string | null, action: string, clubId: string | null, details: Record<string, unknown>) {
  db.auditLog.unshift({ id: uid('audit'), actor_id: actorId, action, club_id: clubId, details, created_at: todayISO() })
}

export function findClub(db: DemoDB, clubId: string) {
  const club = db.clubs.find((row) => row.id === clubId)
  if (!club) throw new Error('Club not found')
  return club
}

/**
 * Mirrors 20261128100200_admin_assign_confirmed_email.sql: a platform account never becomes a
 * club admin (superadmins see a club only through the read-only support view), so its email is
 * refused before anything is recorded. `email` is already normalized.
 */
export function refusePlatformAccountEmail(db: DemoDB, email: string) {
  if (email && db.profiles.some((row) => row.email.toLowerCase() === email && isPlatformSuperadmin(db, row.id))) {
    throw new Error('A platform account cannot be a club admin. Use a different email for the club.')
  }
}

/** The club's account, created on the fly for clubs saved without one. */
function accountFor(db: DemoDB, clubId: string): ClubAccount {
  let account = db.clubAccounts.find((row) => row.club_id === clubId)
  if (!account) {
    account = defaultClubAccount(clubId, db.clubs.find((club) => club.id === clubId)?.is_active ?? false)
    db.clubAccounts.push(account)
  }
  return account
}

function hasActiveAdmin(db: DemoDB, clubId: string) {
  return db.clubRoles.some((row) => row.club_id === clubId && row.role === 'admin' && row.is_active)
}

/** Mirrors platform_set_booking_fee's checks: whole centavos from 0 to 10,000 pesos. */
function checkBookingFee(fee: number) {
  if (!Number.isFinite(fee) || fee < 0 || fee > 10000) throw new Error('The booking fee must be between 0 and 10,000 pesos')
  if (Math.abs(fee * 100 - Math.round(fee * 100)) > 1e-6) throw new Error('Enter the booking fee in pesos and centavos')
  return round2(fee)
}

function sumOf(values: number[]) {
  return round2(values.reduce((total, value) => total + value, 0))
}

function newestFirst<T extends { created_at: string }>(rows: T[]) {
  // Stored newest first; a stable sort keeps that order for rows made in the same instant.
  return rows.slice().sort((a, b) => b.created_at.localeCompare(a.created_at))
}

export const platformOperations = {
  /** Every club with its terms and totals. No member details leave this view. */
  platformClubs(): PlatformClub[] {
    const db = load()
    requirePlatform(db)
    // The demo's generated past (history.ts) counts as recorded charges, so all-time totals
    // always cover the period figures on the analytics screens.
    const allLines = [...db.commissions, ...demoHistory(db).commissions]
    return db.clubs
      .map((club) => {
        const account = db.clubAccounts.find((row) => row.club_id === club.id) ?? defaultClubAccount(club.id, club.is_active)
        const lines = allLines.filter((line) => line.club_id === club.id)
        return {
          club_id: club.id,
          slug: club.slug,
          name: club.name,
          status: account.status,
          commission_rate: account.commission_rate,
          booking_fee: account.booking_fee ?? 0,
          city: account.city,
          address: account.address,
          contact_email: account.contact_email,
          contact_phone: account.contact_phone,
          venue_count: db.venues.filter((venue) => venue.club_id === club.id).length,
          court_count: db.courts.filter((court) => court.club_id === club.id).length,
          member_count: db.members.filter((member) => member.club_id === club.id).length,
          admin_count: db.clubRoles.filter((row) => row.club_id === club.id && row.role === 'admin' && row.is_active).length,
          gross_amount: sumOf(lines.map((line) => line.gross_amount)),
          commission_amount: sumOf(lines.map((line) => line.commission_amount)),
          club_net_amount: sumOf(lines.map((line) => line.club_net_amount)),
          entry_count: lines.length,
          created_at: account.created_at,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.club_id.localeCompare(b.club_id))
  },
  /** Commission lines, newest first, optionally for one club. Amounts are recorded, not collected. */
  platformLedger(clubId?: string | null, limit = 200): PlatformCommission[] {
    const db = load()
    requirePlatform(db)
    const cap = Math.min(Math.max(Math.trunc(limit) || 200, 1), 1000)
    const history = demoHistory(db)
    const descriptions = new Map([...db.transactions, ...history.transactions].map((tx) => [tx.id, tx.description]))
    return newestFirst([...db.commissions, ...history.commissions].filter((line) => !clubId || line.club_id === clubId))
      .slice(0, cap)
      .map((line) => ({
        ...line,
        club_name: db.clubs.find((club) => club.id === line.club_id)?.name ?? 'Unknown club',
        description: descriptions.get(line.transaction_id) ?? 'Court charge',
      }))
  },
  /** Sets up a club in provisioning (hidden from players) with one main venue and its courts. */
  provisionClub(input: ProvisionClubInput): string {
    const db = load()
    const actor = requirePlatform(db)
    const name = input.name.trim()
    const slug = normalizeSlug(input.slug)
    const courtCount = input.court_count ?? 2
    if (!name) throw new Error('Enter the club name')
    if (!SLUG_PATTERN.test(slug)) throw new Error('Use 3 to 50 lowercase letters, numbers or dashes for the link name')
    if (db.clubs.some((club) => club.slug.toLowerCase() === slug)) throw new Error('That link name is already used by another club')
    const fee = checkBookingFee(input.booking_fee)
    if (!Number.isInteger(courtCount) || courtCount < 1 || courtCount > 12) throw new Error('Choose between 1 and 12 courts')

    const now = todayISO()
    const clubId = uid('club')
    const venueId = uid('venue')
    db.clubs.push({ id: clubId, slug, name, default_timezone: 'Asia/Manila', is_active: false })
    db.clubAccounts.push({
      ...defaultClubAccount(clubId, false, now),
      status: 'provisioning',
      booking_fee: fee,
      city: input.city.trim() || null,
      address: input.address.trim() || null,
      contact_email: normalizeDemoEmail(input.contact_email) || null,
      contact_phone: input.contact_phone.trim() || null,
    })
    db.venues.push({ id: venueId, club_id: clubId, slug: 'main', name, timezone: 'Asia/Manila', open_hour: 0, close_hour: 24, is_active: true })
    for (let n = 1; n <= courtCount; n++) {
      db.courts.push({ id: uid('court'), club_id: clubId, venue_id: venueId, name: `Court ${n}`, status: 'available', hourly_rate: 500 })
    }
    audit(db, actor, 'club.provision', clubId, { slug, name, booking_fee: fee, court_count: courtCount })
    save(db)
    return clubId
  },
  /** Keeps the club's open/closed state in step with its account status. */
  setClubStatus(clubId: string, status: ClubStatus) {
    const db = load()
    const actor = requirePlatform(db)
    if (!CLUB_STATUSES.includes(status)) throw new Error('Unknown club status')
    const club = findClub(db, clubId)
    // Sign-ups without a club link join the default club, so it must stay open.
    if (status === 'suspended') throw new Error('Close this club with a reason')
    if (account0(db, clubId) === 'suspended') throw new Error('Reopen this club with a reason')
    if (status === 'active' && !hasActiveAdmin(db, clubId)) throw new Error('Assign a club admin before activating this club')
    const account = accountFor(db, clubId)
    const from = account.status
    account.status = status
    account.updated_at = todayISO()
    club.is_active = status === 'active'
    audit(db, actor, 'club.status', clubId, { from, to: status })
    save(db)
  },
  /** The club's flat platform fee in pesos per court booking. */
  /** Mirrors platform_club_visibility. */
  platformClubVisibility(): ClubVisibility[] {
    const db = load()
    requirePlatform(db)
    return db.clubAccounts.map((account) => ({
      club_id: account.club_id,
      is_hidden: Boolean(account.is_hidden),
      hidden_reason: account.hidden_reason ?? null,
      hidden_at: account.hidden_at ?? null,
      closed_reason: account.status === 'suspended' ? account.closed_reason ?? null : null,
      closed_at: account.status === 'suspended' ? account.closed_at ?? null : null,
      upcoming_bookings: upcomingBookings(db, account.club_id),
      unpaid_fee_bills: unpaidFeeBills(db, account.club_id),
    }))
  },
  /** Mirrors platform_set_club_visibility: superadmin only, reason required, audited, reversible. */
  setClubVisibility(clubId: string, action: ClubVisibilityAction, reason: string): ClubVisibilityResult {
    const db = load()
    const actor = requirePlatform(db)
    if (!['hide', 'unhide', 'close', 'reopen'].includes(action)) throw new Error('Unknown action')
    const clean = (reason ?? '').trim()
    if (clean.length < 3) throw new Error('Enter a reason of at least 3 characters')
    if (clean.length > 300) throw new Error('Keep the reason to 300 characters')
    const club = findClub(db, clubId)
    const account = accountFor(db, clubId)
    const hidden = Boolean(account.is_hidden)
    const from = account.status
    if (action === 'hide') {
      if (hidden) throw new Error('This club is already hidden')
      account.is_hidden = true
      account.hidden_reason = clean
      account.hidden_at = todayISO()
    } else if (action === 'unhide') {
      if (!hidden) throw new Error('This club is not hidden')
      account.is_hidden = false
      account.hidden_reason = null
      account.hidden_at = null
    } else if (action === 'close') {
      if (account.status === 'suspended') throw new Error('This club is already closed')
      account.status = 'suspended'
      account.closed_reason = clean
      account.closed_at = todayISO()
      club.is_active = false
    } else {
      if (account.status !== 'suspended') throw new Error('This club is not closed')
      if (!hasActiveAdmin(db, clubId)) throw new Error('Assign a club admin before reopening this club')
      account.status = 'active'
      account.closed_reason = null
      account.closed_at = null
      club.is_active = true
    }
    account.updated_at = todayISO()
    const upcoming = upcomingBookings(db, clubId)
    const unpaid = unpaidFeeBills(db, clubId)
    audit(db, actor, `club.${action}`, clubId, {
      reason: clean, from_status: from, was_hidden: hidden, upcoming_bookings: upcoming, unpaid_fee_bills: unpaid,
    })
    save(db)
    return { club_id: clubId, action, upcoming_bookings: upcoming, unpaid_fee_bills: unpaid }
  },
  /** Mirrors get_public_club_visibility. */
  publicClubVisibility(slug: string): PublicClubVisibility | null {
    const db = load()
    const wanted = (slug ?? '').trim().toLowerCase()
    const club = db.clubs.find((c) => c.slug.toLowerCase() === wanted)
    if (!club) return null
    const account = db.clubAccounts.find((a) => a.club_id === club.id)
    const status = account?.status ?? (club.is_active ? 'active' : 'provisioning')
    const state: PublicClubState =
      status === 'suspended' ? 'closed'
        : !club.is_active || status !== 'active' ? 'unavailable'
          : account?.is_hidden ? 'hidden' : 'open'
    return { slug: club.slug, name: club.name, state }
  },
  /** Mirrors list_my_closed_clubs for the signed-in demo user. */
  myClosedClubs(): ClosedClub[] {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) return []
    return db.clubs
      .filter((club) => {
        const status = db.clubAccounts.find((a) => a.club_id === club.id)?.status
        if (status === 'provisioning') return false
        if (status !== 'suspended' && club.is_active) return false
        return db.members.some((m) => m.club_id === club.id && m.user_id === userId)
          || db.clubRoles.some((r) => r.club_id === club.id && r.user_id === userId && r.is_active)
      })
      .map((club) => ({ club_id: club.id, slug: club.slug, name: club.name }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.club_id.localeCompare(b.club_id))
  },
  setBookingFee(clubId: string, fee: number) {
    const db = load()
    const actor = requirePlatform(db)
    const next = checkBookingFee(fee)
    findClub(db, clubId)
    const account = accountFor(db, clubId)
    const from = account.booking_fee ?? 0
    account.booking_fee = next
    account.updated_at = todayISO()
    audit(db, actor, 'club.booking_fee', clubId, { from, to: next })
    save(db)
  },
  /**
   * The person must already have an account (they sign up through the club link), and it may not
   * be a platform account. The live function also needs a confirmed email; demo accounts have no
   * confirmation step, so every demo account counts as confirmed.
   */
  assignClubAdmin(clubId: string, email: string): string {
    const db = load()
    const actor = requirePlatform(db)
    findClub(db, clubId)
    const wanted = normalizeDemoEmail(email)
    refusePlatformAccountEmail(db, wanted)
    const profile = db.profiles.find((row) => row.email.toLowerCase() === wanted)
    if (!wanted || !profile) throw new Error('No account uses that email yet. Ask them to sign up first.')
    const existing = db.clubRoles.find((row) => row.club_id === clubId && row.user_id === profile.id)
    if (existing) {
      existing.role = 'admin'
      existing.is_active = true
    } else {
      db.clubRoles.push({ club_id: clubId, user_id: profile.id, role: 'admin', is_active: true })
    }
    audit(db, actor, 'club.admin_assign', clubId, { user_id: profile.id, email: wanted })
    save(db)
    return profile.id
  },
  revokeClubAdmin(clubId: string, userId: string) {
    const db = load()
    const actor = requirePlatform(db)
    const role = db.clubRoles.find((row) => row.club_id === clubId && row.user_id === userId && row.role === 'admin' && row.is_active)
    if (!role) throw new Error('That person is not an active admin of this club')
    role.is_active = false
    audit(db, actor, 'club.admin_revoke', clubId, { user_id: userId })
    save(db)
  },
  /** Active admins of one club, by name. */
  platformClubAdmins(clubId: string): PlatformClubAdmin[] {
    const db = load()
    requirePlatform(db)
    return db.clubRoles
      .filter((row) => row.club_id === clubId && row.role === 'admin' && row.is_active)
      .map((row) => db.profiles.find((profile) => profile.id === row.user_id))
      .filter((profile): profile is NonNullable<typeof profile> => !!profile)
      .map((profile) => ({ user_id: profile.id, email: profile.email, full_name: profile.full_name }))
      .sort((a, b) => a.full_name.localeCompare(b.full_name) || a.user_id.localeCompare(b.user_id))
  },
  /** The platform audit trail, newest first. */
  platformRecentActions(limit = 50): PlatformAction[] {
    const db = load()
    requirePlatform(db)
    const cap = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200)
    return newestFirst(db.auditLog)
      .slice(0, cap)
      .map((entry) => ({
        id: entry.id,
        actor_email: db.profiles.find((profile) => profile.id === entry.actor_id)?.email ?? null,
        action: entry.action,
        club_id: entry.club_id,
        club_name: entry.club_id ? db.clubs.find((club) => club.id === entry.club_id)?.name ?? null : null,
        details: entry.details,
        created_at: entry.created_at,
      }))
  },
  /** Mirrors platform_start_support_session: one club, a reason, at most two hours. */
  startSupportSession(clubId: string, reason: string, minutes = 60): string {
    const db = load()
    const actor = requirePlatform(db)
    findClub(db, clubId)
    const text = reason.trim()
    if (text.length < 10) throw new Error('Give a reason of at least 10 characters')
    if (text.length > 500) throw new Error('Keep the reason under 500 characters')
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 120) throw new Error('Choose between 5 and 120 minutes')
    const now = Date.now()
    const sessions = db.supportSessions ?? (db.supportSessions = [])
    // One open session at a time: close any others and log that they were replaced.
    for (const open of sessions) {
      if (open.actor_id === actor && !open.ended_at && Date.parse(open.expires_at) > now) {
        open.ended_at = new Date(now).toISOString()
        audit(db, actor, 'support.end', open.club_id, { session_id: open.id, ended_by: 'new session' })
      }
    }
    const session = {
      id: uid('support'),
      club_id: clubId,
      actor_id: actor,
      reason: text,
      started_at: new Date(now).toISOString(),
      expires_at: new Date(now + minutes * 60000).toISOString(),
      ended_at: null,
    }
    sessions.unshift(session)
    audit(db, actor, 'support.start', clubId, { session_id: session.id, reason: text, minutes })
    save(db)
    return session.id
  },
  endSupportSession(sessionId: string) {
    const db = load()
    const actor = requirePlatform(db)
    const session = (db.supportSessions ?? []).find((row) => row.id === sessionId && row.actor_id === actor && !row.ended_at)
    if (!session) throw new Error('Support session not found or already ended')
    session.ended_at = todayISO()
    audit(db, actor, 'support.end', session.club_id, { session_id: session.id })
    save(db)
  },
  /** The signed-in superadmin's own sessions, newest first. */
  mySupportSessions(): SupportSession[] {
    const db = load()
    const actor = requirePlatform(db)
    const now = Date.now()
    return (db.supportSessions ?? [])
      .filter((row) => row.actor_id === actor)
      .sort((a, b) => b.started_at.localeCompare(a.started_at))
      .slice(0, 20)
      .map((row) => ({
        ...row,
        club_name: db.clubs.find((club) => club.id === row.club_id)?.name ?? 'Unknown club',
        is_open: !row.ended_at && Date.parse(row.expires_at) > now,
      }))
  },
  /** Mirrors platform_support_snapshot: settings, counts and today's activity, never member details. */
  supportSnapshot(sessionId: string): SupportSnapshot {
    const db = load()
    const actor = requirePlatform(db)
    const session = (db.supportSessions ?? []).find((row) => row.id === sessionId && row.actor_id === actor)
    if (!session) throw new Error('Support session not found')
    if (session.ended_at || Date.parse(session.expires_at) <= Date.now()) throw new Error('This support session has ended')
    const club = findClub(db, session.club_id)
    const dayStart = new Date()
    dayStart.setHours(0, 0, 0, 0)
    const dayEnd = new Date(dayStart.getTime() + 86400000)
    const isToday = (start: string, end: string) => new Date(start) < dayEnd && new Date(end) > dayStart
    const courtName = (courtId?: string | null) => db.courts.find((court) => court.id === courtId)?.name ?? 'Open floor'
    const venueName = (venueId?: string | null) => db.venues.find((venue) => venue.id === venueId)?.name ?? ''
    const members = db.members.filter((member) => member.club_id === club.id)
    const today: SupportSnapshot['today'] = [
      ...db.sessions
        .filter((row) => row.club_id === club.id && ['scheduled', 'playing', 'pending_payment'].includes(row.status) && isToday(row.start_at, row.end_at))
        .map((row) => ({ kind: 'session' as const, court_name: courtName(row.court_id), venue_name: venueName(row.venue_id), start_at: row.start_at, end_at: row.end_at, status: row.status })),
      ...db.bookings
        .filter((row) => row.club_id === club.id && !row.session_id && ['pending_payment', 'confirmed'].includes(row.status) && isToday(row.start_at, row.end_at))
        .map((row) => ({ kind: 'booking' as const, court_name: courtName(row.court_id), venue_name: venueName(row.venue_id), start_at: row.start_at, end_at: row.end_at, status: row.status })),
      ...db.openPlays
        .filter((row) => row.club_id === club.id && ['open', 'full'].includes(row.status) && isToday(row.start_at, row.end_at))
        .map((row) => ({ kind: 'open_play' as const, court_name: courtName(row.court_id), venue_name: venueName(row.venue_id), start_at: row.start_at, end_at: row.end_at, status: row.status })),
    ].sort((a, b) => a.start_at.localeCompare(b.start_at) || a.court_name.localeCompare(b.court_name))
    const snapshot: SupportSnapshot = {
      session: { id: session.id, club_id: session.club_id, reason: session.reason, started_at: session.started_at, expires_at: session.expires_at },
      club: { id: club.id, name: club.name, slug: club.slug, is_active: club.is_active, status: accountFor(db, club.id).status },
      venues: db.venues
        .filter((venue) => venue.club_id === club.id)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((venue) => ({ id: venue.id, name: venue.name, is_active: venue.is_active, courts: db.courts.filter((court) => court.venue_id === venue.id).length })),
      members: {
        total: members.length,
        active: members.filter((member) => member.status === 'active').length,
        expired: members.filter((member) => member.status === 'expired').length,
      },
      staff_count: db.clubRoles.filter((row) => row.club_id === club.id && row.is_active).length,
      today,
      open_inquiries: db.inquiries
        .filter((inquiry) => inquiry.club_id === club.id && inquiry.status !== 'resolved')
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 20)
        .map((inquiry) => ({ category: inquiry.category, subject: inquiry.subject, status: inquiry.status, created_at: inquiry.created_at })),
    }
    audit(db, actor, 'support.read', club.id, { session_id: session.id })
    save(db)
    return snapshot
  },
}
