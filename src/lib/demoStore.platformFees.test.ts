import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { demoStore, type DemoDB } from './demoStore'
import { feeWeekStart, runFeeBilling } from './demo/platformFees'
import { SAMPLE_FEE_QR_BASE64 } from './demo/sampleFeeQr'
import { FEE_PROOF_MAX_BYTES } from './feePictures'
import { setActiveClubId } from './clubContext'
import { DEMO_CLUB_ID, DEMO_DAVAO_CLUB_ID, DEMO_VENUE_ID } from './tenant'

const DAY = 86400000

function resetAll() {
  localStorage.clear()
  setActiveClubId(null)
  demoStore.reset()
}

function updateDb(update: (db: DemoDB) => void) {
  const db = demoStore.get()
  update(db)
  demoStore.set(db)
}

/** Noon Philippine time on a day of the week that finished two weeks ago (Monday = 0). */
function twoWeeksAgo(dayOfWeek: number) {
  const monday = feeWeekStart(Date.now() - 14 * DAY)
  return new Date(Date.parse(`${monday}T04:00:00Z`) + dayOfWeek * DAY).toISOString()
}

function addCharge(db: DemoDB, id: string, clubId: string, type: 'booking' | 'court_rental', fee: number, at: string) {
  db.transactions.push({ id, club_id: clubId, venue_id: DEMO_VENUE_ID, member_id: null, amount: 500, type, description: id, created_at: at, created_by: null, verification_status: 'unverified' } as DemoDB['transactions'][number])
  db.commissions.push({
    id: `c-${id}`, club_id: clubId, venue_id: DEMO_VENUE_ID, transaction_id: id, gross_amount: 500, commission_rate: 0,
    booking_fee: fee, commission_amount: fee, club_net_amount: 500 - fee, verification_status: 'unverified', created_at: at,
  })
}

function seedCharges() {
  updateDb((db) => {
    addCharge(db, 'tx-a', DEMO_CLUB_ID, 'booking', 15, twoWeeksAgo(1))
    addCharge(db, 'tx-b', DEMO_CLUB_ID, 'booking', 15, twoWeeksAgo(3))
    addCharge(db, 'tx-desk', DEMO_CLUB_ID, 'court_rental', 0, twoWeeksAgo(2))
    addCharge(db, 'tx-now', DEMO_CLUB_ID, 'booking', 15, new Date().toISOString())
    addCharge(db, 'tx-davao', DEMO_DAVAO_CLUB_ID, 'booking', 15, twoWeeksAgo(4))
  })
}

function asAdmin() {
  demoStore.login('admin@brinely.info', 'admin123')
  setActiveClubId(DEMO_CLUB_ID)
}

