import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, CheckCircle2, Clock, Share2 } from 'lucide-react'
import { BookingSteps, type BookingStep } from '../components/BookingSteps'
import { PublicFrame } from '../components/PublicFrame'
import { AppHeader, AppShell, LoadingBlock, SignOutButton } from '../components/Shell'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import {
  formatOpenPlayCourts,
  formatOpenPlayLevels,
  OPEN_PLAY_PAYMENT_REFERENCE,
  openPlayFeeBreakdown,
  openPlaySharePath,
} from '../lib/openPlay'
import type { CheckoutPaymentMethod, Member, OpenPlaySession, OpenPlaySignup } from '../types'
import { BOOKING_HOLD_MINUTES, fmtDateTimeRange, friendlyStatus, peso } from '../types'

function signupStep(signup: OpenPlaySignup | undefined, fee: number): BookingStep {
  if (!signup) return 'choose'
  if (signup.status === 'waitlist') return 'confirmed'
  if (signup.payment_status === 'confirmed' || signup.payment_status === 'free' || fee === 0) return 'confirmed'
  if (signup.payment_status === 'payment_sent') return 'checking'
  return 'pay'
}

function FeeBreakdownCard({ fee }: { fee: number }) {
  const { entryFee, platformFee, total } = openPlayFeeBreakdown(fee)
  return (
    <section className="card p-4 space-y-2" aria-label="Fee breakdown">
      <h2 className="text-heading-3 font-semibold text-ink">Fee breakdown</h2>
      <dl className="space-y-1 text-body">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted">Open play fee (per player)</dt>
          <dd className="font-medium text-ink tabular-nums">{entryFee > 0 ? peso(entryFee) : 'Free'}</dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted">Platform fee</dt>
          <dd className="font-medium text-ink tabular-nums">{platformFee > 0 ? peso(platformFee) : peso(0)}</dd>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-line pt-2 text-subtitle font-semibold text-ink">
          <dt>Total</dt>
          <dd className="tabular-nums">{total > 0 ? peso(total) : 'Free'}</dd>
        </div>
      </dl>
    </section>
  )
}

