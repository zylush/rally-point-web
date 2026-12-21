import { beforeEach, describe, expect, it, vi } from 'vitest'

const live = vi.hoisted(() => {
  const results = new Map<string, { data: unknown; error: unknown }>()
  const rpc = vi.fn(async (name: string) => results.get(name) ?? { data: null, error: null })
  return { results, rpc }
})

vi.mock('./supabase', () => ({ isDemoMode: false, supabase: { rpc: live.rpc, from: vi.fn() } }))

import { bookingManageApi, manageError } from './bookingManageApi'

describe('bookingManageApi (live)', () => {
  beforeEach(() => {
    live.results.clear()
    live.rpc.mockClear()
  })

  it('names the club on every call, so the database checks the admin or superadmin for that club', async () => {
    live.results.set('club_manage_bookings', { data: [{ id: 'b1', amount: '800.00', service_fee: '0.00', hours: 2, checked_in: false, status: 'confirmed' }], error: null })
    const [row] = await bookingManageApi.bookings('club-1', null, '2026-12-14', 7)
    expect(live.rpc).toHaveBeenCalledWith('club_manage_bookings', { p_club_id: 'club-1', p_venue_id: null, p_from: '2026-12-14', p_days: 7 })
    expect(row).toMatchObject({ amount: 800, service_fee: 0 })
    await bookingManageApi.options('club-1')
    expect(live.rpc).toHaveBeenCalledWith('club_manage_options', { p_club_id: 'club-1' })
    await bookingManageApi.findMembers('club-1', 'Mia')
    expect(live.rpc).toHaveBeenCalledWith('club_manage_find_members', { p_club_id: 'club-1', p_query: 'Mia' })
  })

  it('sends the phone booking, mark paid, move and cancel with the database argument names', async () => {
    live.results.set('club_manage_create_booking', { data: 'new-id', error: null })
    expect(await bookingManageApi.create({
      club_id: 'club-1', court_id: 'court-1', member_id: 'm1', date: '2026-12-14', start_hour: 9, hours: 2, mark_paid: true, note: '  Paid cash ',
    })).toBe('new-id')
    expect(live.rpc).toHaveBeenCalledWith('club_manage_create_booking', {
      p_club_id: 'club-1', p_court_id: 'court-1', p_member_id: 'm1', p_date: '2026-12-14', p_start_hour: 9, p_hours: 2, p_mark_paid: true, p_note: 'Paid cash',
    })
    await bookingManageApi.markPaid('b1')
    expect(live.rpc).toHaveBeenCalledWith('club_manage_mark_paid', { p_booking_id: 'b1', p_note: null })
    await bookingManageApi.move('b1', 'court-2', '2026-12-15', 17)
    expect(live.rpc).toHaveBeenCalledWith('club_manage_move_booking', { p_booking_id: 'b1', p_court_id: 'court-2', p_date: '2026-12-15', p_start_hour: 17 })
    await bookingManageApi.cancel('b1', 'Court repairs')
    expect(live.rpc).toHaveBeenCalledWith('club_manage_cancel_booking', { p_booking_id: 'b1', p_reason: 'Court repairs' })
  })

  it('passes on the database message, and says plainly when the functions are not on the database yet', async () => {
    live.results.set('club_manage_move_booking', { data: null, error: { code: '23P01', message: 'That time is already booked. Pick another time.' } })
    await expect(bookingManageApi.move('b1', 'c', '2026-12-15', 9)).rejects.toThrow('That time is already booked.')
    expect(manageError({ code: 'PGRST202', message: 'Could not find the function' }).message).toBe('Booking management is not available yet. Please try again later.')
  })
})
