import type {
  FeePicture, PlatformFeeBill, PlatformFeeBillRow, PlatformFeeBillStatus, PlatformFeePaymentStatus, PlatformFeePayTo,
  PlatformFeePayToInput, PlatformFeeQr, PlatformFeeReminder, PlatformFeeWeek,
} from '../../types'
import { FEE_PROOF_MAX_BYTES, FEE_QR_MAX_BYTES, base64Bytes, feePictureType } from '../feePictures'
import { activeClubId, clubRoleFor } from './access'
import { todayISO, uid } from './common'
import { round2 } from './commissions'
import type { DemoDB } from './model'
import { load, save } from './persistence'
import { audit, requirePlatform } from './platform'
import { SAMPLE_FEE_QR_BASE64 } from './sampleFeeQr'

/*
 * Mirrors 20261211090000_platform_fee_weekly_bills.sql in the browser demo: weekly bills of the
 * online booking fees (Monday to Sunday, Philippine time, due the Saturday after), payments the
 * superadmin approves or rejects, open and closed weeks, and the admins' reminder. The demo
 * sends no email; notices go to the admins' in-app messages only.
 */

export interface DemoFeeBill {
  id: string
  club_id: string
  week_start: string
  amount: number
  booking_count: number
  status: PlatformFeeBillStatus
  is_closed: boolean
  closed_at: string | null
  close_reason: string | null
  overdue_notified: boolean
  created_at: string
}

export interface DemoFeePayment {
  id: string
  bill_id: string
  club_id: string
  amount: number
  reference: string
  note: string | null
  submitted_at: string
  status: PlatformFeePaymentStatus
  decision_reason: string | null
}

export interface DemoFeeProof extends FeePicture {
  payment_id: string
  club_id: string
}

export interface DemoFeeReminder extends PlatformFeeReminder {
  club_id: string
  last_sent_week: string | null
}

const PH_OFFSET_MS = 8 * 3600000
const DAY_MS = 86400000
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9 -]{2,58}[A-Za-z0-9]$/

const SAMPLE_FEE_QR: PlatformFeeQr = {
  id: 'feeqr_sample', mime_type: 'image/png', image_base64: SAMPLE_FEE_QR_BASE64, updated_at: '2026-12-24T00:00:00.000Z',
}

/** Browser storage is small; a full demo gets a clear message instead of a browser error. */
function saveFees(db: DemoDB) {
  try {
    save(db)
  } catch {
    throw new Error('The demo has no room left in this browser for more pictures. Remove some demo photos and try again.')
  }
}

function checkPicture(base64: string, maxBytes: number, tooLarge: string): FeePicture {
  const mime_type = feePictureType(base64)
  if (!mime_type) throw new Error('The picture must be a PNG, JPEG or WebP')
  if (base64Bytes(base64) > maxBytes) throw new Error(tooLarge)
  return { mime_type, image_base64: base64 }
}

function sameReference(a: string, b: string) {
  const plain = (value: string) => value.toLowerCase().replace(/[\s-]/g, '')
  return plain(a) === plain(b)
}

/** The Philippine calendar day of an instant, as YYYY-MM-DD. */
function phDate(at: number) {
  return new Date(at + PH_OFFSET_MS).toISOString().slice(0, 10)
}

