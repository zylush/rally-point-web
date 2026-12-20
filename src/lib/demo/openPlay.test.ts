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

describe('Multi-court Open Play, permissions, levels, payments & cancel rules', () => {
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

    // Book first court for 10:00–12:00 first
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
    const court1 = avail.find((c) => c.id === c1.id)
    const court2 = avail.find((c) => c.id === c2.id)
    const court3 = avail.find((c) => c.id === c3.id)
    expect(court1?.is_available).toBe(false)
    expect(court2?.is_available).toBe(true)
    expect(court3?.is_available).toBe(true)

    // Atomic all-or-none: requesting Court 2 + already-booked Court 1 fails naming Court 1 and reserves NOTHING
    expect(() =>
      demoStore.createOpenPlay({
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
    ).toThrow(/Court A.*already reserved/i)

    // Court 2 must still be free since the failed publish rolled back all courts
    const availAfterFail = demoStore.openPlayAvailableCourts(DEMO_CLUB_ID, DEMO_VENUE_ID, start_at, end_at)
    expect(availAfterFail.find((c) => c.id === c2.id)?.is_available).toBe(true)

    // Now publish across BOTH free courts (Court 2 and Court 3)
    const op = demoStore.createOpenPlay({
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
    expect(op.courts?.map((c) => c.id).sort()).toEqual([c2.id, c3.id].sort())

    // Both chosen courts are now blocked for other bookings
    expect(() =>
      demoStore.createBooking({
        court_id: c2.id,
        venue_id: DEMO_VENUE_ID,
        member_id: 'mem_002',
        dateYmd,
        startHour: 10,
        hours: 1,
        user_id: 'user_member',
      }),
    ).toThrow()
    expect(() =>
      demoStore.createBooking({
        court_id: c3.id,
        venue_id: DEMO_VENUE_ID,
        member_id: 'mem_002',
        dateYmd,
        startHour: 11,
        hours: 1,
        user_id: 'user_member',
      }),
    ).toThrow()

    // Both courts appear on the day schedule
    const blocks = demoStore.daySchedule(dateYmd, DEMO_VENUE_ID).filter((b) => b.kind === 'open_play' && b.title === 'Two-Court Morning Play')
    expect(blocks.map((b) => b.court_id).sort()).toEqual([c2.id, c3.id].sort())
  })

  it('enforces role permissions: club admins and audited superadmin can create/cancel, club staff cannot', () => {
    const dateYmd = futureYmd(5)
    const { start_at, end_at } = localRangeISO(dateYmd, 14, 2)

    // Club staff CANNOT create open play
    loginAs('staff')
    expect(() =>
      demoStore.createOpenPlay({
        title: 'Staff Attempt',
        venue_id: DEMO_VENUE_ID,
        court_ids: ['court_1'],
        start_at,
        end_at,
        capacity: 8,
        fee: 150,
        skill_level: 'all',
      }),
    ).toThrow(/Only club admins or the Brinely superadmin/i)

    // Superadmin CAN create and cancel open play, and both actions are audited in platformAudit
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
    expect(auditAfterCreate).toBeDefined()
    expect(auditAfterCreate?.details.open_play_id).toBe(created.id)

    // Club staff CANNOT cancel the published session
    loginAs('staff')
    expect(() => demoStore.cancelOpenPlay(DEMO_CLUB_ID, created.id, 'Rain')).toThrow(/Only club admins or the Brinely superadmin/i)

    // Superadmin CAN cancel and it is audited
    loginAs('superadmin')
    const cancelled = demoStore.cancelOpenPlay(DEMO_CLUB_ID, created.id, 'Rain')
    expect(cancelled.status).toBe('cancelled')
    const auditAfterCancel = demoStore.get().auditLog.find((a) => a.action === 'open_play.cancel')
    expect(auditAfterCancel).toBeDefined()
    expect(auditAfterCancel?.details.open_play_id).toBe(created.id)
  })

  it('validates skill levels (multiple, Other requiring text, All levels) and keeps them descriptive only', () => {
    loginAs('admin')
    const dateYmd = futureYmd(6)
    const { start_at, end_at } = localRangeISO(dateYmd, 16, 2)

    // "Other" requires custom text
    expect(() =>
      demoStore.createOpenPlay({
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
    ).toThrow(/Describe the "Other" skill level/i)

    const op = demoStore.createOpenPlay({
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

    // Levels are descriptive only — any member can join regardless of level
    loginAs('member')
    const joined = demoStore.joinOpenPlay(op.id, 'mem_001', 'user_member')
    expect(joined.signup.status).toBe('joined')
  })

  it('supports drafts, publishing, draft deletion, and public share page visibility', () => {
    loginAs('admin')
    const dateYmd = futureYmd(7)
    const { start_at, end_at } = localRangeISO(dateYmd, 10, 2)

    const draft = demoStore.createOpenPlay({
      title: 'Draft Weekend Play',
      venue_id: DEMO_VENUE_ID,
      court_ids: ['court_1', 'court_2'],
      start_at,
      end_at,
      capacity: 12,
      fee: 200,
      skill_level: 'all',
      is_draft: true,
    })
    expect(draft.is_draft).toBe(true)

    // Draft does NOT appear on public share page and does NOT block courts
    expect(demoStore.publicOpenPlayDetail('rally-point-gensan', draft.id)).toBeNull()
    const availWhileDraft = demoStore.openPlayAvailableCourts(DEMO_CLUB_ID, DEMO_VENUE_ID, start_at, end_at)
    expect(availWhileDraft.find((c) => c.id === 'court_1')?.is_available).toBe(true)

    // Publish the draft -> reserves courts and appears on public share page
    const published = demoStore.publishOpenPlay(DEMO_CLUB_ID, draft.id)
    expect(published.is_draft).toBe(false)
    expect(demoStore.publicOpenPlayDetail('rally-point-gensan', draft.id)?.title).toBe('Draft Weekend Play')

    // Published session cannot be deleted as a draft
    expect(() => demoStore.deleteOpenPlayDraft(DEMO_CLUB_ID, draft.id)).toThrow(/cannot be deleted/i)

    // A separate draft CAN be deleted
    const draft2 = demoStore.createOpenPlay({
      title: 'Disposable Draft',
      venue_id: DEMO_VENUE_ID,
      court_ids: ['court_2'],
      start_at,
      end_at,
      capacity: 6,
      fee: 100,
      skill_level: 'all',
      is_draft: true,
    })
    demoStore.deleteOpenPlayDraft(DEMO_CLUB_ID, draft2.id)
    expect(demoStore.listOpenPlays(true).some((o) => o.id === draft2.id)).toBe(false)
  })

  it('runs the full paid join, QR reference, staff confirm/reject, waitlist, and cancel-with-manual-refund-flagging flow', () => {
    loginAs('admin')
    const dateYmd = futureYmd(8)
    const { start_at, end_at } = localRangeISO(dateYmd, 17, 2)

    const op = demoStore.createOpenPlay({
      title: 'Paid Friday Open Play',
      venue_id: DEMO_VENUE_ID,
      court_ids: ['court_1', 'court_2'],
      start_at,
      end_at,
      capacity: 2,
      fee: 250,
      skill_level: 'all',
    })

    // Player 1 joins -> awaiting_payment -> submits reference
    loginAs('member')
    const p1 = demoStore.joinOpenPlay(op.id, 'mem_001', 'user_member')
    expect(p1.signup.payment_status).toBe('awaiting_payment')
    const p1Sent = demoStore.submitOpenPlayPayment(p1.signup.id, 'GCASH111222')
    expect(p1Sent.signup.payment_status).toBe('payment_sent')

    // Player 2 joins -> submits reference (session is now full: 2 of 2)
    const p2 = demoStore.joinOpenPlay(op.id, 'mem_002', 'user_member')
    const p2Sent = demoStore.submitOpenPlayPayment(p2.signup.id, 'GCASH333444')
    expect(p2Sent.signup.payment_status).toBe('payment_sent')

    // Player 3 joins when full -> waitlisted (no payment required)
    const p3 = demoStore.joinOpenPlay(op.id, 'mem_003', 'user_member')
    expect(p3.signup.status).toBe('waitlist')

    // Club staff CAN confirm Player 1's payment (even though staff cannot create/cancel sessions)
    loginAs('staff')
    const afterConfirm = demoStore.confirmOpenPlayPayment(p1.signup.id)
    expect(afterConfirm.signups?.find((s) => s.id === p1.signup.id)?.payment_status).toBe('confirmed')

    // Admin cancels the session -> frees all courts, notifies players, flags BOTH sent and confirmed payments for manual refund
    loginAs('admin')
    const cancelled = demoStore.cancelOpenPlay(DEMO_CLUB_ID, op.id, 'Court maintenance')
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.manual_refund_count).toBe(2)

    const p1After = cancelled.signups?.find((s) => s.id === p1.signup.id)
    const p2After = cancelled.signups?.find((s) => s.id === p2.signup.id)
    expect(p1After?.refund_status).toBe('manual_refund_required')
    expect(p2After?.refund_status).toBe('manual_refund_required')

    // Courts are freed immediately after cancellation
    const availAfterCancel = demoStore.openPlayAvailableCourts(DEMO_CLUB_ID, DEMO_VENUE_ID, start_at, end_at)
    expect(availAfterCancel.find((c) => c.id === 'court_1')?.is_available).toBe(true)
    expect(availAfterCancel.find((c) => c.id === 'court_2')?.is_available).toBe(true)

    // Affected player received cancellation + manual refund notification
    const memberNotifs = demoStore.notifications('user_member')
    expect(memberNotifs.some((n) => n.title.includes('refund flagged'))).toBe(true)

    // Admin marks Player 1's manual refund completed
    const afterRefund = demoStore.markOpenPlayRefunded(DEMO_CLUB_ID, p1.signup.id)
    expect(afterRefund.manual_refund_count).toBe(1)
    expect(afterRefund.signups?.find((s) => s.id === p1.signup.id)?.refund_status).toBe('refunded')
  })
})
