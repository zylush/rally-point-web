import { describe, expect, it } from 'vitest'
import {
  addonLineTotal,
  bookingFeeBreakdown,
  formatBookingAddonLabel,
  CLUB_CLOSE_HOUR,
  CLUB_OPEN_HOUR,
  DEFAULT_BOOKING_FEE,
  fmtDate,
  fmtDateTime,
  fmtDateTimeRange,
  fmtTime,
  friendlyStatus,
  hourLabel,
  localRangeISO,
  parseQrPayload,
  peso,
  qrPayload,
  quoteBookingFees,
  ymdLocal,
} from './types'

describe('shared formatting and QR helpers', () => {
  it('round-trips signed QR payloads and accepts member-code shortcuts', () => {
    expect(qrPayload('RP-1001', 'QR_MIA')).toBe('RP1|RP-1001|QR_MIA')
    expect(parseQrPayload(' RP1|RP-1001|QR_MIA ')).toEqual({ member_code: 'RP-1001', token: 'QR_MIA' })
    expect(parseQrPayload('rp-1002')).toEqual({ member_code: 'RP-1002', token: '' })
    expect(parseQrPayload('br-4f2a9c1d')).toEqual({ member_code: 'BR-4F2A9C1D', token: '' })
    expect(parseQrPayload('not-a-qr')).toBeNull()
    expect(parseQrPayload('RP1|missing')).toBeNull()
  })

  it('maps user-facing statuses and preserves unknown words', () => {
    const known = [
      'active', 'expired', 'pending', 'suspended', 'confirmed', 'pending_payment',
      'cancelled', 'completed', 'no_show', 'scheduled', 'playing', 'open', 'full',
      'joined', 'waitlist', 'available', 'occupied', 'maintenance', 'basic', 'standard', 'premium',
    ]
    for (const status of known) expect(friendlyStatus(status)).not.toBe(status)
    expect(friendlyStatus('some_new_status')).toBe('some new status')
  })

  it('formats PHP, dates, times, and local ranges consistently', () => {
    const date = new Date('2026-09-20T14:05:00.000Z')
    expect(peso(2500)).toBe('Php\u00a02,500.00')
    expect(fmtDate(date.toISOString())).toContain('2026')
    expect(fmtTime(date.toISOString())).toMatch(/\d{1,2}:05/)
    expect(fmtDateTime(date.toISOString())).toContain('·')
    expect(hourLabel(CLUB_OPEN_HOUR)).toMatch(/\d{1,2}:00/)
    expect(ymdLocal(new Date(2026, 8, 20))).toBe('2026-09-20')
    const range = localRangeISO('2026-09-20', CLUB_OPEN_HOUR, 2)
    expect(new Date(range.end_at).getTime() - new Date(range.start_at).getTime()).toBe(2 * 3600000)
    expect(CLUB_CLOSE_HOUR).toBeGreaterThan(CLUB_OPEN_HOUR)
  })

  it('dates both ends when a range crosses midnight in Manila', () => {
    expect(fmtDateTimeRange('2026-09-20T15:00:00Z', '2026-09-20T16:00:00Z'))
      .toBe('Sep 20, 2026 · 11:00 PM – Sep 21, 2026 · 12:00 AM')
  })

  it('quotes and extracts booking fee breakdowns cleanly', () => {
    expect(DEFAULT_BOOKING_FEE).toBe(15)
    expect(quoteBookingFees(500)).toEqual({ courtFee: 500, addonsTotal: 0, addons: [], serviceFee: 15, total: 515 })
    expect(quoteBookingFees(1000)).toEqual({ courtFee: 1000, addonsTotal: 0, addons: [], serviceFee: 15, total: 1015 })
    expect(quoteBookingFees(400, 25)).toEqual({ courtFee: 400, addonsTotal: 0, addons: [], serviceFee: 25, total: 425 })
    expect(quoteBookingFees(500, 0)).toEqual({ courtFee: 500, addonsTotal: 0, addons: [], serviceFee: 0, total: 500 })

    expect(bookingFeeBreakdown({ amount: 515, service_fee: 15 })).toEqual({ courtFee: 500, addonsTotal: 0, addons: [], serviceFee: 15, total: 515 })
    expect(bookingFeeBreakdown({ amount: 825, service_fee: 25 })).toEqual({ courtFee: 800, addonsTotal: 0, addons: [], serviceFee: 25, total: 825 })
    expect(bookingFeeBreakdown({ amount: 500 })).toEqual({ courtFee: 500, addonsTotal: 0, addons: [], serviceFee: 0, total: 500 })
    expect(bookingFeeBreakdown({ amount: 500, service_fee: 0 })).toEqual({ courtFee: 500, addonsTotal: 0, addons: [], serviceFee: 0, total: 500 })
    expect(bookingFeeBreakdown({ amount: 10, service_fee: 25 })).toEqual({ courtFee: 0, addonsTotal: 0, addons: [], serviceFee: 10, total: 10 })
  })

  it('computes add-on line totals, per-hour multipliers, and keeps court_amount separate from add-ons', () => {
    expect(addonLineTotal({ price: 150, unit: 'per_item' }, 1, 2)).toBe(150)
    expect(addonLineTotal({ price: 150, unit: 'per_booking' }, 1, 3)).toBe(150)
    expect(addonLineTotal({ price: 50, unit: 'per_person' }, 4, 2)).toBe(200)
    expect(addonLineTotal({ price: 150, unit: 'per_hour' }, 2, 3)).toBe(900)

    const paddle = { addon_id: 'a-1', name: 'Paddle rental', unit: 'per_item' as const, unit_price: 150, quantity: 1, hours: 1, line_total: 150 }
    expect(quoteBookingFees(500, 15, [paddle])).toEqual({
      courtFee: 500,
      addonsTotal: 150,
      addons: [paddle],
      serviceFee: 15,
      total: 665,
    })
    expect(bookingFeeBreakdown({
      amount: 665,
      court_amount: 500,
      addons_amount: 150,
      service_fee: 15,
      addons: [paddle],
    })).toEqual({
      courtFee: 500,
      addonsTotal: 150,
      addons: [paddle],
      serviceFee: 15,
      total: 665,
    })
    expect(formatBookingAddonLabel(paddle)).toBe('Paddle rental × 1')
    expect(formatBookingAddonLabel({ name: 'Paddle rental', unit: 'per_hour', quantity: 2, hours: 3 })).toBe('Paddle rental × 2 (3 hrs)')
  })
})
