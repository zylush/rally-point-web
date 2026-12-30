import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { BellRing, CalendarClock, Info, Landmark, ReceiptText } from 'lucide-react'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { BackButton } from '../components/BackButton'
import { BillLoadNotice, PayToLoadNotice, QrLoadNotice } from '../components/FeeLoadNotice'
import { PayToDetails } from '../components/FeePayTo'
import { FeeProof } from '../components/FeeProof'
import { Section } from '../components/dashboard'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { canSendWithoutProof, feePictureSrc, prepareFeeProof } from '../lib/feePictures'
import { platformFeeApi } from '../lib/platformFeeApi'
import { errorText, keepShown, useFeeLoad, type FeeLoad } from '../lib/useFeeLoad'
import { useModalDialog } from '../lib/useModalDialog'
import type { FeePicture, Notification, PlatformFeeBill, PlatformFeePayTo, PlatformFeeQr, PlatformFeeReminder } from '../types'
import { PLATFORM_FEE_STATUS_LABEL, WEEKDAY_LABEL, feeDueLabel, feeWeekLabel, fmtDate, fmtDateTime, hourLabel, peso } from '../types'
import { PickPhotos } from './AdminPhotos'

type Notice = { tone: 'ok' | 'error'; text: string; takeFocus?: boolean } | null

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
 * payment reference and an optional screenshot, the reminder day and time, and recent notices.
 */
export function AdminPlatformFee() {
  const navigate = useNavigate()
  const { activeClub, user } = useAuth()
  const [refreshKey, setRefreshKey] = useState(0)
  const billLoad = useFeeLoad(platformFeeApi.bills, refreshKey)
  const [returns, setReturns] = useState(0)
  // A new function is a new request to useFeeLoad, so the old answer is hidden until it arrives.
  const [readPayTo, setReadPayTo] = useState(() => platformFeeApi.payTo)
  const [readQr, setReadQr] = useState(() => platformFeeApi.qr)
  const payTo = keepShown(useFeeLoad(readPayTo, refreshKey + returns))
  const qr = keepShown(useFeeLoad(readQr, refreshKey + returns))
  const proofIds = useFeeLoad(platformFeeApi.proofIds, refreshKey)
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
  const noticeRef = useRef<HTMLParagraphElement>(null)
  // The "Pay this week" button is gone once the payment is sent, so focus moves to the result.
  useEffect(() => {
    if (notice?.takeFocus) noticeRef.current?.focus()
  }, [notice])

  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'visible') setReturns((count) => count + 1)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  // A page left open for days must not show an account or QR that has changed since.
  function openPay(bill: PlatformFeeBill) {
    setReadPayTo(() => () => platformFeeApi.payTo())
    setReadQr(() => () => platformFeeApi.qr())
    setNotice(null)
    setPaying(bill)
  }

  async function sendPayment(bill: PlatformFeeBill, reference: string, note: string, proof: FeePicture | null) {
    try {
      await platformFeeApi.submitPayment(bill.id, reference, note, proof)
    } catch (error) {
      // On a weak connection the payment can be saved while its answer is lost.
      const latest = (await platformFeeApi.bills().catch(() => [])).find((row) => row.id === bill.id)
      if (latest?.status !== 'payment_sent' || latest.payment_reference !== reference.trim()) throw error
    }
    setPaying(null)
    setNotice({ tone: 'ok', text: 'Payment reference sent. Brinely will check it and mark the week Paid.', takeFocus: true })
    setRefreshKey((key) => key + 1)
  }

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
            ref={noticeRef}
            tabIndex={-1}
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
                            {bill.status === 'paid' && bill.closed_at ? `Paid ${fmtDate(bill.closed_at)}` : PLATFORM_FEE_STATUS_LABEL[bill.status]}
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
                        {bill.payment_id ? (
                          <FeeProof proofIds={proofIds} paymentId={bill.payment_id} label="View your screenshot" forLabel={feeWeekLabel(bill.week_start, bill.week_end)}>
                            <p className="text-body wrap-anywhere text-slate-600"><b>{peso(bill.amount)}</b> · Reference <b>{bill.payment_reference}</b></p>
                          </FeeProof>
                        ) : null}
                        {bill.status === 'unpaid' && !bill.is_closed ? (
                          <button type="button" className="btn-primary" onClick={() => openPay(bill)}>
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

        <PayToOrNotice payTo={payTo} qr={qr}>
          {(details) => <PayToCard payTo={details} qr={qr} nothingOwed={bills !== undefined && owed.length === 0} />}
        </PayToOrNotice>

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
          <Section title="Recent notices" icon={BellRing} description="Messages about your platform fee. We send them here in the app.">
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
          qr={qr}
          onClose={() => setPaying(null)}
          onSend={(reference, note, proof) => sendPayment(paying, reference, note, proof)}
        />
      ) : null}
    </AppShell>
  )
}