describe('demo platform fee weekly bills', () => {
  beforeEach(() => {
    resetAll()
    seedCharges()
  })

  it('bills a finished week of online booking fees only, due the Saturday after', () => {
    asAdmin()
    const bills = demoStore.adminFeeBills()
    expect(bills).toHaveLength(1)
    const [bill] = bills
    expect(bill).toMatchObject({ amount: 30, booking_count: 2, status: 'unpaid', is_closed: false, is_overdue: true })
    expect(new Date(`${bill.due_on}T00:00:00Z`).getUTCDay()).toBe(6)
    expect(demoStore.adminFeeCurrentWeek()).toMatchObject({ amount: 15, booking_count: 1 })
    // Opening again makes no second bill and no second notice.
    demoStore.adminFeeBills()
    const titles = demoStore.notifications('user_admin').map((n) => n.title).sort()
    expect(titles).toEqual(['Oops! Your platform fee is overdue', 'Your weekly platform fee is ready'])
  })

  it('shows only sample pay-to details until the superadmin sets them', () => {
    asAdmin()
    expect(demoStore.feePayTo()).toMatchObject({ pay_to_name: 'Sample account', pay_to_account: '0000 000 0000', qr_image_url: null })
    expect(() => demoStore.platformSetFeePayTo({ pay_to_method: 'GCash', pay_to_name: null, pay_to_account: null, qr_image_url: null, instructions: null }))
      .toThrow('Platform access required')
  })

  it('lets only the club admin pay, and the superadmin approve, reject, close and reopen', () => {
    asAdmin()
    const [bill] = demoStore.adminFeeBills()
    expect(() => demoStore.submitFeePayment(bill.id, '!!')).toThrow('Enter the payment reference number')
    demoStore.submitFeePayment(bill.id, 'GC12345678')
    expect(() => demoStore.submitFeePayment(bill.id, 'GC12345678')).toThrow('already waiting')

    demoStore.login('superadmin@brinely.info', 'superadmin123')
    setActiveClubId(null)
    const sent = demoStore.platformFeeBills('payment_sent')
    expect(sent.map((row) => row.club_name)).toEqual(['Rally Point Gensan'])
    expect(() => demoStore.platformDecideFeePayment(sent[0].payment_id!, false, '')).toThrow('Give a reason')
    demoStore.platformDecideFeePayment(sent[0].payment_id!, false, 'Reference not found')
    expect(demoStore.platformFeeBills().find((row) => row.id === bill.id)).toMatchObject({ status: 'unpaid', payment_status: 'rejected' })

    asAdmin()
    demoStore.submitFeePayment(bill.id, 'GC87654321')
    demoStore.login('superadmin@brinely.info', 'superadmin123')
    setActiveClubId(null)
    demoStore.platformDecideFeePayment(demoStore.platformFeeBills('payment_sent')[0].payment_id!, true)
    expect(demoStore.platformFeeBills().find((row) => row.id === bill.id)).toMatchObject({ status: 'paid', is_closed: true })
    expect(() => demoStore.platformCloseFeeWeek(bill.id, 'Again')).toThrow('already closed')
    demoStore.platformReopenFeeWeek(bill.id, 'Payment bounced')
    expect(demoStore.platformFeeBills().find((row) => row.id === bill.id)).toMatchObject({ status: 'unpaid', is_closed: false, payment_status: 'voided' })

    const davao = demoStore.platformFeeBills().find((row) => row.club_name !== 'Rally Point Gensan')!
    demoStore.platformCloseFeeWeek(davao.id, 'Club closed for repairs')
    expect(demoStore.platformFeeBills().find((row) => row.id === davao.id)).toMatchObject({ status: 'waived', is_closed: true, is_overdue: false })
    expect(demoStore.get().auditLog.filter((row) => row.action.startsWith('platform_fee.')).map((row) => row.action).reverse()).toEqual([
      'platform_fee.payment_rejected', 'platform_fee.payment_approved', 'platform_fee.week_reopened', 'platform_fee.week_closed',
    ])

    asAdmin()
    const titles = demoStore.notifications('user_admin').map((n) => n.title)
    expect(titles).toContain('Oops! Platform fee payment not approved')
    expect(titles).toContain('Platform fee paid')
  })

  it('refuses staff and other clubs', () => {
    demoStore.login('staff@brinely.info', 'staff123')
    setActiveClubId(DEMO_CLUB_ID)
    expect(() => demoStore.adminFeeBills()).toThrow('Only this club’s admins')
    asAdmin()
    setActiveClubId(DEMO_DAVAO_CLUB_ID)
    expect(() => demoStore.adminFeeBills()).toThrow('Only this club’s admins')
  })

  it('sends the admin’s own reminder once a week while a bill is unpaid', () => {
    asAdmin()
    demoStore.adminFeeBills()
    expect(() => demoStore.setFeeReminder(7, 9, null)).toThrow('Monday to Saturday')
    demoStore.setFeeReminder(1, 0, 'Ask Ana')
    expect(demoStore.feeReminder()).toEqual({ weekday: 1, hour: 0, note: 'Ask Ana' })
    updateDb((db) => runFeeBilling(db, DEMO_CLUB_ID))
    updateDb((db) => runFeeBilling(db, DEMO_CLUB_ID))
    expect(demoStore.notifications('user_admin').filter((n) => n.title === 'Reminder: pay your platform fee')).toHaveLength(1)
    demoStore.setFeeReminder(null, 0)
    expect(demoStore.feeReminder()).toBeNull()
  })
})

