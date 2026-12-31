import type {
  OpenPlayChatSnapshot,
  OpenPlayManager,
  OpenPlayMessage,
  OpenPlaySession,
} from '../../types'
import { resolveOpenPlaySkillLevels } from '../../types'
import { activeClubId, clubRoleFor, isPlatformSuperadmin } from './access'
import { tidyName } from './account'
import { todayISO, uid } from './common'
import type { DemoDB } from './model'
import { load, save } from './persistence'

function formatPublicName(fullName?: string | null, nickname?: string | null, visibility?: string | null): string {
  if ((visibility ?? 'display_name') === 'hidden') return 'Anonymous player'
  const nick = tidyName(nickname)
  if (nick) return nick
  const full = tidyName(fullName)
  if (!full) return 'Player'
  const parts = full.split(' ')
  return parts.length <= 1 ? full : `${parts[0]} ${parts[parts.length - 1][0]}.`
}

function isActiveClubParticipant(db: DemoDB, userId: string, clubId: string): boolean {
  return db.clubRoles.some((r) => r.club_id === clubId && r.user_id === userId && r.is_active)
    || db.members.some((m) => m.club_id === clubId && m.user_id === userId && m.status !== 'suspended')
}

export function canManageOpenPlayInDemo(
  db: DemoDB,
  userId: string | null,
  clubId: string | null | undefined,
  openPlayId: string,
  venueId?: string | null,
): boolean {
  if (!userId) return false
  const op = db.openPlays.find((x) => x.id === openPlayId)
  if (op?.host_user_id) {
    // Strict isolation: player-hosted events are managed ONLY by host or assigned co-host managers.
    if (op.host_user_id === userId) return true
    return (db.openPlayManagers ?? []).some((m) => m.open_play_id === openPlayId && m.user_id === userId)
  }
  if (!clubId) return false
  if (isPlatformSuperadmin(db, userId)) return true
  if (
    isActiveClubParticipant(db, userId, clubId)
    && (db.openPlayManagers ?? []).some((m) => m.club_id === clubId && m.open_play_id === openPlayId && m.user_id === userId)
  ) {
    return true
  }
  const role = clubRoleFor(db, userId, clubId)
  if (role === 'admin') return true
  if (role === 'staff') {
    if (!venueId) return true
    return db.staffVenueGrants.some((g) => g.club_id === clubId && g.user_id === userId && g.venue_id === venueId && g.is_active)
  }
  return false
}

function canChatInDemo(
  db: DemoDB,
  userId: string | null,
  clubId: string | null | undefined,
  openPlayId: string,
  venueId?: string | null,
): boolean {
  if (!userId) return false
  if (canManageOpenPlayInDemo(db, userId, clubId, openPlayId, venueId)) return true
  if (
    (db.openPlayRegistrations ?? []).some(
      (r) => r.open_play_id === openPlayId && r.user_id === userId && r.status === 'confirmed',
    )
  ) {
    return true
  }
  if (!clubId) return false
  const memberIds = new Set(db.members.filter((m) => m.club_id === clubId && m.user_id === userId).map((m) => m.id))
  if ((db.openPlayRegistrations ?? []).some((r) => r.club_id === clubId && r.open_play_id === openPlayId && r.member_id && memberIds.has(r.member_id) && r.status === 'confirmed')) {
    return true
  }
  return db.openPlaySignups.some((s) => s.club_id === clubId && s.open_play_id === openPlayId && memberIds.has(s.member_id) && s.status === 'joined')
}

