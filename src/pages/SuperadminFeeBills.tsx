import { useCallback, useRef, useState, type FormEvent } from 'react'
import { Landmark, ReceiptText } from 'lucide-react'
import { BillLoadNotice, PayToLoadNotice } from '../components/FeeLoadNotice'
import { FeeProof } from '../components/FeeProof'
import { FeeQrEditor } from '../components/FeeQrEditor'
import { Section } from '../components/dashboard'
import { platformFeeApi } from '../lib/platformFeeApi'
import { errorText, useFeeLoad } from '../lib/useFeeLoad'
import type { PlatformFeeBillRow, PlatformFeeBillStatus, PlatformFeePayToInput } from '../types'
import { PLATFORM_FEE_STATUS_LABEL, feeDueLabel, feeWeekLabel, fmtDateTime, peso } from '../types'

type Notice = { tone: 'ok' | 'error'; text: string } | null
type Filter = PlatformFeeBillStatus | ''

const statusPill: Record<PlatformFeeBillStatus, string> = { unpaid: 'pill-warn', payment_sent: 'pill-brand', paid: 'pill-ok', waived: 'pill-muted' }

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
    pay_to_account: details?.pay_to_account ?? '', qr_image_url: details?.qr_image_url ?? null, instructions: details?.instructions ?? '',
  }
}

const readEveryBill = () => platformFeeApi.allBills(null)
const readNothing = async (): Promise<PlatformFeeBillRow[]> => []

/**
 * The superadmin's weekly platform fee bills: payments to approve or reject, closing or
 * reopening a week, then Brinely's own pay-to details and QR. Every action is audited in the database.
 */