describe('demo platform fee QR and proof of payment', () => {
  const picture = SAMPLE_FEE_QR_BASE64

  function asSuperadmin() {
    demoStore.login('superadmin@brinely.info', 'superadmin123')
    setActiveClubId(null)
  }

  beforeEach(() => {
    resetAll()
    seedCharges()
  })
  afterEach(() => vi.restoreAllMocks())

  it('starts with the sample QR, also for demo data saved before QR pictures existed', () => {
    updateDb((db) => {
      delete db.feeQr
      delete db.feeProofs
    })
    asAdmin()
    expect(demoStore.feeQr()).toMatchObject({ id: 'feeqr_sample', mime_type: 'image/png' })
    expect(demoStore.feeProofIds()).toEqual([])
    expect(demoStore.adminFeeBills()).toHaveLength(1)
  })

  it('lets only the superadmin set or remove the QR, and audits both', () => {
    asAdmin()
    expect(() => demoStore.platformSetFeeQr(picture)).toThrow('Platform access required')
    asSuperadmin()
    expect(() => demoStore.platformSetFeeQr(btoa('<svg></svg>'))).toThrow('PNG, JPEG or WebP')
    demoStore.platformSetFeeQr(picture)
    const saved = demoStore.feeQr()!
    demoStore.platformSetFeePayTo({ pay_to_method: null, pay_to_name: 'New name', pay_to_account: '1', qr_image_url: null, instructions: null })
    expect(demoStore.feeQr()).toEqual(saved)
    demoStore.platformSetFeeQr(null)
    expect(demoStore.feeQr()).toBeNull()
    const entries = demoStore.get().auditLog.filter((row) => row.action.startsWith('platform_fee.'))
    expect(entries.map((row) => row.details)).toEqual([
      { old_qr: saved.id, new_qr: null },
      expect.objectContaining({ old_name: 'Sample account', new_name: 'New name', old_account: '0000 000 0000', new_account: '1' }),
      { old_qr: 'feeqr_sample', new_qr: saved.id },
    ])
    demoStore.login('staff@brinely.info', 'staff123')
    setActiveClubId(DEMO_CLUB_ID)
    expect(() => demoStore.feeQr()).toThrow('Only this club’s admins')
  })

  it('drops the older link when the QR is set or removed, and ignores links after that', () => {
    const input = { pay_to_method: null, pay_to_name: 'Name', pay_to_account: '1', qr_image_url: 'https://example.test/old.png', instructions: null }
    asSuperadmin()
    demoStore.platformSetFeePayTo(input)
    expect(demoStore.feePayTo().qr_image_url).toBe('https://example.test/old.png')
    demoStore.platformSetFeeQr(picture)
    expect(demoStore.feePayTo().qr_image_url).toBeNull()
    demoStore.platformSetFeeQr(null)
    demoStore.platformSetFeePayTo(input)
    expect(demoStore.feePayTo()).toMatchObject({ pay_to_account: '1', qr_image_url: null })
  })

  it('saves a payment with its screenshot for that club and the superadmin only', () => {
    asAdmin()
    const [bill] = demoStore.adminFeeBills()
    const tooLarge = btoa('\x89PNG\r\n\x1a\n' + 'x'.repeat(FEE_PROOF_MAX_BYTES))
    expect(() => demoStore.submitFeePayment(bill.id, 'OP12345678', null, tooLarge)).toThrow('too large')
    expect(demoStore.adminFeeBills()[0].status).toBe('unpaid')
    const id = demoStore.submitFeePayment(bill.id, 'OP12345678', null, picture)
    expect(demoStore.feeProofIds()).toEqual([id])
    expect(demoStore.feeProof(id)).toEqual({ mime_type: 'image/png', image_base64: picture })
    expect(demoStore.feeProof('other')).toBeNull()

    asSuperadmin()
    expect(demoStore.feeProofIds()).toEqual([id])
    expect(demoStore.feeProof(id)).not.toBeNull()

    updateDb((db) => {
      const role = db.clubRoles.find((row) => row.user_id === 'user_admin' && row.club_id === DEMO_CLUB_ID)!
      db.clubRoles.push({ ...role, club_id: DEMO_DAVAO_CLUB_ID })
    })
    asAdmin()
    setActiveClubId(DEMO_DAVAO_CLUB_ID)
    expect(demoStore.feeProofIds()).toEqual([])
    expect(demoStore.feeProof(id)).toBeNull()
  })

  it('refuses a live reference again across clubs, ignoring case, spaces and hyphens', () => {
    updateDb((db) => {
      const role = db.clubRoles.find((row) => row.user_id === 'user_admin' && row.club_id === DEMO_CLUB_ID)!
      db.clubRoles.push({ ...role, club_id: DEMO_DAVAO_CLUB_ID })
    })
    asAdmin()
    demoStore.submitFeePayment(demoStore.adminFeeBills()[0].id, 'OP 1234-abc')
    setActiveClubId(DEMO_DAVAO_CLUB_ID)
    const [davao] = demoStore.adminFeeBills()
    expect(() => demoStore.submitFeePayment(davao.id, 'op1234 ABC')).toThrow('This reference number was already used for another payment. Check it and try again.')

    asSuperadmin()
    demoStore.platformDecideFeePayment(demoStore.platformFeeBills('payment_sent')[0].payment_id!, false, 'Not found')
    asAdmin()
    setActiveClubId(DEMO_DAVAO_CLUB_ID)
    expect(demoStore.submitFeePayment(davao.id, 'op1234 ABC')).toBeTruthy()
  })

  it('gives a plain message and saves nothing when the browser storage is full', () => {
    asAdmin()
    const [bill] = demoStore.adminFeeBills()
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    expect(() => demoStore.submitFeePayment(bill.id, 'OP12345678', null, picture)).toThrow('no room left in this browser')
    vi.restoreAllMocks()
    expect(demoStore.adminFeeBills()[0].status).toBe('unpaid')
    expect(demoStore.feeProofIds()).toEqual([])
  })
})
