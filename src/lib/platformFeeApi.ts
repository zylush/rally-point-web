import { demoStore } from './demoStore'
import { isDemoMode, supabase } from './supabase'
import { requireActiveClubId } from './clubContext'
import { feePictureType } from './feePictures'
import type {
  FeePicture, PlatformFeeBill, PlatformFeeBillRow, PlatformFeeBillStatus, PlatformFeePayTo, PlatformFeePayToInput,
  PlatformFeeQr, PlatformFeeReminder, PlatformFeeWeek,
} from '../types'

/*
 * Weekly platform fee bills (migration 20261211090000_platform_fee_weekly_bills.sql). Club
 * admins see and pay their own club's bills; the superadmin sets Brinely's pay-to details,
 * approves or rejects payments, and closes or reopens weeks. Every rule is checked in the
 * database; the demo branch mirrors it (src/lib/demo/platformFees.ts).
 */

const UNAVAILABLE = 'Platform fee bills are not available yet. Please try again later.'

/** A plain Error with the database's own words (they are written for people). */
export function feeError(error: unknown): Error {
  if (error instanceof Error) return error
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
  const text = typeof message === 'string' ? message.trim() : ''
  if (code === 'PGRST202' || code === '42883' || /could not find the function/i.test(text)) {
    return Object.assign(new Error(UNAVAILABLE), { code })
  }
  if (/failed to fetch|networkerror|load failed/i.test(text)) {
    return new Error('Could not reach bRineLy. Check your connection and try again.')
  }
  return Object.assign(new Error(text || 'Something went wrong. Please try again.'), typeof code === 'string' ? { code } : {})
}

const num = (value: unknown) => Number(value ?? 0)

function normalizeBill<T extends PlatformFeeBill>(row: T): T {
  return { ...row, amount: num(row.amount), booking_count: num(row.booking_count), is_overdue: Boolean(row.is_overdue), is_closed: Boolean(row.is_closed) }
}

async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase!.rpc(fn, args)
  if (error) throw feeError(error)
  return data as T
}

/** A picture as the database sent it, or null when it is not one the page can show. */
function normalizePicture<T extends FeePicture>(row: T | undefined): T | null {
  if (!row) return null
  // Postgres breaks base64 into lines.
  const image_base64 = row.image_base64.replace(/\s+/g, '')
  const mime_type = feePictureType(image_base64)
  if (!mime_type) throw new Error('This picture could not be opened.')
  return { ...row, image_base64, mime_type }
}

