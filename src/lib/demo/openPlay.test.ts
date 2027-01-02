import { beforeEach, describe, expect, it } from 'vitest'
import { demoStore } from '../demoStore'
import { DEMO_CLUB_ID, DEMO_VENUE_ID } from '../tenant'
import { localRangeISO, ymdLocal } from '../../types'

const CREDS: Record<'admin' | 'staff' | 'member' | 'superadmin', [string, string]> = {
  admin: ['admin@brinely.info', 'admin123'],
  staff: ['staff@brinely.info', 'staff123'],
  member: ['member@brinely.info', 'member123'],
  superadmin: ['superadmin@brinely.info', 'superadmin123'],
}

function futureYmd(daysAhead = 5) {
  const d = new Date()
  d.setDate(d.getDate() + daysAhead)
  return ymdLocal(d)
}

function loginAs(role: 'admin' | 'staff' | 'member' | 'superadmin') {
  const [email, password] = CREDS[role]
  demoStore.login(email, password)
}

function clubSlug() {
  return demoStore.get().clubs.find((c) => c.id === DEMO_CLUB_ID)?.slug ?? ''
}

// PR #100 behaviour (multi-court selection, manual refund flags) on top of the staging open play model
// (saveOpenPlay, share links, registrations with 15-minute holds, cancel/delete).
describe('Multi-court Open Play, permissions, levels, payments & cancel refund flags', () => {
  beforeEach(() => {
    demoStore.reset()
  })

  it('offers only free courts, reserves all chosen courts atomically, and blocks other bookings on every chosen court', () => {
    loginAs('admin')
    const dateYmd = futureYmd(4)
    const { start_at, end_at } = localRangeISO(dateYmd, 10, 2)
    const venueCourts = demoStore.get().courts.filter((c) => c.venue_id === DEMO_VENUE_ID)
    const extraCourt = demoStore.upsertCourt({ name: 'Court E', venue_id: DEMO_VENUE_ID, hourly_rate: 500, court_type: 'indoor', in_service: true })
    const [c1, c2] = venueCourts
    const c3 = extraCourt

    demoStore.createBooking({
      court_id: c1.id,
      venue_id: DEMO_VENUE_ID,
      member_id: 'mem_001',
      dateYmd,
      startHour: 10,
      hours: 2,
      user_id: 'user_member',
    })

    const avail = demoStore.openPlayAvailableCourts(DEMO_CLUB_ID, DEMO_VENUE_ID, start_at, end_at)
    expect(avail.find((c) => c.id === c1.id)?.is_available).toBe(false)
    expect(avail.find((c) => c.id === c2.id)?.is_available).toBe(true)
    expect(avail.find((c) => c.id === c3.id)?.is_available).toBe(true)

    // All-or-none: Court 2 + already-booked Court 1 fails naming Court 1 and reserves nothing.
    expect(() =>
      demoStore.saveOpenPlay({
        title: 'Atomic Fail Mixer',
        venue_id: DEMO_VENUE_ID,
        court_ids: [c2.id, c1.id],
        start_at,
        end_at,
        capacity: 12,
        fee: 200,
        skill_level: 'all',
        skill_levels: ['beginner', 'novice'],
      }),
    ).toThrow(new RegExp(`${c1.name}.*already reserved`, 'i'))
    expect(demoStore.listOpenPlays(true).some((o) => o.title === 'Atomic Fail Mixer')).toBe(false)
    expect(demoStore.openPlayAvailableCourts(DEMO_CLUB_ID, DEMO_VENUE_ID, start_at, end_at).find((c) => c.id === c2.id)?.is_available).toBe(true)

    const op = demoStore.saveOpenPlay({
      title: 'Two-Court Morning Play',
      venue_id: DEMO_VENUE_ID,
      court_ids: [c2.id, c3.id],
      start_at,
      end_at,
      capacity: 12,
      fee: 200,
      skill_level: 'all',
      skill_levels: ['beginner', 'novice'],
      notes: 'Balls provided',
    })
    expect(op.court_ids?.slice().sort()).toEqual([c2.id, c3.id].sort())
    expect(op.courts?.map((c) => c.id).sort()).toEqual([c2.id, c3.id].sort())
    expect(op.court_id).toBe(c2.id)

    for (const [court, hour] of [[c2, 10], [c3, 11]] as const) {
      expect(() =>
        demoStore.createBooking({
          court_id: court.id,
          venue_id: DEMO_VENUE_ID,
          member_id: 'mem_002',
          dateYmd,
          startHour: hour,
          hours: 1,
          user_id: 'user_member',
        }),
      ).toThrow()
    }

    const blocks = demoStore.daySchedule(dateYmd, DEMO_VENUE_ID).filter((b) => b.kind === 'open_play' && b.title === 'Two-Court Morning Play')
    expect(blocks.map((b) => b.court_id).sort()).toEqual([c2.id, c3.id].sort())

    // Editing down to one court frees the other one.
    const edited = demoStore.saveOpenPlay({
      id: op.id,
      title: 'Two-Court Morning Play',
      venue_id: DEMO_VENUE_ID,
      court_ids: [c3.id],
      start_at,
      end_at,
      capacity: 12,
      fee: 200,
      skill_level: 'all',
    })
    expect(edited.court_ids).toEqual([c3.id])
    const afterEdit = demoStore.openPlayAvailableCourts(DEMO_CLUB_ID, DEMO_VENUE_ID, start_at, end_at)
    expect(afterEdit.find((c) => c.id === c2.id)?.is_available).toBe(true)
    expect(afterEdit.find((c) => c.id === c3.id)?.is_available).toBe(false)
    // The session's own courts are offered again while editing it.
    expect(demoStore.openPlayAvailableCourts(DEMO_CLUB_ID, DEMO_VENUE_ID, start_at, end_at, op.id).find((c) => c.id === c3.id)?.is_available).toBe(true)
  })

  it('keeps single-court callers working through court_id', () => {
    loginAs('admin')
    const { start_at, end_at } = localRangeISO(futureYmd(4), 15, 1)
    const op = demoStore.saveOpenPlay({
      title: 'Legacy Single Court',
      venue_id: DEMO_VENUE_ID,
      court_id: 'court_2',
      start_at,
      end_at,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })
    expect(op.court_ids).toEqual(['court_2'])
  })

  it('enforces role permissions: club admins and audited superadmin can create/cancel, club staff cannot', () => {
    const { start_at, end_at } = localRangeISO(futureYmd(5), 14, 2)

    loginAs('staff')
    expect(() =>
      demoStore.saveOpenPlay({
        title: 'Staff Attempt',
        venue_id: DEMO_VENUE_ID,
        court_ids: ['court_1'],
        start_at,
        end_at,
        capacity: 8,
        fee: 150,
        skill_level: 'all',
      }),
    ).toThrow(/admin/i)

    loginAs('superadmin')
    const created = demoStore.platformCreateOpenPlay(DEMO_CLUB_ID, {
      title: 'Superadmin Mixer',
      venue_id: DEMO_VENUE_ID,
      court_ids: ['court_1', 'court_2'],
      start_at,
      end_at,
      capacity: 10,
      fee: 250,
      skill_level: 'all',
      skill_levels: ['intermediate', 'advanced'],
    })
    expect(created.courts?.length).toBe(2)
    const auditAfterCreate = demoStore.get().auditLog.find((a) => a.action === 'open_play.create')
    expect(auditAfterCreate?.details.open_play_id).toBe(created.id)

    loginAs('staff')
    expect(() => demoStore.cancelOpenPlay(created.id)).toThrow(/admin/i)

    loginAs('superadmin')
    const cancelled = demoStore.cancelOpenPlay(created.id, DEMO_CLUB_ID)
    expect(cancelled.status).toBe('cancelled')
    const auditAfterCancel = demoStore.get().auditLog.find((a) => a.action === 'open_play.cancel')
    expect(auditAfterCancel?.details.open_play_id).toBe(created.id)
  })

  it('validates skill levels (multiple, Other requiring text) and keeps them descriptive only', () => {
    loginAs('admin')
    const { start_at, end_at } = localRangeISO(futureYmd(6), 16, 2)

    expect(() =>
      demoStore.saveOpenPlay({
        title: 'Custom Level Missing Text',
        venue_id: DEMO_VENUE_ID,
        court_ids: ['court_1'],
        start_at,
        end_at,
        capacity: 8,
        fee: 0,
        skill_level: 'all',
        skill_levels: ['other'],
        skill_level_other: '   ',
      }),
    ).toThrow(/other skill level/i)

    const op = demoStore.saveOpenPlay({
      title: 'Advanced + Custom Mixer',
      venue_id: DEMO_VENUE_ID,
      court_ids: ['court_1'],
      start_at,
      end_at,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
      skill_levels: ['advanced', 'other'],
      skill_level_other: 'DUPR 4.0+',
    })
    expect(op.skill_levels).toEqual(['advanced', 'other'])
    expect(op.skill_level_other).toBe('DUPR 4.0+')

    loginAs('member')
    const joined = demoStore.joinOpenPlayLink(op.id)
    expect(joined.registration.status).toBe('confirmed')
  })

  it('supports unpublished drafts and hides them from the public share page', () => {
    loginAs('admin')
    const { start_at, end_at } = localRangeISO(futureYmd(7), 10, 2)

    const draft = demoStore.saveOpenPlay({
      title: 'Draft Weekend Play',
      venue_id: DEMO_VENUE_ID,
      court_ids: ['court_1', 'court_2'],
      start_at,
      end_at,
      capacity: 12,
      fee: 200,
      skill_level: 'all',
      is_published: false,
    })
    expect(draft.is_published).toBe(false)
    expect(draft.court_ids?.slice().sort()).toEqual(['court_1', 'court_2'])
    expect(demoStore.publicOpenPlay(clubSlug(), draft.id)).toBeNull()

    const published = demoStore.saveOpenPlay({
      id: draft.id,
      title: 'Draft Weekend Play',
      venue_id: DEMO_VENUE_ID,
      court_ids: ['court_1', 'court_2'],
      start_at,
      end_at,
      capacity: 12,
      fee: 200,
      skill_level: 'all',
      is_published: true,
    })
    expect(published.is_published).toBe(true)
    expect(demoStore.publicOpenPlay(clubSlug(), draft.id)?.session.title).toBe('Draft Weekend Play')

    demoStore.deleteOpenPlay(draft.id)
    expect(demoStore.listOpenPlays(true).some((o) => o.id === draft.id)).toBe(false)
  })

  it('runs the paid join, payment reference, staff confirm, waitlist, and cancel-with-manual-refund-flagging flow', () => {
    loginAs('admin')
    const { start_at, end_at } = localRangeISO(futureYmd(8), 17, 2)

    const op = demoStore.saveOpenPlay({
      title: 'Paid Friday Open Play',
      venue_id: DEMO_VENUE_ID,
      court_ids: ['court_1', 'court_2'],
      start_at,
      end_at,
      capacity: 2,
      fee: 250,
      skill_level: 'all',
    })

    loginAs('member')
    const p1 = demoStore.joinOpenPlayLink(op.id).registration
    expect(p1.status).toBe('holding')
    expect(demoStore.submitOpenPlayPayment(p1.id, 'GCASH111222').status).toBe('awaiting_confirmation')

    // A cash walk-in at the door never paid online, so cancelling must not flag it for a refund.
    loginAs('admin')
    const walkIn = demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: 'Door Guest', payment_method: 'cash' })
    expect(walkIn.status).toBe('confirmed')

    loginAs('staff')
    expect(demoStore.decideOpenPlayRegistration(p1.id, 'confirm').status).toBe('confirmed')

    loginAs('admin')
    const cancelled = demoStore.cancelOpenPlay(op.id)
    expect(cancelled.status).toBe('cancelled')

    const after = demoStore.listOpenPlays(true).find((o) => o.id === op.id)
    expect(after?.manual_refund_count).toBe(1)
    expect(after?.registrations?.find((r) => r.id === p1.id)?.refund_status).toBe('manual_refund_required')
    // A cash walk-in never paid online, so it is not flagged.
    expect(after?.registrations?.find((r) => r.id === walkIn.id)?.refund_status ?? 'none').toBe('none')

    const availAfterCancel = demoStore.openPlayAvailableCourts(DEMO_CLUB_ID, DEMO_VENUE_ID, start_at, end_at)
    expect(availAfterCancel.find((c) => c.id === 'court_1')?.is_available).toBe(true)
    expect(availAfterCancel.find((c) => c.id === 'court_2')?.is_available).toBe(true)

    expect(demoStore.notifications('user_member').some((n) => n.body.includes('manual refund'))).toBe(true)

    loginAs('staff')
    expect(() => demoStore.markOpenPlayRefunded(p1.id)).toThrow(/admin/i)
    loginAs('admin')
    expect(demoStore.markOpenPlayRefunded(p1.id).refund_status).toBe('refunded')
    expect(demoStore.listOpenPlays(true).find((o) => o.id === op.id)?.manual_refund_count).toBe(0)
  })

  it('flags paid players when a weekly series is cancelled, and clears the flag when the payment is declined', () => {
    loginAs('admin')
    const { start_at, end_at } = localRangeISO(futureYmd(9), 17, 2)
    const series = demoStore.createOpenPlaySeries({
      title: 'Weekly Paid Play', venue_id: DEMO_VENUE_ID, court_ids: ['court_1', 'court_2'],
      start_at, end_at, capacity: 4, fee: 200, skill_level: 'all', repeat_weeks: 2,
    })
    loginAs('member')
    const reg = demoStore.joinOpenPlayLink(series.session_ids[0]).registration
    demoStore.submitOpenPlayPayment(reg.id, 'SERIES-1')

    loginAs('admin')
    expect(demoStore.cancelOpenPlaySeries(series.series_id).cancelled_count).toBe(2)
    const first = () => demoStore.listOpenPlays(true).find((o) => o.id === series.session_ids[0])
    expect(first()?.manual_refund_count).toBe(1)

    demoStore.decideOpenPlayRegistration(reg.id, 'reject', 'No money arrived')
    expect(first()?.manual_refund_count).toBe(0)
  })

  it('flags a player whose payment the desk confirmed without a reference', () => {
    loginAs('admin')
    const { start_at, end_at } = localRangeISO(futureYmd(10), 17, 2)
    const op = demoStore.saveOpenPlay({
      title: 'Desk Confirmed', venue_id: DEMO_VENUE_ID, court_ids: ['court_1'], start_at, end_at, capacity: 4, fee: 200, skill_level: 'all',
    })
    loginAs('member')
    const reg = demoStore.joinOpenPlayLink(op.id).registration
    loginAs('admin')
    expect(demoStore.decideOpenPlayRegistration(reg.id, 'confirm').status).toBe('confirmed')
    demoStore.cancelOpenPlay(op.id)
    expect(demoStore.listOpenPlays(true).find((o) => o.id === op.id)?.manual_refund_count).toBe(1)
  })
})