/** Calls `children` with the payment details, or with null when neither an account nor a QR is set up. */
function PayToOrNotice({
  payTo,
  qr,
  children,
}: {
  payTo: FeeLoad<PlatformFeePayTo>
  qr: FeeLoad<PlatformFeeQr | null>
  children: (details: PlatformFeePayTo | null) => ReactNode
}) {
  if (payTo.loading || payTo.error || !payTo.data) return <PayToLoadNotice load={payTo} />
  if (payTo.data.pay_to_account || payTo.data.qr_image_url) return children(payTo.data)
  if (qr.loading || qr.error) return <QrLoadNotice load={qr} />
  return children(qr.data ? payTo.data : null)
}

/**
 * Brinely's account and QR. A short notice stands in for them while the account is not set up, and
 * while nothing is owed they wait behind one row. With a bill to pay, the QR shows at scanning size.
 */
function PayToCard({ payTo, qr, nothingOwed }: { payTo: PlatformFeePayTo | null; qr: FeeLoad<PlatformFeeQr | null>; nothingOwed: boolean }) {
  if (!payTo) {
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
          <PayToDetails payTo={payTo} qr={qr} />
        </details>
      </section>
    )
  }
  return (
    <Section title="Pay Brinely" icon={Landmark} description="Send the exact bill amount, then enter the reference number.">
      <PayToDetails payTo={payTo} qr={qr} />
    </Section>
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
    <Section title="My payment reminder" icon={CalendarClock} description="Pick when we should remind you each week while a bill is unpaid. The reminder shows here in the app.">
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

/** What changed since the pay window first showed the payment details, in plain words; null when nothing did. */
function usePayToChange(payTo: PlatformFeePayTo | undefined, qr: PlatformFeeQr | null | undefined) {
  const [first, setFirst] = useState<{ account: string; qr: string | null } | null>(null)
  if (!payTo || qr === undefined) return null
  const now = {
    account: JSON.stringify([payTo.pay_to_method, payTo.pay_to_name, payTo.pay_to_account, payTo.instructions]),
    qr: qr?.id ?? payTo.qr_image_url,
  }
  if (!first) {
    setFirst(now)
    return null
  }
  if (now.qr && now.qr !== first.qr) return 'The payment details changed. Use the new QR.'
  return now.qr !== first.qr || now.account !== first.account ? 'The payment details changed. Check them before you pay.' : null
}

function PayDialog({
  bill,
  payTo,
  qr,
  onClose,
  onSend,
}: {
  bill: PlatformFeeBill
  payTo: FeeLoad<PlatformFeePayTo>
  qr: FeeLoad<PlatformFeeQr | null>
  onClose: () => void
  onSend: (reference: string, note: string, proof: FeePicture | null) => Promise<void>
}) {
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [proof, setProof] = useState<FeePicture | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [proofError, setProofError] = useState<string | null>(null)
  const [failure, setFailure] = useState<{ text: string; offerWithoutProof: boolean } | null>(null)
  const [sending, setSending] = useState(false)
  const dialogRef = useRef<HTMLFormElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const sendRef = useRef<HTMLButtonElement>(null)
  const proofGroupRef = useRef<HTMLDivElement>(null)
  const change = usePayToChange(payTo.data, qr.data)
  const started = Boolean(reference || note || proof || preparing)

  function close() {
    if (!sending) onClose()
  }
  useModalDialog(true, { dialogRef, initialFocusRef: titleRef, onEscape: close, lockScroll: true })

  async function pickProof(file: File) {
    if (preparing || sending) return
    setPreparing(true)
    setProofError(null)
    setFailure(null)
    try {
      setProof(await prepareFeeProof(file))
    } catch (error) {
      setProofError(errorText(error, 'This screenshot could not be prepared. Try another one.'))
    } finally {
      setPreparing(false)
    }
  }

  function removeProof() {
    if (preparing || sending) return
    setProof(null)
    setFailure(null)
    proofGroupRef.current?.querySelector('input')?.focus()
  }

  // Busy buttons stay focusable (aria-disabled, not disabled), so keyboard focus is never dropped.
  async function send(picture: FeePicture | null) {
    if (sending || preparing || !dialogRef.current?.reportValidity()) return
    sendRef.current?.focus()
    setSending(true)
    setFailure(null)
    try {
      await onSend(reference, note, picture)
    } catch (error) {
      setFailure({ text: errorText(error, 'The payment was not sent. Please try again.'), offerWithoutProof: picture !== null && canSendWithoutProof(error) })
      setSending(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void send(proof)
  }

  return createPortal(
    // A stray tap outside must not throw away a typed reference.
    <div className="fixed inset-0 z-50 grid place-items-end bg-slate-900/40 sm:place-items-center" role="presentation" onClick={() => { if (!started) close() }}>
      <form
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pay-fee-title"
        className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-t-3xl bg-white sm:rounded-3xl"
        onClick={(event) => event.stopPropagation()}
        onSubmit={submit}
      >
        <div className="relative min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5">
          <div>
            <h2 id="pay-fee-title" ref={titleRef} tabIndex={-1} className="text-heading-2 font-bold tabular-nums text-ink outline-none">Pay {peso(bill.amount)}</h2>
            <p className="text-body text-slate-600">For {feeWeekLabel(bill.week_start, bill.week_end)}, due {feeDueLabel(bill.due_on)}.</p>
            <p className="mt-1 text-body font-semibold text-ink">Make one transfer for this week’s bill only, for the exact amount.</p>
          </div>
          <PayToOrNotice payTo={payTo} qr={qr}>
            {(details) => details ? <PayToDetails payTo={details} qr={qr} /> : (
              <p className="rounded-2xl bg-amber-50 p-3 text-body text-amber-900">
                Brinely's payment account is not set up yet. Only send a reference if Brinely told you where to pay.
              </p>
            )}
          </PayToOrNotice>
          <label className="label">
            Payment reference number
            <input className="input mt-1" value={reference} onChange={(event) => setReference(event.target.value)} autoComplete="off" required minLength={4} maxLength={60} />
          </label>
          <div ref={proofGroupRef} role="group" aria-labelledby="fee-proof-label" className="space-y-2">
            <p id="fee-proof-label" className="label mb-0">Payment screenshot (optional)</p>
            {proof ? (
              <img src={feePictureSrc(proof)} alt="Your payment screenshot" className="h-auto max-h-64 w-auto max-w-full rounded-lg border border-line bg-white" />
            ) : null}
            <div className="action-row">
              <PickPhotos label={proof ? 'Change screenshot' : 'Add screenshot'} busy={preparing || sending} onPick={(files) => void pickProof(files[0])} />
              {proof ? (
                <button type="button" className="btn-compact" aria-disabled={preparing || sending} onClick={removeProof}>Remove screenshot</button>
              ) : null}
            </div>
            {proofError ? <p role="alert" className="text-body font-semibold text-red-800">{proofError}</p> : null}
          </div>
          <label className="label">
            Note (optional)
            <input className="input mt-1" value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
          </label>
        </div>
        <div className="border-t border-line p-4">
          <p role="status" className="text-body text-slate-700">
            {sending ? 'Sending…' : preparing ? 'Preparing the screenshot…' : proof ? 'Screenshot added.' : ''}
          </p>
          {change ? <p role="alert" className="my-3 rounded-2xl bg-amber-50 p-3 text-body font-semibold text-amber-950">{change}</p> : null}
          {failure ? (
            <div role="alert" className="my-3 rounded-2xl bg-red-50 p-3 text-body font-semibold text-red-800">
              <p>{failure.text}</p>
              {failure.offerWithoutProof ? <p className="font-normal">Everything you typed is still here. You can try again, or send only the reference.</p> : null}
            </div>
          ) : null}
          <div className="action-row">
            <button type="button" className="btn-secondary" aria-disabled={sending} onClick={close}>Cancel</button>
            {failure?.offerWithoutProof ? (
              <button type="button" className="btn-secondary" aria-disabled={preparing} onClick={() => void send(null)}>Send without screenshot</button>
            ) : null}
            <button ref={sendRef} type="submit" className="btn-primary flex-1" aria-disabled={sending || preparing} aria-busy={sending}>Send reference</button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  )
}