export function SuperadminFeeBills({ refreshKey = 0 }: { refreshKey?: number }) {
  const details = useFeeLoad(readPaymentDetails)
  const [draft, setDraft] = useState<PlatformFeePayToInput | null>(null)
  const payTo = draft ?? details.data
  // What the database holds: the loaded values, then whatever was last saved here.
  const [lastSaved, setLastSaved] = useState<PlatformFeePayToInput | null>(null)
  const saved = lastSaved ?? details.data
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const [filter, setFilter] = useState<Filter>('')
  // Read whatever the filter is, so the count of waiting payments never hides behind it.
  const everyBill = useFeeLoad(readEveryBill, refreshKey)
  const readFiltered = useCallback(() => platformFeeApi.allBills(filter || null), [filter])
  const filteredBills = useFeeLoad(filter ? readFiltered : readNothing, refreshKey)
  const billLoad = filter ? filteredBills : everyBill
  const rows = billLoad.data
  const qr = useFeeLoad(platformFeeApi.qr, refreshKey)
  const proofIds = useFeeLoad(platformFeeApi.proofIds, refreshKey)
  const [notice, setNotice] = useState<Notice>(null)

  async function run(action: () => Promise<void>, success: string) {
    setNotice(null)
    try {
      await action()
      setNotice({ tone: 'ok', text: success })
      everyBill.retry()
      filteredBills.retry()
      proofIds.retry()
      return true
    } catch (error) {
      setNotice({ tone: 'error', text: errorText(error, 'That did not work. Please try again.') })
      return false
    }
  }

  function askReason(question: string) {
    const answer = window.prompt(question)
    return answer === null ? null : answer.trim()
  }

  async function savePayTo(event: FormEvent) {
    event.preventDefault()
    if (!details.data || !payTo) return
    await run(async () => {
      // Another tab may have uploaded a QR since this page loaded, which clears the older link.
      const { qr_image_url } = await platformFeeApi.payTo()
      const input = { ...payTo, qr_image_url }
      await platformFeeApi.setPayTo(input)
      setDraft((current) => current && { ...current, qr_image_url })
      setLastSaved(input)
    }, 'Brinely’s payment details saved.')
  }

  const notSetUp = Boolean(saved && !saved.pay_to_account && !saved.qr_image_url && qr.data === null)
  const unsaved = Boolean(draft && saved && (Object.keys(saved) as (keyof PlatformFeePayToInput)[]).some((key) => draft[key] !== saved[key]))

  // The database clears the older link whenever the QR is set or removed.
  function afterQrChange() {
    setDraft((current) => current && { ...current, qr_image_url: null })
    setLastSaved((current) => current && { ...current, qr_image_url: null })
    details.retry()
    qr.retry()
  }

  function changeFilter(next: Filter) {
    setFilter(next)
    everyBill.retry()
    proofIds.retry()
  }

  function openDetails() {
    if (!detailsRef.current) return
    detailsRef.current.open = true
    detailsRef.current.querySelector<HTMLInputElement>('input')?.focus()
  }

  const waiting = everyBill.data?.filter((row) => row.status === 'payment_sent').length

  return (
    <div className="space-y-4">
      {notice ? (
        <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`rounded-2xl p-4 text-base font-semibold ${notice.tone === 'error' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'}`}>
          {notice.text}
        </p>
      ) : null}

      {notSetUp ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl bg-amber-50 px-4 py-2 text-body text-amber-950">
          <p className="min-w-0 flex-1 basis-60">Clubs cannot see where to pay yet. Add Brinely’s account or QR.</p>
          <button type="button" className="btn-compact" onClick={openDetails}>Set up payment</button>
        </div>
      ) : null}

      <Section
        title="Weekly bills"
        icon={ReceiptText}
        description={waiting ? `${waiting} ${waiting === 1 ? 'payment waits' : 'payments wait'} for you to check.` : 'Online bookings only. Weeks run Monday to Sunday and are due the Saturday after.'}
        actions={
          <label className="label flex items-center gap-2">
            <span className="sr-only">Show</span>
            <select className="input" value={filter} onChange={(event) => changeFilter(event.target.value as Filter)}>
              {filters.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        }
      >
        <BillLoadNotice load={billLoad} label="Loading the fee bills…" />
        {!rows ? null : rows.length === 0 ? (
          <p className="text-body text-slate-600">No bills here yet.</p>
        ) : (
          <ul className="-my-[12px] divide-y divide-line">
            {rows.map((row) => (
              <li key={row.id} className="space-y-1.5 py-[12px]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-subtitle font-semibold text-ink">{row.club_name}</p>
                    <p className="text-body text-muted">
                      {feeWeekLabel(row.week_start, row.week_end)} · {row.booking_count} online {row.booking_count === 1 ? 'booking' : 'bookings'} · due {feeDueLabel(row.due_on)}
                    </p>
                  </div>
                  <p className="whitespace-nowrap text-title font-bold tabular-nums text-ink">{peso(row.amount)}</p>
                </div>
                <p className="flex flex-wrap gap-2">
                  <span className={`pill ${statusPill[row.status]}`}>{PLATFORM_FEE_STATUS_LABEL[row.status]}</span>
                  <span className="pill pill-muted">{row.is_closed ? 'Closed' : 'Open'}</span>
                  {row.is_overdue ? <span className="pill bg-red-100 text-red-900">Overdue</span> : null}
                </p>
                {row.payment_reference ? (
                  <p className="text-body wrap-anywhere text-slate-600">
                    Reference <b>{row.payment_reference}</b>
                    {row.payment_submitted_at ? ` · sent ${fmtDateTime(row.payment_submitted_at)}` : ''}
                    {row.payment_note ? ` · “${row.payment_note}”` : ''}
                    {row.payment_status && row.payment_status !== 'pending' ? ` · ${row.payment_status}` : ''}
                    {row.payment_decision_reason ? `: ${row.payment_decision_reason}` : ''}
                  </p>
                ) : null}
                {row.close_reason && row.status === 'waived' ? <p className="text-body text-slate-600">Closed: {row.close_reason}</p> : null}
                <div className="action-row">
                  {row.status === 'payment_sent' && row.payment_id ? (
                    <>
                      <button type="button" className="btn-primary" onClick={() => void run(() => platformFeeApi.decidePayment(row.payment_id!, true), `${row.club_name}: marked Paid.`)}>
                        Approve, mark Paid
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          const reason = askReason('Why is this payment not approved? The club admins will see this.')
                          if (reason !== null) void run(() => platformFeeApi.decidePayment(row.payment_id!, false, reason), `${row.club_name}: payment not approved.`)
                        }}
                      >
                        Reject
                      </button>
                    </>
                  ) : null}
                  {row.payment_id ? (
                    <FeeProof
                      proofIds={proofIds}
                      paymentId={row.payment_id}
                      label="View proof"
                      forLabel={`${row.club_name}, ${feeWeekLabel(row.week_start, row.week_end)}`}
                      noneText={row.status === 'payment_sent' ? 'No screenshot sent' : undefined}
                    >
                      <p className="text-body wrap-anywhere text-slate-600">
                        {row.club_name} · <b>{peso(row.amount)}</b> · Reference <b>{row.payment_reference}</b>
                      </p>
                    </FeeProof>
                  ) : null}
                  {row.is_closed ? (
                    <button
                      type="button"
                      className="btn-compact"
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
                      className="btn-compact"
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

      <Section title="Brinely's payment details" icon={Landmark} description="Club admins see these on their Platform fee page.">
        {/* Outside the closed part, so a failed load is never hidden. */}
        <PayToLoadNotice load={details} />
        {saved && !notSetUp ? (
          <p className="text-body text-slate-700 wrap-anywhere">
            {[saved.pay_to_method, saved.pay_to_name, saved.pay_to_account].filter(Boolean).join(' · ') || 'QR picture only'}
            {qr.data === null && !saved.qr_image_url ? ' · No QR picture yet' : ''}
          </p>
        ) : null}
        <details ref={detailsRef}>
          <summary className="disclosure-summary text-body font-semibold text-brand-800">
            <span>{!saved ? 'Payment details' : notSetUp ? 'Set up payment details' : 'Change payment details'}</span>
            {unsaved ? <span className="pill pill-warn">Not saved yet</span> : null}
          </summary>
          {/* Always on the page, open or closed, so closing it never loses what was typed. */}
          <form className="form-panel form-grid" onSubmit={savePayTo}>
            {([
              ['pay_to_method', 'Online payment method', 60],
              ['pay_to_name', 'Account name', 120],
              ['pay_to_account', 'Account number', 80],
            ] as const).map(([key, label, max]) => (
              <label key={key} className="label mb-0">
                {label}
                <input className="input mt-1" disabled={!details.data} value={payTo?.[key] ?? ''} maxLength={max} onChange={(event) => payTo && setDraft({ ...payTo, [key]: event.target.value })} />
              </label>
            ))}
            <label className="label col-span-full mb-0">
              Instructions (optional)
              <input className="input mt-1" disabled={!details.data} value={payTo?.instructions ?? ''} maxLength={500} onChange={(event) => payTo && setDraft({ ...payTo, instructions: event.target.value })} />
            </label>
            <div className="col-span-full">
              <button type="submit" className="btn-primary max-sm:w-full" disabled={!details.data}>Save payment details</button>
            </div>
          </form>
          <FeeQrEditor qr={qr} hasOlderLink={Boolean(saved?.qr_image_url)} hasAccount={Boolean(saved?.pay_to_account)} onChanged={afterQrChange} />
        </details>
      </Section>
    </div>
  )
}