function addDays(ymd: string, days: number) {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/** The Monday of the Philippine week holding this instant. */
export function feeWeekStart(at: number) {
  const day = phDate(at)
  const isoDow = new Date(`${day}T00:00:00Z`).getUTCDay() || 7
  return addDays(day, 1 - isoDow)
}

function peso(amount: number) {
  return `PHP ${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function weekLabel(weekStart: string) {
  const fmt = (ymd: string, year: boolean) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-PH', {
    month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC',
  })
  return `${fmt(weekStart, false)} to ${fmt(addDays(weekStart, 6), true)}`
}

function tables(db: DemoDB) {
  db.feeBills ??= []
  db.feePayments ??= []
  db.feeReminders ??= []
  db.feeProofs ??= []
  db.feePayTo ??= {
    pay_to_method: 'Online payment', pay_to_name: 'Sample account', pay_to_account: '0000 000 0000', qr_image_url: null,
    instructions: 'This is a demo. Do not send real money.', updated_at: null,
  }
  return { bills: db.feeBills, payments: db.feePayments, reminders: db.feeReminders }
}

function requireFeeAdmin(db: DemoDB) {
  const clubId = activeClubId(db)
  if (!clubId || clubRoleFor(db, db.sessionUserId, clubId) !== 'admin') {
    throw new Error('Only this club’s admins can see or pay its platform fee')
  }
  return clubId
}

function notifyAdmins(db: DemoDB, clubId: string, title: string, body: string) {
  for (const role of db.clubRoles) {
    if (role.club_id !== clubId || role.role !== 'admin' || !role.is_active) continue
    db.notifications.unshift({
      id: uid('n'), club_id: clubId, venue_id: null, user_id: role.user_id, title, body, read: false, created_at: todayISO(),
    })
  }
}

/** Online booking fee lines (charge type 'booking') with a fee above zero. */
function onlineFeeLines(db: DemoDB) {
  const bookingTx = new Set(db.transactions.filter((tx) => tx.type === 'booking').map((tx) => tx.id))
  return db.commissions.filter((line) => line.commission_amount > 0 && bookingTx.has(line.transaction_id))
}

/** Mirrors private.run_platform_fee_billing. The demo bills every finished week it has. */
export function runFeeBilling(db: DemoDB, clubId: string | null, now = Date.now()) {
  const { bills, reminders } = tables(db)
  const thisWeek = feeWeekStart(now)
  const today = phDate(now)
  const groups = new Map<string, { club_id: string; week_start: string; amount: number; count: number }>()
  for (const line of onlineFeeLines(db)) {
    if (clubId && line.club_id !== clubId) continue
    const week = feeWeekStart(Date.parse(line.created_at))
    if (week >= thisWeek) continue
    const key = `${line.club_id}/${week}`
    const group = groups.get(key) ?? { club_id: line.club_id, week_start: week, amount: 0, count: 0 }
    group.amount = round2(group.amount + line.commission_amount)
    group.count += 1
    groups.set(key, group)
  }
  for (const group of groups.values()) {
    if (bills.some((bill) => bill.club_id === group.club_id && bill.week_start === group.week_start)) continue
    bills.push({
      id: uid('feebill'), club_id: group.club_id, week_start: group.week_start, amount: group.amount,
      booking_count: group.count, status: 'unpaid', is_closed: false, closed_at: null, close_reason: null,
      overdue_notified: false, created_at: todayISO(),
    })
    notifyAdmins(db, group.club_id, 'Your weekly platform fee is ready',
      `Platform fee for ${weekLabel(group.week_start)}: ${peso(group.amount)}, due Saturday. Open Platform fee in your admin menu to pay it.`)
  }
  for (const bill of bills) {
    if (clubId && bill.club_id !== clubId) continue
    if (bill.status === 'unpaid' && !bill.is_closed && addDays(bill.week_start, 12) < today && !bill.overdue_notified) {
      bill.overdue_notified = true
      notifyAdmins(db, bill.club_id, 'Oops! Your platform fee is overdue',
        `The platform fee for ${weekLabel(bill.week_start)} (${peso(bill.amount)}) was due on Saturday. Please pay it as soon as you can, or tell Brinely if there is a delay.`)
    }
  }
  const phNow = new Date(now + PH_OFFSET_MS)
  for (const reminder of reminders) {
    if (clubId && reminder.club_id !== clubId) continue
    if (reminder.last_sent_week === thisWeek) continue
    const due = Date.parse(`${addDays(thisWeek, reminder.weekday - 1)}T00:00:00Z`) + reminder.hour * 3600000
    if (due > phNow.getTime()) continue
    if (!bills.some((bill) => bill.club_id === reminder.club_id && bill.status === 'unpaid' && !bill.is_closed)) continue
    reminder.last_sent_week = thisWeek
    notifyAdmins(db, reminder.club_id, 'Reminder: pay your platform fee',
      `${reminder.note ? `${reminder.note} · ` : ''}You have an unpaid platform fee bill. It is due on Saturday.`)
  }
}

function billView(db: DemoDB, bill: DemoFeeBill, now = Date.now()): PlatformFeeBill {
  const payment = (db.feePayments ?? []).filter((row) => row.bill_id === bill.id)
    .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at))[0]
  const dueOn = addDays(bill.week_start, 12)
  return {
    id: bill.id,
    week_start: bill.week_start,
    week_end: addDays(bill.week_start, 6),
    due_on: dueOn,
    amount: bill.amount,
    booking_count: bill.booking_count,
    status: bill.status,
    is_closed: bill.is_closed,
    closed_at: bill.closed_at,
    close_reason: bill.close_reason,
    is_overdue: bill.status === 'unpaid' && !bill.is_closed && dueOn < phDate(now),
    payment_id: payment?.id ?? null,
    payment_status: payment?.status ?? null,
    payment_reference: payment?.reference ?? null,
    payment_submitted_at: payment?.submitted_at ?? null,
    payment_decision_reason: payment?.decision_reason ?? null,
  }
}

function checkReason(reason: string) {
  const text = reason.trim()
  if (text.length < 3 || text.length > 300) throw new Error('Give a reason of 3 to 300 characters')
  return text
}

function findBill(db: DemoDB, billId: string) {
  const bill = tables(db).bills.find((row) => row.id === billId)
  if (!bill) throw new Error('Bill not found')
  return bill
}

/** The superadmin sees every club (null); a club admin only the active one. */
function feeReaderClub(db: DemoDB) {
  return db.platformRoles.some((row) => row.user_id === db.sessionUserId) ? null : requireFeeAdmin(db)
}

export const platformFeeOperations = {
  feePayTo(): PlatformFeePayTo {
    const db = load()
    feeReaderClub(db)
    tables(db)
    return { ...db.feePayTo! }
  },

  feeQr(): PlatformFeeQr | null {
    const db = load()
    feeReaderClub(db)
    return db.feeQr === undefined ? SAMPLE_FEE_QR : db.feeQr
  },

  feeProofIds(): string[] {
    const db = load()
    const clubId = feeReaderClub(db)
    return (db.feeProofs ?? []).filter((row) => !clubId || row.club_id === clubId).map((row) => row.payment_id)
  },

  feeProof(paymentId: string): FeePicture | null {
    const db = load()
    const clubId = feeReaderClub(db)
    const row = (db.feeProofs ?? []).find((proof) => proof.payment_id === paymentId && (!clubId || proof.club_id === clubId))
    return row ? { mime_type: row.mime_type, image_base64: row.image_base64 } : null
  },

  adminFeeBills(): PlatformFeeBill[] {
    const db = load()
    const clubId = requireFeeAdmin(db)
    runFeeBilling(db, clubId)
    saveFees(db)
    return tables(db).bills.filter((bill) => bill.club_id === clubId)
      .sort((a, b) => b.week_start.localeCompare(a.week_start))
      .map((bill) => billView(db, bill))
  },

  adminFeeCurrentWeek(now = Date.now()): PlatformFeeWeek {
    const db = load()
    const clubId = requireFeeAdmin(db)
    const week = feeWeekStart(now)
    const lines = onlineFeeLines(db).filter((line) => line.club_id === clubId && feeWeekStart(Date.parse(line.created_at)) === week)
    return {
      week_start: week, week_end: addDays(week, 6), due_on: addDays(week, 12),
      amount: round2(lines.reduce((sum, line) => sum + line.commission_amount, 0)), booking_count: lines.length,
    }
  },

  submitFeePayment(billId: string, reference: string, note?: string | null, proofBase64?: string | null): string {
    const db = load()
    const clubId = requireFeeAdmin(db)
    const bill = tables(db).bills.find((row) => row.id === billId && row.club_id === clubId)
    if (!bill) throw new Error('Bill not found')
    if (bill.is_closed) throw new Error('This week is closed. Nothing more can be paid on it.')
    if (bill.status !== 'unpaid') throw new Error('A payment for this week is already waiting for Brinely to check it.')
    const ref = reference.trim()
    if (!REFERENCE.test(ref)) throw new Error('Enter the payment reference number (4 to 60 letters or numbers)')
    const text = note?.trim() || null
    if (text && text.length > 300) throw new Error('Keep the note to 300 characters')
    if (db.feePayments!.some((row) => (row.status === 'pending' || row.status === 'approved') && sameReference(row.reference, ref))) {
      throw Object.assign(new Error('This reference number was already used for another payment. Check it and try again.'), { code: '23505' })
    }
    const id = uid('feepay')
    if (proofBase64) {
      const picture = checkPicture(proofBase64, FEE_PROOF_MAX_BYTES, 'The screenshot is too large')
      db.feeProofs!.push({ payment_id: id, club_id: clubId, ...picture })
    }
    db.feePayments!.push({
      id, bill_id: bill.id, club_id: clubId, amount: bill.amount, reference: ref, note: text,
      submitted_at: todayISO(), status: 'pending', decision_reason: null,
    })
    bill.status = 'payment_sent'
    saveFees(db)
    return id
  },

  feeReminder(): PlatformFeeReminder | null {
    const db = load()
    const clubId = requireFeeAdmin(db)
    const row = tables(db).reminders.find((reminder) => reminder.club_id === clubId)
    return row ? { weekday: row.weekday, hour: row.hour, note: row.note } : null
  },

  setFeeReminder(weekday: number | null, hour: number, note?: string | null) {
    const db = load()
    const clubId = requireFeeAdmin(db)
    const { reminders } = tables(db)
    const index = reminders.findIndex((row) => row.club_id === clubId)
    if (weekday === null) {
      if (index >= 0) reminders.splice(index, 1)
      saveFees(db)
      return
    }
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 6) throw new Error('Pick a day from Monday to Saturday (bills are due on Saturday)')
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('Pick an hour from 0 to 23')
    const text = note?.trim() || null
    if (text && text.length > 200) throw new Error('Keep the note to 200 characters')
    const row: DemoFeeReminder = { club_id: clubId, weekday, hour, note: text, last_sent_week: index >= 0 ? reminders[index].last_sent_week : null }
    if (index >= 0) reminders[index] = row
    else reminders.push(row)
    saveFees(db)
  },

  platformSetFeePayTo(input: PlatformFeePayToInput) {
    const db = load()
    const actor = requirePlatform(db)
    const clean = (value: string | null) => value?.trim() || null
    const qr = clean(input.qr_image_url)
    if (qr && !/^https:\/\//.test(qr)) throw new Error('The QR picture must be an https:// link')
    tables(db)
    const before = db.feePayTo!
    db.feePayTo = {
      pay_to_method: clean(input.pay_to_method), pay_to_name: clean(input.pay_to_name),
      // As in the database, the older link is ignored once a QR has been uploaded.
      pay_to_account: clean(input.pay_to_account), qr_image_url: db.feeQr === undefined ? qr : null, instructions: clean(input.instructions),
      updated_at: todayISO(),
    }
    audit(db, actor, 'platform_fee.pay_to', null, {
      method: db.feePayTo.pay_to_method, has_qr: db.feePayTo.qr_image_url !== null,
      old_name: before.pay_to_name, new_name: db.feePayTo.pay_to_name,
      old_account: before.pay_to_account, new_account: db.feePayTo.pay_to_account,
    })
    saveFees(db)
  },

  /** The database keeps old pictures; the demo keeps only the current one, to save browser storage. */
  platformSetFeeQr(base64: string | null) {
    const db = load()
    const actor = requirePlatform(db)
    const before = db.feeQr === undefined ? SAMPLE_FEE_QR : db.feeQr
    db.feeQr = base64 === null
      ? null
      : { id: uid('feeqr'), ...checkPicture(base64, FEE_QR_MAX_BYTES, 'The QR picture is too large (1 MB at most)'), updated_at: todayISO() }
    tables(db)
    db.feePayTo!.qr_image_url = null
    audit(db, actor, 'platform_fee.qr', null, { old_qr: before?.id ?? null, new_qr: db.feeQr?.id ?? null })
    saveFees(db)
  },

  platformFeeBills(status?: PlatformFeeBillStatus | null): PlatformFeeBillRow[] {
    const db = load()
    requirePlatform(db)
    runFeeBilling(db, null)
    saveFees(db)
    return tables(db).bills
      .filter((bill) => !status || bill.status === status)
      .map((bill): PlatformFeeBillRow => {
        const payment = db.feePayments!.filter((row) => row.bill_id === bill.id).sort((a, b) => b.submitted_at.localeCompare(a.submitted_at))[0]
        return {
          ...billView(db, bill), club_id: bill.club_id,
          club_name: db.clubs.find((club) => club.id === bill.club_id)?.name ?? 'Club', payment_note: payment?.note ?? null,
        }
      })
      .sort((a, b) => Number(b.status === 'payment_sent') - Number(a.status === 'payment_sent')
        || b.week_start.localeCompare(a.week_start) || a.club_name.localeCompare(b.club_name))
  },

  platformDecideFeePayment(paymentId: string, approve: boolean, reason?: string | null) {
    const db = load()
    const actor = requirePlatform(db)
    const payment = tables(db).payments.find((row) => row.id === paymentId)
    if (!payment) throw new Error('Payment not found')
    const bill = findBill(db, payment.bill_id)
    if (payment.status !== 'pending' || bill.is_closed) throw new Error('This payment was already decided')
    if (approve) {
      payment.status = 'approved'
      payment.decision_reason = reason?.trim() || null
      Object.assign(bill, { status: 'paid', is_closed: true, closed_at: todayISO(), close_reason: 'Paid' })
      audit(db, actor, 'platform_fee.payment_approved', bill.club_id, { bill_id: bill.id, payment_id: payment.id, amount: payment.amount })
      notifyAdmins(db, bill.club_id, 'Platform fee paid',
        `Brinely confirmed your payment of ${peso(payment.amount)} for ${weekLabel(bill.week_start)}. Thank you!`)
    } else {
      const text = checkReason(reason ?? '')
      payment.status = 'rejected'
      payment.decision_reason = text
      bill.status = 'unpaid'
      audit(db, actor, 'platform_fee.payment_rejected', bill.club_id, { bill_id: bill.id, payment_id: payment.id, reason: text })
      notifyAdmins(db, bill.club_id, 'Oops! Platform fee payment not approved',
        `Brinely could not confirm your payment for ${weekLabel(bill.week_start)}: ${text}. Please check it and send the reference again.`)
    }
    saveFees(db)
  },

  platformCloseFeeWeek(billId: string, reason: string) {
    const db = load()
    const actor = requirePlatform(db)
    const text = checkReason(reason)
    const bill = findBill(db, billId)
    if (bill.is_closed) throw new Error('This week is already closed')
    for (const payment of db.feePayments!) {
      if (payment.bill_id === bill.id && payment.status === 'pending') Object.assign(payment, { status: 'voided', decision_reason: text })
    }
    const from = bill.status
    Object.assign(bill, { status: 'waived', is_closed: true, closed_at: todayISO(), close_reason: text })
    audit(db, actor, 'platform_fee.week_closed', bill.club_id, { bill_id: bill.id, from, reason: text })
    saveFees(db)
  },

  platformReopenFeeWeek(billId: string, reason: string) {
    const db = load()
    const actor = requirePlatform(db)
    const text = checkReason(reason)
    const bill = findBill(db, billId)
    if (!bill.is_closed) throw new Error('This week is already open')
    for (const payment of db.feePayments!) {
      if (payment.bill_id === bill.id && payment.status === 'approved') Object.assign(payment, { status: 'voided', decision_reason: `Week reopened: ${text}` })
    }
    const from = bill.status
    Object.assign(bill, { status: 'unpaid', is_closed: false, closed_at: null, close_reason: null, overdue_notified: false })
    audit(db, actor, 'platform_fee.week_reopened', bill.club_id, { bill_id: bill.id, from, reason: text })
    saveFees(db)
  },
}