export const openPlayExtrasOperations = {
  listOpenPlayManagers(openPlayId: string): OpenPlayManager[] {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found')
    if (!canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('You do not have permission to view managers for this session')
    }
    return (db.openPlayManagers ?? [])
      .filter((m) => m.open_play_id === op.id)
      .map((m) => {
        const p = db.profiles.find((x) => x.id === m.user_id)
        return {
          ...m,
          full_name: p?.full_name ?? m.full_name ?? 'Host',
          nickname: p?.nickname ?? null,
          photo_path: p?.photo_path ?? null,
          photo_url: p?.photo_path ?? null,
        }
      })
  },

  setOpenPlayManager(
    openPlayId: string,
    userId: string,
    enabled: boolean,
    canConfirmPayments = false,
  ): OpenPlayManager[] {
    const db = load()
    const actor = db.sessionUserId
    if (!actor) throw new Error('Please sign in')
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found')
    db.openPlayManagers ??= []

    if (op.host_user_id) {
      if (actor !== op.host_user_id) {
        throw new Error('Only the event host can manage co-hosts')
      }
      if (!enabled) {
        db.openPlayManagers = db.openPlayManagers.filter((m) => !(m.open_play_id === op.id && m.user_id === userId))
        save(db)
      }
      return db.openPlayManagers.filter((m) => m.open_play_id === op.id)
    }

    if (!op.club_id) throw new Error('Open play session not found')
    const isSuper = isPlatformSuperadmin(db, actor)
    if (!isSuper && (activeClubId(db) !== op.club_id || clubRoleFor(db, actor, op.club_id) !== 'admin')) {
      throw new Error('Only club admins can assign session managers')
    }

    if (enabled) {
      if (isPlatformSuperadmin(db, userId)) {
        throw new Error('Platform accounts cannot be assigned as session managers')
      }
      const isClubStaff = db.clubRoles.some((r) => r.club_id === op.club_id && r.user_id === userId && r.is_active)
      const isClubMember = db.members.some((m) => m.club_id === op.club_id && m.user_id === userId && m.status !== 'suspended')
      if (!isClubStaff && !isClubMember) {
        throw new Error('Choose an active club member or staff account')
      }
      const existing = db.openPlayManagers.find((m) => m.club_id === op.club_id && m.open_play_id === op.id && m.user_id === userId)
      if (!existing) {
        const currentCount = db.openPlayManagers.filter((m) => m.club_id === op.club_id && m.open_play_id === op.id).length
        if (currentCount >= 5) {
          throw new Error('A session can have at most 5 session managers')
        }
        const profile = db.profiles.find((p) => p.id === userId)
        db.openPlayManagers.push({
          club_id: op.club_id,
          open_play_id: op.id,
          user_id: userId,
          full_name: profile?.full_name ?? 'Host',
          nickname: profile?.nickname ?? null,
          photo_path: profile?.photo_path ?? null,
          can_confirm_payments: canConfirmPayments,
          created_at: todayISO(),
        })
      } else {
        existing.can_confirm_payments = canConfirmPayments
      }
    } else {
      db.openPlayManagers = db.openPlayManagers.filter(
        (m) => !(m.club_id === op.club_id && m.open_play_id === op.id && m.user_id === userId),
      )
    }

    save(db)
    return db.openPlayManagers.filter((m) => m.club_id === op.club_id && m.open_play_id === op.id)
  },

  listMyManagedOpenPlays(): OpenPlaySession[] {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) return []
    const cutoff = Date.now() - 24 * 3600000
    const assignments = (db.openPlayManagers ?? []).filter(
      (m) => m.user_id === userId && m.club_id != null && isActiveClubParticipant(db, userId, m.club_id),
    )
    return assignments
      .map((a) => {
        const op = db.openPlays.find((x) => x.id === a.open_play_id && x.club_id === a.club_id)
        if (!op || op.status === 'cancelled' || new Date(op.end_at).getTime() < cutoff) return null
        const club = db.clubs.find((c) => c.id === op.club_id)
        const now = Date.now()
        const allRegs = (db.openPlayRegistrations ?? [])
          .filter((r) => r.club_id === op.club_id && r.open_play_id === op.id)
          .sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at))
          .map((r) => {
            const member = r.member_id ? db.members.find((m) => m.club_id === r.club_id && m.id === r.member_id) : undefined
            return {
              ...r,
              member_name: member?.full_name ?? r.guest_name ?? 'Walk-in guest',
              member_code: member?.member_code ?? (r.guest_name ? 'Guest' : ''),
            }
          })
        const confirmedCount = allRegs.filter((r) => r.status === 'confirmed').length
        const occupiedCount = allRegs.filter(
          (r) =>
            r.status === 'confirmed'
            || r.status === 'awaiting_confirmation'
            || (r.status === 'holding' && (!r.hold_expires_at || +new Date(r.hold_expires_at) > now))
            || (r.status === 'offered' && (!r.offer_expires_at || +new Date(r.offer_expires_at) > now)),
        ).length
        const checkedInCount = allRegs.filter((r) => r.status === 'confirmed' && Boolean(r.checked_in_at)).length
        const walkInCount = allRegs.filter((r) => r.status === 'confirmed' && Boolean(r.is_walk_in)).length
        return {
          ...op,
          skill_levels: resolveOpenPlaySkillLevels(op),
          skill_level_other: op.skill_level_other ?? null,
          club_slug: club?.slug,
          can_confirm_payments: a.can_confirm_payments,
          confirmed_seats: confirmedCount,
          occupied_seats: occupiedCount,
          seats_taken: occupiedCount,
          spots_left: Math.max(op.capacity - occupiedCount, 0),
          checked_in_count: checkedInCount,
          walk_in_count: walkInCount,
          registrations: allRegs,
        } as OpenPlaySession
      })
      .filter((x): x is OpenPlaySession => x !== null)
      .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at))
  },

  listOpenPlayMessages(openPlayId: string, limit = 100): OpenPlayChatSnapshot {
    const db = load()
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found')
    if (!canChatInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)) {
      throw new Error('Join this session to view the group chat')
    }
    const canModerate = canManageOpenPlayInDemo(db, db.sessionUserId, op.club_id, op.id, op.venue_id)
    const rows = (db.openPlayMessages ?? [])
      .filter((m) => m.open_play_id === op.id)
      .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at))
      .slice(0, Math.max(1, Math.min(limit, 300)))
      .reverse()

    const messages: OpenPlayMessage[] = rows.map((m) => {
      const p = db.profiles.find((x) => x.id === m.sender_user_id)
      const isHost = op.host_user_id === m.sender_user_id
        || (db.openPlayManagers ?? []).some((om) => om.open_play_id === op.id && om.user_id === m.sender_user_id)
        || (Boolean(op.club_id) && db.clubRoles.some((r) => r.club_id === op.club_id && r.user_id === m.sender_user_id && r.is_active))
      const hide = !canModerate && (p?.open_play_roster_visibility ?? 'display_name') === 'hidden'
      const isMine = m.sender_user_id === db.sessionUserId
      return {
        id: m.id,
        open_play_id: m.open_play_id,
        sender_user_id: hide && !isMine ? null : m.sender_user_id,
        is_mine: isMine,
        sender_name: formatPublicName(p?.full_name, p?.nickname, hide ? 'hidden' : 'display_name'),
        sender_photo_path: hide ? null : (p?.photo_path ?? null),
        sender_photo_url: hide ? null : (p?.photo_path ?? null),
        is_host: isHost,
        body: m.deleted_at ? '' : m.body,
        is_announcement: m.is_announcement,
        is_pinned: Boolean(m.is_pinned && !m.deleted_at),
        is_deleted: Boolean(m.deleted_at),
        created_at: m.created_at,
      }
    })
    return { can_moderate: canModerate, messages }
  },

  sendOpenPlayMessage(openPlayId: string, body: string, isAnnouncement = false): { id: string } {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in to send messages')
    const op = db.openPlays.find((x) => x.id === openPlayId)
    if (!op) throw new Error('Open play session not found')
    if (!canChatInDemo(db, userId, op.club_id, op.id, op.venue_id)) {
      throw new Error('Only confirmed players and hosts can post in this chat')
    }
    if (isAnnouncement && !canManageOpenPlayInDemo(db, userId, op.club_id, op.id, op.venue_id)) {
      throw new Error('Only hosts or session managers can post announcements')
    }
    const clean = tidyName(body)
    if (!clean || clean.length > 500) throw new Error('Message must be 1 to 500 characters')
    db.openPlayMessages ??= []
    const sessionMsgs = db.openPlayMessages.filter((m) => m.open_play_id === op.id)
    if (sessionMsgs.length >= 300) throw new Error('This session chat has reached its 300-message limit')
    const minuteAgo = Date.now() - 60000
    const recentCount = sessionMsgs.filter((m) => m.sender_user_id === userId && +new Date(m.created_at) >= minuteAgo).length
    if (recentCount >= 5) throw new Error('Please wait a moment before sending another message')
    const id = uid('opm')
    db.openPlayMessages.push({
      id,
      club_id: op.club_id ?? null,
      open_play_id: op.id,
      sender_user_id: userId,
      sender_name: '',
      is_host: isAnnouncement,
      body: clean,
      is_announcement: isAnnouncement,
      is_pinned: isAnnouncement,
      is_deleted: false,
      deleted_at: null,
      created_at: todayISO(),
    })
    save(db)
    return { id }
  },

  moderateOpenPlayMessage(messageId: string, action: 'delete' | 'pin' | 'unpin'): { id: string; action: string } {
    const db = load()
    const userId = db.sessionUserId
    if (!userId) throw new Error('Please sign in')
    const msg = (db.openPlayMessages ?? []).find((m) => m.id === messageId)
    if (!msg) throw new Error('Message not found')
    const op = db.openPlays.find((x) => x.id === msg.open_play_id)
    if (!op) throw new Error('Open play session not found')
    const canMod = canManageOpenPlayInDemo(db, userId, op.club_id, op.id, op.venue_id)
    if (!canMod && !(action === 'delete' && msg.sender_user_id === userId)) {
      throw new Error('Only hosts or session managers can moderate messages')
    }
    if (action === 'delete') {
      msg.deleted_at = todayISO()
      msg.is_pinned = false
      msg.is_deleted = true
    } else if (action === 'pin') {
      if (!msg.deleted_at) msg.is_pinned = true
    } else {
      msg.is_pinned = false
    }
    save(db)
    return { id: msg.id, action }
  },
}
