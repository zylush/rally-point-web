import { useCallback, useState, type FormEvent } from 'react'
import { Landmark, ReceiptText } from 'lucide-react'
import { BillLoadNotice, PayToLoadNotice } from '../components/FeeLoadNotice'
import { Section } from '../components/dashboard'
import { platformFeeApi } from '../lib/platformFeeApi'
import { errorText, useFeeLoad } from '../lib/useFeeLoad'
import type { PlatformFeeBillStatus, PlatformFeePayToInput } from '../types'
import { PLATFORM_FEE_STATUS_LABEL, feeDueLabel, feeWeekLabel, fmtDateTime, peso } from '../types'

type Notice = { tone: 'ok' | 'error'; text: string } | null
type Filter = PlatformFeeBillStatus | ''

const filters: { value: Filter; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'payment_sent', label: 'Payment sent' },
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'paid', label: 'Paid' },
  { value: 'waived', label: 'Closed, nothing owed' },
]

async function readPaymentDetails(): Promise<PlatformFeePayToInput> {
  const details = await platformFeeApi.payTo()
  return {
    pay_to_method: details?.pay_to_method ?? '', pay_to_name: details?.pay_to_name ?? '',
    pay_to_account: details?.pay_to_account ?? '', qr_image_url: details?.qr_image_url ?? '', instructions: details?.instructions ?? '',
  }
}

/**
 * The superadmin's weekly platform fee bills: Brinely's pay-to details and QR, payments to
 * approve or reject, and closing or reopening a week. Every action is audited in the database.
 */