function GameDetailsCard({ op }: { op: OpenPlaySession }) {
  const seats = op.seats_taken ?? 0
  const spotsLeft = Math.max(0, op.capacity - seats)
  return (
    <section className="card p-4 space-y-2" aria-label="Game details">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-heading-3 font-semibold text-ink">{op.title}</h2>
        {op.status !== 'open' ? (
          <span className={`pill ${op.status === 'cancelled' ? 'pill-warn' : 'pill-muted'}`}>
            {friendlyStatus(op.status)}
          </span>
        ) : null}
      </div>
      <p className="text-subtitle text-ink">{fmtDateTimeRange(op.start_at, op.end_at)} (PH time)</p>
      <dl className="grid gap-1 text-body sm:grid-cols-2">
        {op.venue_name ? (
          <div>
            <dt className="text-muted inline">Location: </dt>
            <dd className="text-ink inline font-medium">{op.venue_name}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-muted inline">Courts: </dt>
          <dd className="text-ink inline font-medium">{formatOpenPlayCourts(op)}</dd>
        </div>
        <div>
          <dt className="text-muted inline">Skill levels: </dt>
          <dd className="text-ink inline font-medium">{formatOpenPlayLevels(op)}</dd>
        </div>
        <div>
          <dt className="text-muted inline">Players: </dt>
          <dd className="text-ink inline font-medium">
            {seats} of {op.capacity} joined{spotsLeft > 0 ? ` (${spotsLeft} left)` : ' (Full)'}
          </dd>
        </div>
      </dl>
      <p className="text-caption text-muted">Skill levels are a guide only — all players are welcome to join.</p>
      {op.notes ? <p className="text-body text-ink border-t border-line pt-2">{op.notes}</p> : null}
      {op.status === 'cancelled' && op.cancel_reason ? (
        <p role="status" className="notice text-body">
          Cancelled: {op.cancel_reason}
        </p>
      ) : null}
    </section>
  )
}

function PaymentMethodsPanel({
  methods,
  selectedId,
  onSelect,
}: {
  methods: CheckoutPaymentMethod[]
  selectedId: string
  onSelect: (id: string) => void
}) {
  if (methods.length === 0) {
    return (
      <p className="notice text-body">
        Ask the club desk for their GCash or Maya QR code, then enter your payment reference below.
      </p>
    )
  }
  const active = methods.find((m) => m.id === selectedId) ?? methods[0]
  return (
    <div className="space-y-3">
      {methods.length > 1 ? (
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Club payment method">
          {methods.map((method) => (
            <button
              key={method.id}
              type="button"
              className={method.id === active.id ? 'btn-primary' : 'btn-compact'}
              onClick={() => onSelect(method.id)}
            >
              {method.label}
            </button>
          ))}
        </div>
      ) : null}
      <div className="rounded-[12px] border border-line bg-white p-3 space-y-2">
        <p className="text-subtitle font-semibold text-ink">{active.label}</p>
        {active.account_name ? <p className="text-body text-ink">Account name: {active.account_name}</p> : null}
        {active.account_number ? <p className="text-body text-ink tabular-nums">Account number: {active.account_number}</p> : null}
        {active.qr_url ? (
          <img
            src={active.qr_url}
            alt={`${active.label} QR code`}
            className="mx-auto max-h-60 w-auto rounded-[10px] border border-line object-contain"
          />
        ) : null}
      </div>
    </div>
  )
}

/**
 * Member join & payment page for a single Open Play session (/member/open/:openPlayId).
 * Shows game details, fee breakdown, waitlist when full, and the same QR + payment reference
 * steps as court booking.
 */
export function OpenPlayJoinPage() {
  const { openPlayId } = useParams<{ openPlayId: string }>()
  const { user } = useAuth()
  const [session, setSession] = useState<OpenPlaySession | null>(null)
  const [member, setMember] = useState<Member | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [paymentRef, setPaymentRef] = useState('')
  const [selectedMethodId, setSelectedMethodId] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  const reload = useCallback(async (quiet = false) => {
    if (!openPlayId || !user?.id) return
    if (!quiet) setLoading(true)
    try {
      const [detail, mem] = await Promise.all([
        api.openPlayDetail(openPlayId),
        api.memberForUser(user.id),
      ])
      setSession(detail)
      setMember(mem)
      if (detail?.payment_methods?.length) {
        setSelectedMethodId((prev) => prev || detail.payment_methods![0].id)
      }
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this open play session.')
    } finally {
      setLoading(false)
    }
  }, [openPlayId, user?.id])

  useEffect(() => {
    void reload()
  }, [reload])

  const activeSignup = session?.signups?.find((s) => s.member_id === member?.id && s.status !== 'cancelled')
  const refundSignup = !activeSignup
    ? session?.signups?.find((s) => s.member_id === member?.id && s.refund_status && s.refund_status !== 'none')
    : undefined

  async function handleJoin() {
    if (!session || !member || !user) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.joinOpenPlay(session.id, member.id, user.id)
      setSession(res.session)
      if (res.signup.status === 'waitlist') {
        setMsg('Added to waitlist')
      } else if (res.signup.payment_status === 'awaiting_payment') {
        setMsg(`Spot held for ${BOOKING_HOLD_MINUTES} minutes. Pay below to confirm.`)
      } else {
        setMsg('You are in!')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not join this session.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitPayment(event: FormEvent) {
    event.preventDefault()
    if (!activeSignup) return
    const cleanRef = paymentRef.replace(/\s+/g, '')
    if (!OPEN_PLAY_PAYMENT_REFERENCE.test(cleanRef)) {
      setError('Enter the 6 to 30 character payment reference number.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.submitOpenPlayPayment(activeSignup.id, cleanRef, selectedMethodId || null)
      setSession(res.session)
      setPaymentRef('')
      setMsg('Payment reference sent. The club will confirm it shortly.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not submit payment reference.')
    } finally {
      setBusy(false)
    }
  }

  async function handleLeave() {
    if (!session || !member) return
    setBusy(true)
    setError(null)
    try {
      await api.leaveOpenPlay(session.id, member.id)
      setMsg('Left session')
      await reload(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not leave this session.')
    } finally {
      setBusy(false)
    }
  }

  async function copyShareLink() {
    if (!session) return
    const url = `${window.location.origin}${openPlaySharePath(session)}`
    try {
      await navigator.clipboard.writeText(url)
      setMsg('Share link copied')
    } catch {
      setMsg(url)
    }
  }

  const isFull = session ? (session.seats_taken ?? 0) >= session.capacity : false

  return (
    <AppShell role="member">
      <AppHeader title="Join open play" subtitle="Review details & complete payment" right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <Link to="/member/open" className="text-link inline-flex items-center gap-1 text-subtitle">
            <ArrowLeft size={18} aria-hidden />
            All open play sessions
          </Link>
          {session && !session.is_draft ? (
            <button type="button" className="btn-compact inline-flex items-center gap-1" onClick={() => void copyShareLink()}>
              <Share2 size={16} aria-hidden />
              Share
            </button>
          ) : null}
        </div>

        {loading ? (
          <LoadingBlock label="Loading open play session…" />
        ) : !session ? (
          <section className="card p-4 text-body text-muted">
            {error ?? 'This open play session could not be found.'}
          </section>
        ) : (
          <>
            {session.fee > 0 && activeSignup?.status !== 'waitlist' ? (
              <BookingSteps current={signupStep(activeSignup, session.fee)} visitor={false} />
            ) : null}

            <GameDetailsCard op={session} />
            <FeeBreakdownCard fee={session.fee} />

            {error ? <p role="alert" className="notice text-body text-red-700">{error}</p> : null}

            {refundSignup ? (
              <section className="notice space-y-1" role="status">
                <p className="text-subtitle font-semibold text-ink">
                  {refundSignup.refund_status === 'refunded' ? 'Manual refund completed' : 'Manual refund flagged'}
                </p>
                <p className="text-body text-ink">
                  {refundSignup.refund_status === 'refunded'
                    ? 'The club marked your manual refund as completed.'
                    : `Your payment${refundSignup.payment_reference ? ` (Ref ${refundSignup.payment_reference})` : ''} has been flagged for a manual refund by the club admin.`}
                </p>
              </section>
            ) : null}

            {session.status === 'cancelled' || session.status === 'completed' ? (
              <section className="card p-4 text-body text-muted">
                This session is {friendlyStatus(session.status).toLowerCase()} and no longer accepting signups.
              </section>
            ) : !member ? (
              <section className="card p-4 text-body text-muted">
                Your account needs an active membership at this club before joining open play.
              </section>
            ) : !activeSignup ? (
              <section className="card p-4 space-y-3">
                {isFull ? (
                  <>
                    <p className="text-body text-ink">
                      All {session.capacity} spots are currently taken. Join the waitlist and we will notify you if a spot opens.
                    </p>
                    <button type="button" className="btn-primary w-full sm:w-auto" disabled={busy} onClick={() => void handleJoin()}>
                      {busy ? 'Please wait…' : 'Join waitlist'}
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-body text-ink">
                      {session.fee > 0
                        ? `Reserve your spot for ${BOOKING_HOLD_MINUTES} minutes, pay using the club's QR code, and enter your reference number for staff confirmation.`
                        : 'This open play session is free to join. Confirm below to claim your spot.'}
                    </p>
                    <button type="button" className="btn-primary w-full sm:w-auto" disabled={busy} onClick={() => void handleJoin()}>
                      {busy ? 'Please wait…' : session.fee > 0 ? `Reserve spot & pay (${peso(session.fee)})` : 'Confirm & join game'}
                    </button>
                  </>
                )}
              </section>
            ) : activeSignup.status === 'waitlist' ? (
              <section className="card p-4 space-y-3">
                <div className="flex items-center gap-2 text-subtitle font-semibold text-ink">
                  <Clock size={18} aria-hidden />
                  <span>You are on the waitlist</span>
                </div>
                <p className="text-body text-muted">
                  No payment is needed while waitlisted. If a spot opens, you will be notified.
                </p>
                <button type="button" className="btn-compact" disabled={busy} onClick={() => void handleLeave()}>
                  Leave waitlist
                </button>
              </section>
            ) : activeSignup.payment_status === 'awaiting_payment' ? (
              <section className="card p-4 space-y-4" aria-label="Payment steps">
                <div>
                  <h2 className="text-heading-3 font-semibold text-ink">Pay {peso(session.fee)} to confirm your spot</h2>
                  <p className="text-body text-muted">
                    Send {peso(session.fee)} using the club&apos;s QR code below within {BOOKING_HOLD_MINUTES} minutes, then enter your reference number.
                  </p>
                </div>

                <PaymentMethodsPanel
                  methods={session.payment_methods ?? []}
                  selectedId={selectedMethodId}
                  onSelect={setSelectedMethodId}
                />

                <form className="space-y-3" onSubmit={(e) => void handleSubmitPayment(e)}>
                  <div>
                    <label className="label" htmlFor="open-play-payment-ref">Payment reference number</label>
                    <input
                      id="open-play-payment-ref"
                      className="input"
                      value={paymentRef}
                      onChange={(e) => setPaymentRef(e.target.value)}
                      placeholder="e.g. GCASH12345678"
                      required
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" className="btn-primary" disabled={busy}>
                      {busy ? 'Sending…' : "I've sent the payment"}
                    </button>
                    <button type="button" className="btn-compact" disabled={busy} onClick={() => void handleLeave()}>
                      Release spot
                    </button>
                  </div>
                </form>
              </section>
            ) : activeSignup.payment_status === 'payment_sent' ? (
              <section className="card p-4 space-y-3">
                <div className="flex items-center gap-2 text-subtitle font-semibold text-ink">
                  <Clock size={18} aria-hidden />
                  <span>Checking payment</span>
                </div>
                <p className="text-body text-ink">
                  Reference <strong className="tabular-nums">{activeSignup.payment_reference}</strong> has been sent to the club. Staff will confirm your spot once they verify the transfer.
                </p>
                <button type="button" className="btn-compact" disabled={busy} onClick={() => void handleLeave()}>
                  Leave session
                </button>
              </section>
            ) : (
              <section className="card p-4 space-y-3">
                <div className="flex items-center gap-2 text-subtitle font-semibold text-ink">
                  <CheckCircle2 size={18} aria-hidden />
                  <span>Your spot is confirmed</span>
                </div>
                <p className="text-body text-muted">
                  {activeSignup.payment_reference
                    ? `Payment confirmed (Ref ${activeSignup.payment_reference}). See you on court!`
                    : 'You are on the roster. See you on court!'}
                </p>
                <button type="button" className="btn-compact" disabled={busy} onClick={() => void handleLeave()}>
                  Leave session
                </button>
              </section>
            )}
          </>
        )}
      </main>
      {msg ? <div className="toast">{msg}</div> : null}
    </AppShell>
  )
}

/**
 * Public share page for a single published Open Play session (/clubs/:slug/open/:openPlayId).
 */
export function PublicOpenPlayDetailPage() {
  const { slug = '', openPlayId = '' } = useParams<{ slug: string; openPlayId: string }>()
  const { user } = useAuth()
  const navigate = useNavigate()
  const [session, setSession] = useState<OpenPlaySession | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    api.publicOpenPlayDetail(slug, openPlayId)
      .then((detail) => {
        if (!active) return
        setSession(detail)
        setError(null)
      })
      .catch((e: unknown) => {
        if (!active) return
        setError(e instanceof Error ? e.message : 'Could not load open play session.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [slug, openPlayId])

  const back = (
    <Link to={`/clubs/${slug}/open`} className="text-link -ml-1 inline-flex min-h-12 items-center gap-1 text-subtitle">
      <ArrowLeft size={18} aria-hidden />
      All open play sessions
    </Link>
  )

  const seats = session?.seats_taken ?? 0
  const isFull = session ? seats >= session.capacity : false

  function onJoinClick() {
    if (!session) return
    const target = `/member/open/${session.id}`
    if (user && (user.role === 'member' || user.role === 'admin')) {
      navigate(target)
    } else {
      navigate(`/login?next=${encodeURIComponent(target)}`)
    }
  }

  return (
    <PublicFrame
      title={session?.title ?? 'Open play'}
      subtitle={session?.club_name ?? undefined}
      back={back}
      width="narrow"
    >
      {loading ? (
        <LoadingBlock label="Loading open play session…" />
      ) : !session ? (
        <section className="card p-4 text-body text-muted">
          {error ?? 'This open play session is not available.'}
        </section>
      ) : (
        <div className="space-y-4">
          <GameDetailsCard op={session} />
          <FeeBreakdownCard fee={session.fee} />
          {session.status !== 'cancelled' && session.status !== 'completed' ? (
            <section className="card p-4 space-y-2">
              <button type="button" className="btn-primary w-full sm:w-auto" onClick={onJoinClick}>
                {isFull ? 'Join waitlist' : 'Join game'}
              </button>
              {!user ? (
                <p className="text-caption text-muted">You will be asked to log in before confirming your spot.</p>
              ) : null}
            </section>
          ) : null}
        </div>
      )}
    </PublicFrame>
  )
}

/**
 * Public list of published Open Play sessions for a club (/clubs/:slug/open).
 */
export function PublicClubOpenPlayListPage() {
  const { slug = '' } = useParams<{ slug: string }>()
  const [sessions, setSessions] = useState<OpenPlaySession[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    api.publicClubOpenPlays(slug)
      .then((rows) => {
        if (!active) return
        setSessions(rows)
        setError(null)
      })
      .catch((e: unknown) => {
        if (!active) return
        setError(e instanceof Error ? e.message : 'Could not load open play sessions.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [slug])

  const back = (
    <Link to={`/clubs/${slug}`} className="text-link -ml-1 inline-flex min-h-12 items-center gap-1 text-subtitle">
      <ArrowLeft size={18} aria-hidden />
      Back to club
    </Link>
  )

  return (
    <PublicFrame title="Open play" subtitle="Upcoming drop-in sessions" back={back} width="narrow">
      {loading ? (
        <LoadingBlock label="Loading open play sessions…" />
      ) : error ? (
        <p role="alert" className="card p-4 text-body text-red-700">{error}</p>
      ) : sessions.length === 0 ? (
        <section className="card p-4 text-body text-muted">
          No upcoming open play sessions right now.
        </section>
      ) : (
        <div className="space-y-3">
          {sessions.map((op) => {
            const seats = op.seats_taken ?? 0
            return (
              <section key={op.id} className="card p-4 play-session">
                <div className="min-w-0">
                  <h2 className="text-title font-semibold text-ink">{op.title}</h2>
                  <p className="text-subtitle text-ink">{fmtDateTimeRange(op.start_at, op.end_at)}</p>
                  <p className="text-body text-muted">
                    {formatOpenPlayCourts(op)} · {formatOpenPlayLevels(op)} · {seats} of {op.capacity} joined
                  </p>
                </div>
                <div className="play-session-side">
                  <p className="text-subtitle font-semibold text-ink">{op.fee > 0 ? peso(op.fee) : 'Free'}</p>
                  <Link to={`/clubs/${slug}/open/${op.id}`} className="btn-primary">
                    {seats >= op.capacity ? 'Join waitlist' : 'Join game'}
                  </Link>
                </div>
              </section>
            )
          })}
        </div>
      )}
    </PublicFrame>
  )
}