export const platformFeeApi = {
  /** Where to pay Brinely (empty until the superadmin sets it up). */
  async payTo(): Promise<PlatformFeePayTo> {
    if (isDemoMode) return demoStore.feePayTo()
    const rows = await call<PlatformFeePayTo[]>('get_platform_fee_pay_to')
    return rows?.[0] ?? { pay_to_method: null, pay_to_name: null, pay_to_account: null, qr_image_url: null, instructions: null, updated_at: null }
  },

  /** The uploaded QR; null when there is none. An older link may still be in payTo().qr_image_url. */
  async qr(): Promise<PlatformFeeQr | null> {
    if (isDemoMode) return demoStore.feeQr()
    return normalizePicture((await call<PlatformFeeQr[]>('platform_fee_qr'))?.[0])
  },

  /** The active club's bills, newest week first. */
  async bills(): Promise<PlatformFeeBill[]> {
    if (isDemoMode) return demoStore.adminFeeBills()
    return ((await call<PlatformFeeBill[]>('admin_platform_fee_bills')) ?? []).map(normalizeBill)
  },

  async currentWeek(): Promise<PlatformFeeWeek | null> {
    if (isDemoMode) return demoStore.adminFeeCurrentWeek()
    const row = ((await call<PlatformFeeWeek[]>('admin_platform_fee_current_week')) ?? [])[0]
    return row ? { ...row, amount: num(row.amount), booking_count: num(row.booking_count) } : null
  },

  /** With a screenshot, the payment and its picture are saved together or not at all. */
  async submitPayment(billId: string, reference: string, note?: string | null, proof?: FeePicture | null): Promise<string> {
    if (isDemoMode) return demoStore.submitFeePayment(billId, reference, note, proof?.image_base64)
    if (proof) {
      return call<string>('admin_submit_platform_fee_payment_with_proof', {
        p_bill_id: billId, p_reference: reference, p_note: note ?? null, p_proof_base64: proof.image_base64,
      })
    }
    return call<string>('admin_submit_platform_fee_payment', { p_bill_id: billId, p_reference: reference, p_note: note ?? null })
  },

  /** Payments that came with a screenshot: every club's for the superadmin, otherwise the active club's. */
  async proofIds(): Promise<string[]> {
    if (isDemoMode) return demoStore.feeProofIds()
    return ((await call<{ payment_id: string }[]>('platform_fee_proof_ids')) ?? []).map((row) => row.payment_id)
  },

  async proof(paymentId: string): Promise<FeePicture | null> {
    if (isDemoMode) return demoStore.feeProof(paymentId)
    return normalizePicture((await call<FeePicture[]>('platform_fee_proof', { p_payment_id: paymentId }))?.[0])
  },

  async reminder(): Promise<PlatformFeeReminder | null> {
    if (isDemoMode) return demoStore.feeReminder()
    const { data, error } = await supabase!
      .from('platform_fee_reminders')
      .select('weekday, hour, note')
      .eq('club_id', requireActiveClubId())
    if (error) throw feeError(error)
    const row = (data ?? [])[0] as PlatformFeeReminder | undefined
    return row ? { weekday: num(row.weekday), hour: num(row.hour), note: row.note ?? null } : null
  },

  /** A null weekday turns the reminder off. */
  async setReminder(weekday: number | null, hour: number, note?: string | null): Promise<void> {
    if (isDemoMode) return demoStore.setFeeReminder(weekday, hour, note)
    await call('admin_set_platform_fee_reminder', { p_weekday: weekday, p_hour: hour, p_note: note ?? null })
  },

  // ---- Platform superadmin (audited in the database) ----

  async setPayTo(input: PlatformFeePayToInput): Promise<void> {
    if (isDemoMode) return demoStore.platformSetFeePayTo(input)
    await call('platform_set_fee_pay_to', {
      p_method: input.pay_to_method, p_name: input.pay_to_name, p_account: input.pay_to_account,
      p_qr_image_url: input.qr_image_url, p_instructions: input.instructions,
    })
  },

  /** Null removes the current QR. */
  async setQr(picture: FeePicture | null): Promise<void> {
    if (isDemoMode) return demoStore.platformSetFeeQr(picture?.image_base64 ?? null)
    await call('platform_set_fee_qr', { p_image_base64: picture?.image_base64 ?? null })
  },

  async allBills(status?: PlatformFeeBillStatus | null): Promise<PlatformFeeBillRow[]> {
    if (isDemoMode) return demoStore.platformFeeBills(status ?? null)
    return ((await call<PlatformFeeBillRow[]>('platform_fee_bills', { p_status: status ?? null })) ?? []).map(normalizeBill)
  },

  async decidePayment(paymentId: string, approve: boolean, reason?: string | null): Promise<void> {
    if (isDemoMode) return demoStore.platformDecideFeePayment(paymentId, approve, reason)
    await call('platform_decide_fee_payment', { p_payment_id: paymentId, p_approve: approve, p_reason: reason ?? null })
  },

  async closeWeek(billId: string, reason: string): Promise<void> {
    if (isDemoMode) return demoStore.platformCloseFeeWeek(billId, reason)
    await call('platform_close_fee_week', { p_bill_id: billId, p_reason: reason })
  },

  async reopenWeek(billId: string, reason: string): Promise<void> {
    if (isDemoMode) return demoStore.platformReopenFeeWeek(billId, reason)
    await call('platform_reopen_fee_week', { p_bill_id: billId, p_reason: reason })
  },
}