export function SuperadminFeeBills({ refreshKey = 0 }: { refreshKey?: number }) {
  const details = useFeeLoad(readPaymentDetails)
  const [draft, setDraft] = useState<PlatformFeePayToInput | null>(null)
  const payTo = draft ?? details.data
  const [filter, setFilter] = useState<Filter>('')
  const readBills = useCallback(() => platformFeeApi.allBills(filter || null), [filter])
  const billLoad = useFeeLoad(readBills, refreshKey)
  const rows = billLoad.data
  const [notice, setNotice] = useState<Notice>(null)

  async function run(action: () => Promise<void>, success: string) {
    setNotice(null)
    try {
      await action()
      setNotice({ tone: 'ok', text: success })
      billLoad.retry()
    } catch (error) {
      setNotice({ tone: 'error', text: errorText(error, 'That did not work. Please try again.') })
    }
  }

  function askReason(question: string) {
    const answer = window.prompt(question)
    return answer === null ? null : answer.trim()
  }

  async function savePayTo(event: FormEvent) {
    event.preventDefault()
    if (!details.data || !payTo) return
    await run(() => platformFeeApi.setPayTo(payTo), 'Brinely’s payment details saved.')
  }

  const waiting = rows?.filter((row) => row.status === 'payment_sent').length

  return (
    <div className="space-y-4">
      {notice ? (
        <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`rounded-2xl p-4 text-base font-semibold ${notice.tone === 'error' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'}`}>
          {notice.text}
        </p>
      ) : null}

      <Section title="Brinely's payment details" icon={Landmark} description="Club admins see these on their Platform fee page. Leave the QR empty until the client sends it.">
        <PayToLoadNotice load={details} />
        <form className="grid gap-3 px-4 py-4 sm:grid-cols-2 sm:px-5" onSubmit={savePayTo}>
          {([
            ['pay_to_method', 'Online payment method', 60],
            ['pay_to_name', 'Account name', 120],
            ['pay_to_account', 'Account number', 80],
            ['qr_image_url', 'QR picture link (https://)', 2048],
          ] as const).map(([key, label, max]) => (
            <label key={key} className="label">
              {label}
              <input className="input mt-1" disabled={!details.data} value={payTo?.[key] ?? ''} maxLength={max} onChange={(event) => payTo && setDraft({ ...payTo, [key]: event.target.value })} />
            </label>
          ))}
          <label className="label sm:col-span-2">
            Instructions (optional)
            <input className="input mt-1" disabled={!details.data} value={payTo?.instructions ?? ''} maxLength={500} onChange={(event) => payTo && setDraft({ ...payTo, instructions: event.target.value })} />
          </label>
          <div className="sm:col-span-2">
            <button type="submit" className="btn-secondary min-h-12" disabled={!details.data}>Save payment details</button>
          </div>
        </form>
      </Section>

      <Section
        title="Weekly bills"
        icon={ReceiptText}
        description={waiting ? `${waiting} ${waiting === 1 ? 'payment waits' : 'payments wait'} for you to check.` : 'Online bookings only. Weeks run Monday to Sunday and are due the Saturday after.'}
        actions={
          <label className="label flex items-center gap-2">
            <span className="sr-only">Show</span>
            <select className="input" value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>
              {filters.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        }
      >
        <BillLoadNotice load={billLoad} label="Loading the fee bills…" />
        {!rows ? null : rows.length === 0 ? (
          <p className="px-4 py-4 text-body text-slate-600 sm:px-5">No bills here yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((row) => (
              <li key={row.id} className="space-y-2 px-4 py-4 sm:px-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-body font-semibold text-ink">{row.club_name}</p>
                    <p className="text-caption text-muted">
                      {feeWeekLabel(row.week_start, row.week_end)} · {row.booking_count} online {row.booking_count === 1 ? 'booking' : 'bookings'} · due {feeDueLabel(row.due_on)}
                    </p>
                  </div>
                  <p className="text-subtitle font-bold tabular-nums text-ink">{peso(row.amount)}</p>
                </div>
                <p className="flex flex-wrap gap-2 text-caption font-semibold">
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-800">{PLATFORM_FEE_STATUS_LABEL[row.status]}</span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-800">{row.is_closed ? 'Closed' : 'Open'}</span>
                  {row.is_overdue ? <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-red-800">Overdue</span> : null}
                </p>
                {row.payment_reference ? (
                  <p className="text-caption text-slate-600">
                    Reference <b>{row.payment_reference}</b>
                    {row.payment_submitted_at ? ` · sent ${fmtDateTime(row.payment_submitted_at)}` : ''}
                    {row.payment_note ? ` · “${row.payment_note}”` : ''}
                    {row.payment_status && row.payment_status !== 'pending' ? ` · ${row.payment_status}` : ''}
                    {row.payment_decision_reason ? `: ${row.payment_decision_reason}` : ''}
                  </p>
                ) : null}
                {row.close_reason && row.status === 'waived' ? <p className="text-caption text-slate-600">Closed: {row.close_reason}</p> : null}
                <div className="flex flex-wrap gap-2">
                  {row.status === 'payment_sent' && row.payment_id ? (
                    <>
                      <button type="button" className="btn-primary min-h-12" onClick={() => void run(() => platformFeeApi.decidePayment(row.payment_id!, true), `${row.club_name}: marked Paid.`)}>
                        Approve, mark Paid
                      </button>
                      <button
                        type="button"
                        className="btn-secondary min-h-12"
                        onClick={() => {
                          const reason = askReason('Why is this payment not approved? The club admins will see this.')
                          if (reason !== null) void run(() => platformFeeApi.decidePayment(row.payment_id!, false, reason), `${row.club_name}: payment not approved.`)
                        }}
                      >
                        Reject
                      </button>
                    </>
                  ) : null}
                  {row.is_closed ? (
                    <button
                      type="button"
                      className="btn-secondary min-h-12"
                      onClick={() => {
                        const reason = askReason('Why reopen this week? This is recorded in the audit log.')
                        if (reason !== null) void run(() => platformFeeApi.reopenWeek(row.id, reason), 'Week reopened.')
                      }}
                    >
                      Reopen week
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary min-h-12"
                      onClick={() => {
                        const reason = askReason('Close this week with nothing more owed? Give the reason (recorded in the audit log).')
                        if (reason !== null) void run(() => platformFeeApi.closeWeek(row.id, reason), 'Week closed. Nothing more is owed on it.')
                      }}
                    >
                      Close week, nothing owed
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}
