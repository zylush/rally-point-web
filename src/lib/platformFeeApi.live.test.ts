import { beforeEach, describe, expect, it, vi } from 'vitest'

const live = vi.hoisted(() => {
  const results = new Map<string, { data: unknown; error: unknown }>()
  const rpc = vi.fn(async (name: string) => results.get(name) ?? { data: null, error: null })
  return { results, rpc }
})

vi.mock('./supabase', () => ({ isDemoMode: false, supabase: { rpc: live.rpc, from: vi.fn() } }))

import { feeError, platformFeeApi } from './platformFeeApi'

describe('platformFeeApi (live)', () => {
  beforeEach(() => {
    live.results.clear()
    live.rpc.mockClear()
  })

  it('reads the club bills through the checked database function and turns amounts into numbers', async () => {
    live.results.set('admin_platform_fee_bills', { data: [{ id: 'b1', amount: '30.00', booking_count: '2', is_overdue: true, is_closed: false, status: 'unpaid' }], error: null })
    const [bill] = await platformFeeApi.bills()
    expect(live.rpc).toHaveBeenCalledWith('admin_platform_fee_bills', undefined)
    expect(bill).toMatchObject({ amount: 30, booking_count: 2, is_overdue: true })
  })

  it('sends the payment reference and the superadmin decisions with the database argument names', async () => {
    await platformFeeApi.submitPayment('b1', 'GC123456', null)
    expect(live.rpc).toHaveBeenCalledWith('admin_submit_platform_fee_payment', { p_bill_id: 'b1', p_reference: 'GC123456', p_note: null })
    await platformFeeApi.decidePayment('p1', false, 'Not found')
    expect(live.rpc).toHaveBeenCalledWith('platform_decide_fee_payment', { p_payment_id: 'p1', p_approve: false, p_reason: 'Not found' })
    await platformFeeApi.closeWeek('b1', 'Closed for repairs')
    expect(live.rpc).toHaveBeenCalledWith('platform_close_fee_week', { p_bill_id: 'b1', p_reason: 'Closed for repairs' })
    await platformFeeApi.reopenWeek('b1', 'Bounced')
    expect(live.rpc).toHaveBeenCalledWith('platform_reopen_fee_week', { p_bill_id: 'b1', p_reason: 'Bounced' })
    await platformFeeApi.setReminder(2, 9, 'note')
    expect(live.rpc).toHaveBeenCalledWith('admin_set_platform_fee_reminder', { p_weekday: 2, p_hour: 9, p_note: 'note' })
  })

  it('shows an empty pay-to placeholder when nothing is set', async () => {
    live.results.set('get_platform_fee_pay_to', { data: [], error: null })
    expect((await platformFeeApi.payTo()).qr_image_url).toBeNull()
  })

  it('passes on the database message, and says plainly when the functions are not on the database yet', async () => {
    live.results.set('admin_submit_platform_fee_payment', { data: null, error: { code: '22023', message: 'This week is closed. Nothing more can be paid on it.' } })
    await expect(platformFeeApi.submitPayment('b1', 'GC123456')).rejects.toThrow('This week is closed.')
    expect(feeError({ code: 'PGRST202', message: 'Could not find the function' }).message).toBe('Platform fee bills are not available yet. Please try again later.')
  })
})
