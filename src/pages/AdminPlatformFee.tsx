import { useCallback, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { BellRing, CalendarClock, Info, Landmark, ReceiptText } from 'lucide-react'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { BackButton } from '../components/BackButton'
import { BillLoadNotice, PayToLoadNotice } from '../components/FeeLoadNotice'
import { Section } from '../components/dashboard'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { platformFeeApi } from '../lib/platformFeeApi'
import { errorText, useFeeLoad, type FeeLoad } from '../lib/useFeeLoad'
import { useModalDialog } from '../lib/useModalDialog'
import type { Notification, PlatformFeeBill, PlatformFeePayTo, PlatformFeeReminder } from '../types'
import { PLATFORM_FEE_STATUS_LABEL, WEEKDAY_LABEL, feeDueLabel, feeWeekLabel, fmtDateTime, hourLabel, peso } from '../types'

type Notice = { tone: 'ok' | 'error'; text: string } | null

const statusStyle: Record<PlatformFeeBill['status'], string> = {
  unpaid: 'pill-warn',
  payment_sent: 'pill-brand',
  paid: 'pill-ok',
  waived: 'pill-muted',
}

/** Notices about the platform fee, from the admin's own in-app messages. */
function isFeeNotice(notification: Pick<Notification, 'title'>) {
  return /platform fee/i.test(notification.title)
}

/**
 * The club admin's Platform fee page: each week's bill (online bookings only, due Saturday),
 * Brinely's payment details and QR (a short notice until they are set up), sending the
 * payment reference, the reminder day and time, and recent notices.
 */
export function AdminPlatformFee() {
  const navigate = useNavigate()
  const { activeClub, user } = useAuth()
  const [refreshKey, setRefreshKey] = useState(0)
  const billLoad = useFeeLoad(platformFeeApi.bills, refreshKey)
  const payTo = useFeeLoad(platformFeeApi.payTo, refreshKey)
  const { data: week, error: weekError } = useFeeLoad(platformFeeApi.currentWeek, refreshKey)
  const { data: reminder } = useFeeLoad(platformFeeApi.reminder, refreshKey)
  const userId = user?.id
  const readNotices = useCallback(async () => {
    const messages = userId ? await api.notifications(userId) : []
    return messages.filter(isFeeNotice).slice(0, 5)
  }, [userId])
  const { data: notices = [] } = useFeeLoad(readNotices, refreshKey)
  const [notice, setNotice] = useState<Notice>(null)
  const [paying, setPaying] = useState<PlatformFeeBill | null>(null)

  const bills = billLoad.data
  const owed = bills?.filter((bill) => bill.status === 'unpaid' && !bill.is_closed) ?? []
  const owedTotal = owed.reduce((sum, bill) => sum + bill.amount, 0)

  return (
    <AppShell role="admin">
      <AppHeader
        title="Platform fee"
        subtitle={activeClub?.name}
        left={
          <span className="md:hidden">
            <BackButton onClick={() => navigate('/admin')} />
          </span>
        }
        right={<SignOutButton />}
      />
      <main className="safe-bottom app-content-rail space-y-4 px-4 pt-4">
        {notice ? (
          <p
            role={notice.tone === 'error' ? 'alert' : 'status'}
            className={`rounded-2xl p-4 text-base font-semibold ${notice.tone === 'error' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'}`}
          >
            {notice.text}
          </p>
        ) : null}

        <BillLoadNotice load={billLoad} label="Loading the platform fee…" />
        {bills ? (
          <>
            <section aria-labelledby="fee-owed" className="card px-[14px] py-[12px] sm:px-[18px]">
              <h2 id="fee-owed" className="text-body font-semibold text-slate-600">To pay now</h2>
              <p className="whitespace-nowrap text-heading-2 font-bold tabular-nums text-ink">{peso(owedTotal)}</p>
              <p className="text-body text-slate-600">
                {owed.length === 0
                  ? 'Nothing to pay right now.'
                  : `${owed.length} unpaid ${owed.length === 1 ? 'week' : 'weeks'}. Bills are due every Saturday.`}
              </p>
              {week && !weekError ? (
                <p className="mt-1 text-body text-muted">
                  This week so far ({feeWeekLabel(week.week_start, week.week_end)}): {peso(week.amount)} from{' '}
                  {week.booking_count} online {week.booking_count === 1 ? 'booking' : 'bookings'}. Billed after Sunday, due{' '}
                  {feeDueLabel(week.due_on)}.
                </p>
              ) : null}
              <p className="mt-1 text-body text-muted">
                The platform fee covers online bookings only. Desk walk-ins carry no fee.
              </p>
            </section>

            <Section title="Weekly bills" icon={ReceiptText} description="Each week runs Monday to Sunday and is due the Saturday after.">
              {bills.length === 0 ? (
                <p className="text-body text-slate-600">No bills yet. The first one appears after a week with online bookings ends.</p>
              ) : (
                <ul className="-my-[12px] divide-y divide-line">
                  {bills.map((bill) => (
                    <li key={bill.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-[12px]">
                      <div className="min-w-0 flex-1 basis-60">
                        <p className="text-subtitle font-semibold text-ink">{feeWeekLabel(bill.week_start, bill.week_end)}</p>
                        <p className="text-body text-muted">
                          {bill.booking_count} online {bill.booking_count === 1 ? 'booking' : 'bookings'} · due {feeDueLabel(bill.due_on)}
                        </p>
                        <p className="mt-1 flex flex-wrap items-center gap-2">
                          <span className={`pill ${statusStyle[bill.status]}`}>
                            {PLATFORM_FEE_STATUS_LABEL[bill.status]}
                          </span>
                          <span className="pill pill-muted">
                            {bill.is_closed ? 'Closed' : 'Open'}
                          </span>
                          {bill.is_overdue ? (
                            <span className="pill bg-red-100 text-red-900">Overdue</span>
                          ) : null}
                        </p>
                        {bill.payment_status === 'rejected' && bill.status === 'unpaid' ? (
                          <p className="mt-1 text-body font-semibold text-red-800">Not approved: {bill.payment_decision_reason}</p>
                        ) : null}
                        {bill.status === 'payment_sent' && bill.payment_reference ? (
                          <p className="mt-1 text-body wrap-anywhere text-muted">Reference {bill.payment_reference} sent. Brinely will check it.</p>
                        ) : null}
                        {bill.status === 'waived' && bill.close_reason ? (
                          <p className="mt-1 text-body text-muted">{bill.close_reason}</p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <p className="whitespace-nowrap text-title font-bold tabular-nums text-ink">{peso(bill.amount)}</p>
                        {bill.status === 'unpaid' && !bill.is_closed ? (
                          <button type="button" className="btn-primary" onClick={() => setPaying(bill)}>
                            Pay this week
                          </button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </>
        ) : null}

        {payTo.loading || payTo.error ? <PayToLoadNotice load={payTo} /> : <PayToCard payTo={payTo.data ?? null} nothingOwed={bills !== undefined && owed.length === 0} />}

        {reminder !== undefined ? (
          <ReminderCard
            reminder={reminder}
            onSave={async (weekday, hour, note) => {
              setNotice(null)
              try {
                await platformFeeApi.setReminder(weekday, hour, note)
                setNotice({ tone: 'ok', text: weekday === null ? 'Reminder turned off.' : 'Reminder saved.' })
                setRefreshKey((key) => key + 1)
              } catch (error) {
                setNotice({ tone: 'error', text: errorText(error, 'The reminder was not saved.') })
              }
            }}
          />
        ) : null}

        {notices.length ? (
          <Section title="Recent notices" icon={BellRing} description="We also email these to the club's admins.">
            <ul className="-my-2 divide-y divide-line">
              {notices.map((item) => (
                <li key={item.id} className="py-2">
                  <p className="text-body font-semibold text-ink">{item.title}</p>
                  <p className="text-body text-slate-600">{item.body}</p>
                  <p className="text-body text-muted">{fmtDateTime(item.created_at)}</p>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
      </main>

      {paying ? (
        <PayDialog
          bill={paying}
          payTo={payTo}
          onClose={() => setPaying(null)}
          onSubmit={async (reference, note) => {
            try {
              await platformFeeApi.submitPayment(paying.id, reference, note)
              setPaying(null)
              setNotice({ tone: 'ok', text: 'Payment reference sent. Brinely will check it and mark the week Paid.' })
              setRefreshKey((key) => key + 1)
              return null
            } catch (error) {
              return errorText(error, 'The payment reference was not sent.')
            }
          }}
        />
      ) : null}
    </AppShell>
  )
}

function payToReady(payTo: PlatformFeePayTo | null) {
  return Boolean(payTo && (payTo.pay_to_account || payTo.qr_image_url))
}

/**
 * Brinely's account and QR. A short notice stands in for them while the account is not set up, and
 * while nothing is owed they wait behind one row. With a bill to pay, the QR shows at scanning size.
 */
function PayToCard({ payTo, nothingOwed }: { payTo: PlatformFeePayTo | null; nothingOwed: boolean }) {
  if (!payToReady(payTo)) {
    return (
      <section aria-label="Pay Brinely" className="card flex items-center gap-3 px-[14px] py-[12px] text-body text-slate-700 sm:px-[18px]">
        <Info size={20} className="shrink-0 text-brand-700" aria-hidden />
        <p>Brinely's payment account is being set up. You can still see your bills here; we will let you know when you can pay.</p>
      </section>
    )
  }
  if (nothingOwed) {
    return (
      <section aria-label="Pay Brinely" className="card px-[14px] sm:px-[18px]">
        <details>
          <summary className="disclosure-summary text-body font-semibold text-ink">Nothing to pay. See how to pay Brinely</summary>
          <PayToDetails payTo={payTo!} />
        </details>
      </section>
    )
  }
  return (
    <Section title="Pay Brinely" icon={Landmark} description="Send the exact bill amount, then enter the reference number.">
      <PayToDetails payTo={payTo!} />
    </Section>
  )
}

function PayToDetails({ payTo }: { payTo: PlatformFeePayTo }) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
      {payTo.qr_image_url ? (
        <img src={payTo.qr_image_url} alt={`Brinely's ${payTo.pay_to_method ?? 'payment'} QR code`} className="size-52 shrink-0 rounded-xl border border-line bg-white object-contain max-sm:self-center" />
      ) : null}
      <div className="min-w-0 space-y-1 text-subtitle wrap-anywhere">
        {payTo.pay_to_method ? <p><span className="text-muted">Pay with: </span><b>{payTo.pay_to_method}</b></p> : null}
        {payTo.pay_to_name ? <p><span className="text-muted">Account name: </span><b>{payTo.pay_to_name}</b></p> : null}
        {payTo.pay_to_account ? <p><span className="text-muted">Account number: </span><b className="tabular-nums">{payTo.pay_to_account}</b></p> : null}
        {payTo.instructions ? <p className="text-body text-slate-600">{payTo.instructions}</p> : null}
      </div>
    </div>
  )
}

function ReminderCard({
  reminder,
  onSave,
}: {
  reminder: PlatformFeeReminder | null
  onSave: (weekday: number | null, hour: number, note: string) => Promise<void>
}) {
  const [weekday, setWeekday] = useState(String(reminder?.weekday ?? ''))
  const [hour, setHour] = useState(String(reminder?.hour ?? 9))
  const [note, setNote] = useState(reminder?.note ?? '')
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    await onSave(weekday ? Number(weekday) : null, Number(hour), note)
    setSaving(false)
  }

  return (
    <Section title="My payment reminder" icon={CalendarClock} description="Pick when we should remind you each week while a bill is unpaid. We tell you in the app and by email.">
      <form className="form-panel form-grid" onSubmit={submit}>
        <label className="label">
          Day
          <select className="input mt-1" value={weekday} onChange={(event) => setWeekday(event.target.value)}>
            <option value="">No reminder</option>
            {[1, 2, 3, 4, 5, 6].map((day) => (
              <option key={day} value={day}>{WEEKDAY_LABEL[day]}</option>
            ))}
          </select>
        </label>
        <label className="label">
          Time (Philippine time)
          <select className="input mt-1" value={hour} onChange={(event) => setHour(event.target.value)} disabled={!weekday}>
            {Array.from({ length: 24 }, (_, value) => (
              <option key={value} value={value}>{hourLabel(value)}</option>
            ))}
          </select>
        </label>
        <label className="label col-span-full">
          Note to yourself (optional)
          <input className="input mt-1" value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} disabled={!weekday} placeholder="Ask Ana about the online payment" />
        </label>
        <div className="col-span-full">
          <button type="submit" className="btn-secondary max-sm:w-full" disabled={saving} aria-busy={saving}>
            Save reminder
          </button>
        </div>
      </form>
    </Section>
  )
}

function PayDialog({
  bill,
  payTo,
  onClose,
  onSubmit,
}: {
  bill: PlatformFeeBill
  payTo: FeeLoad<PlatformFeePayTo>
  onClose: () => void
  onSubmit: (reference: string, note: string) => Promise<string | null>
}) {
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const dialogRef = useRef<HTMLFormElement>(null)
  const firstField = useRef<HTMLInputElement>(null)
  useModalDialog(true, { dialogRef, initialFocusRef: firstField, onEscape: onClose, lockScroll: true })

  async function submit(event: FormEvent) {
    event.preventDefault()
    setSending(true)
    setError(await onSubmit(reference, note))
    setSending(false)
  }

  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-end bg-slate-900/40 sm:place-items-center" role="presentation" onClick={onClose}>
      <form
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pay-fee-title"
        className="w-full max-w-md space-y-4 rounded-t-3xl bg-white p-5 sm:rounded-3xl"
        onClick={(event) => event.stopPropagation()}
        onSubmit={submit}
      >
        <div>
          <h2 id="pay-fee-title" className="text-subtitle font-bold text-ink">Pay {peso(bill.amount)}</h2>
          <p className="text-body text-slate-600">For {feeWeekLabel(bill.week_start, bill.week_end)}, due {feeDueLabel(bill.due_on)}.</p>
        </div>
        {payTo.loading || payTo.error ? <PayToLoadNotice load={payTo} /> : payToReady(payTo.data ?? null) ? null : (
          <p className="rounded-2xl bg-amber-50 p-3 text-body text-amber-900">
            Brinely's payment account is not set up yet. Only send a reference if Brinely told you where to pay.
          </p>
        )}
        <label className="label">
          Payment reference number
          <input className="input mt-1" value={reference} onChange={(event) => setReference(event.target.value)} autoComplete="off" required minLength={4} maxLength={60} ref={firstField} />
        </label>
        <label className="label">
          Note (optional)
          <input className="input mt-1" value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
        </label>
        {error ? <p role="alert" className="rounded-2xl bg-red-50 p-3 text-body font-semibold text-red-800">{error}</p> : null}
        <div className="action-row">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary max-sm:w-full" disabled={sending} aria-busy={sending}>Send reference</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
