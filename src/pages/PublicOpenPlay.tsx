import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  MapPin,
  Timer,
  UserPlus,
  Users,
} from 'lucide-react'
import { EventFeeBreakdown } from '../components/EventFeeBreakdown'
import { MemberAvatar } from '../components/MemberIdentity'
import { OpenPlayChatPanel } from '../components/OpenPlayChatPanel'
import { PaymentProofPicker } from '../components/PaymentProofPicker'
import { PaymentProofPreview } from '../components/PaymentProofPreview'
import { Photo } from '../components/Photo'
import { PublicFrame } from '../components/PublicFrame'
import { ShareLinkButton } from '../components/ShareLinkButton'
import { LoadingBlock } from '../components/Shell'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { directionsUrl, placeLine } from '../lib/maps'
import { memberPhotoUrl } from '../lib/photos'
import { openPlayShareUrl } from '../lib/shareLink'
import LoginPage from './LoginPage'
import { PlayerHostedOpenPlayView } from './PlayerHostedOpenPlayView'
import type { PublicOpenPlayDetail } from '../types'
import { fmtDateTime, fmtDateTimeRange, formatOpenPlaySkillLevels, peso, timeLeftLabel } from '../types'

const POLL_MS = 15000

function msRemaining(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null
  const t = new Date(iso).getTime()
  return Number.isFinite(t) ? t - nowMs : null
}

function countdownClock(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

export function PublicOpenPlayPage() {
  const { slug = '', openPlayId = '' } = useParams()
  const { user, loading: authLoading } = useAuth()
  const [detail, setDetail] = useState<PublicOpenPlayDetail | null | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showAuthDialog, setShowAuthDialog] = useState(false)
  const [pendingActionAfterAuth, setPendingActionAfterAuth] = useState<'join' | null>(null)
  const [selectedMethodId, setSelectedMethodId] = useState('')
  const [paymentRef, setPaymentRef] = useState('')
  const [proofFile, setProofFile] = useState<File | null>(null)
  const [copiedNum, setCopiedNum] = useState(false)
  const [qrFailed, setQrFailed] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const latestReq = useRef(0)
  const expiredRefreshKeyRef = useRef<string | null>(null)

  const load = useCallback(async (quiet = false) => {
    if (!openPlayId) return
    const req = ++latestReq.current
    if (!quiet) setLoading(true)
    setError(null)
    try {
      const result = slug
        ? await api.publicOpenPlay(slug, openPlayId)
        : await api.playerHostedOpenPlayDetail(openPlayId)
      if (req !== latestReq.current) return
      setDetail(result)
      if (result?.payment_methods?.length) {
        setSelectedMethodId((curr) =>
          result.payment_methods.some((pm) => pm.id === curr) ? curr : result.payment_methods[0].id,
        )
      }
    } catch (cause) {
      if (req === latestReq.current) {
        setError(cause instanceof Error && cause.message ? cause.message : 'Could not load this open play session.')
      }
    } finally {
      if (req === latestReq.current) setLoading(false)
    }
  }, [slug, openPlayId])

  useEffect(() => {
    void load(false)
  }, [load, user?.id])

  const regStatus = detail?.my_registration?.status
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  useEffect(() => {
    if (regStatus !== 'holding' && regStatus !== 'awaiting_confirmation' && regStatus !== 'offered') return
    const poll = window.setInterval(() => void load(true), POLL_MS)
    return () => window.clearInterval(poll)
  }, [regStatus, load])

  const currentReg = detail?.my_registration ?? null
  useEffect(() => {
    if (!currentReg) return
    const holdDeadline = currentReg.status === 'holding' ? currentReg.hold_expires_at : null
    const offerDeadline = currentReg.status === 'offered' ? currentReg.offer_expires_at : null
    const deadline = holdDeadline ?? offerDeadline
    if (!deadline) return
    const remaining = new Date(deadline).getTime() - now
    if (remaining > 0) return
    const key = `${currentReg.id}:${currentReg.status}:${deadline}`
    if (expiredRefreshKeyRef.current === key) return
    expiredRefreshKeyRef.current = key
    void load(true)
  }, [currentReg, now, load])

  useEffect(() => {
    if (!copiedNum) return
    const timer = window.setTimeout(() => setCopiedNum(false), 3000)
    return () => window.clearTimeout(timer)
  }, [copiedNum])

  const executeJoin = useCallback(async () => {
    if (!openPlayId || busy) return
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      const res = await api.joinOpenPlayLink(openPlayId, slug)
      setDetail(res.detail)
      if (res.registration.status === 'confirmed') {
        setNotice("You're confirmed for this open play session!")
      } else if (res.registration.status === 'holding') {
        setNotice('Place held for 15 minutes. Pay using the QR below and send your reference number.')
      } else if (res.registration.status === 'waitlisted') {
        setNotice(`You're #${res.registration.waitlist_position ?? 1} on the waitlist. No payment needed yet.`)
      }
    } catch (cause) {
      setActionError(cause instanceof Error && cause.message ? cause.message : 'Could not join this session.')
    } finally {
      setBusy(false)
    }
  }, [openPlayId, slug, busy])

  useEffect(() => {
    if (!pendingActionAfterAuth || !user || authLoading) return
    setPendingActionAfterAuth(null)
    if (user.role === 'superadmin') {
      setActionError('Platform accounts cannot register for club events.')
    }
  }, [pendingActionAfterAuth, user, authLoading])

  async function handleClaimOffer() {
    if (!openPlayId || busy) return
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      const res = await api.claimOpenPlayOffer(openPlayId, slug)
      setDetail(res.detail)
      setNotice(
        res.registration.status === 'confirmed'
          ? 'Your spot is confirmed!'
          : 'Place held for 15 minutes. Pay using the QR below and send your reference number.',
      )
    } catch (cause) {
      setActionError(cause instanceof Error && cause.message ? cause.message : 'Could not claim this offer.')
      await load(true)
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitPayment(event: FormEvent) {
    event.preventDefault()
    const myReg = detail?.my_registration
    if (!myReg || busy) return
    const cleanRef = paymentRef.trim()
    if (cleanRef.length < 2) {
      setActionError('Enter the reference number from your payment app.')
      return
    }
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      if (proofFile) {
        await api.submitOpenPlayPayment(
          myReg.id,
          cleanRef,
          selectedMethodId || null,
          slug,
          proofFile,
          detail?.club?.id,
          user?.id,
        )
      } else {
        await api.submitOpenPlayPayment(myReg.id, cleanRef, selectedMethodId || null, slug)
      }
      setPaymentRef('')
      setProofFile(null)
      await load(true)
      setNotice('Payment reference sent! Waiting for club staff to confirm.')
    } catch (cause) {
      setActionError(cause instanceof Error && cause.message ? cause.message : 'Could not submit payment reference.')
      await load(true)
    } finally {
      setBusy(false)
    }
  }

  async function handleLeave() {
    if (!openPlayId || busy) return
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      await api.leaveOpenPlayLink(openPlayId, slug)
      await load(true)
      setNotice('You left this session.')
    } catch (cause) {
      setActionError(cause instanceof Error && cause.message ? cause.message : 'Could not update your registration.')
    } finally {
      setBusy(false)
    }
  }

  async function handleCopyAccount(num: string) {
    try {
      await navigator.clipboard.writeText(num.replace(/\s+/g, ''))
      setCopiedNum(true)
    } catch {
      setCopiedNum(false)
    }
  }

  if (loading && detail === undefined) {
    return (
      <PublicFrame title="Open play" subtitle="Loading session…">
        <LoadingBlock label="Loading open play details…" />
      </PublicFrame>
    )
  }

  if (error || !detail) {
    return (
      <PublicFrame title="Open play" subtitle="Session unavailable">
        <section className="card p-4 space-y-3 text-center">
          <p className="text-subtitle font-semibold text-ink">
            {error ?? 'This open play session is not available or has not been published.'}
          </p>
          <Link to="/clubs" className="btn-secondary">Find a club</Link>
        </section>
      </PublicFrame>
    )
  }

  if (!slug || detail.is_player_hosted) {
    return <PlayerHostedOpenPlayView detail={detail} onReload={() => load(true)} />
  }

  const { club, venue, session, my_registration: myReg, payment_methods: paymentMethods, roster = [] } = detail
  const shareUrl = openPlayShareUrl(club.slug, session.id)
  const occupied = session.occupied_seats ?? session.seats_taken ?? 0
  const spotsLeft = session.spots_left ?? Math.max(session.capacity - occupied, 0)
  const isFull = spotsLeft <= 0
  const totalFee = Number(session.total_fee ?? Number(session.fee ?? 0) + Number(session.platform_fee_php ?? 0))
  const signupOpen = Boolean(session.signup_open)
  const venueAddress = venue ? placeLine({ address: venue.address, city: venue.city }) : ''
  const mapUrl = venue ? directionsUrl(venue) : null
  const activeMethod = paymentMethods.find((pm) => pm.id === selectedMethodId) ?? paymentMethods[0] ?? null
  const qrBroken = Boolean(activeMethod?.qr_url) && qrFailed === activeMethod?.qr_url
  const holdLeftMs = msRemaining(myReg?.hold_expires_at, now)
  const offerLeftMs = msRemaining(myReg?.offer_expires_at, now)
  const hasActiveReg = myReg && ['holding', 'awaiting_confirmation', 'confirmed', 'offered', 'waitlisted'].includes(myReg.status)
  const canJoin = signupOpen && !hasActiveReg
  const backLink = (
    <Link to="/open-play" className="text-link -ml-1 inline-flex min-h-12 items-center gap-1 text-subtitle">
      <ChevronLeft size={18} aria-hidden /> All open play
    </Link>
  )

  return (
    <PublicFrame title={session.title} subtitle={club.name} back={backLink}>
      <div className="space-y-4">
        <section className="card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`pill ${signupOpen ? (isFull ? 'pill-warn' : 'pill-ok') : 'bg-slate-200 text-slate-800'}`}>
                {!signupOpen ? 'Sign-up closed' : isFull ? 'Full · Waitlist open' : 'Sign-up open'}
              </span>
              <span className="pill bg-slate-100 text-ink">
                {session.eligibility === 'members_only' ? 'Club members only' : 'Open to everyone'}
              </span>
              <span className="pill bg-slate-100 text-ink">
                {formatOpenPlaySkillLevels(session)}
              </span>
            </div>
            <ShareLinkButton
              compact
              url={shareUrl}
              title={session.title}
              text={`Join ${session.title} at ${club.name}`}
            />
          </div>
          <div>
            <Link to={`/clubs/${club.slug}/open-play/${session.id}/watch`} className="btn-secondary min-h-12">
              Watch live board
            </Link>
          </div>

          <div className="space-y-1.5">
            <p className="text-subtitle font-bold text-ink">{fmtDateTimeRange(session.start_at, session.end_at)} (PH)</p>
            <p className="text-body text-ink">
              {venue?.name ?? club.name}
              {session.court?.name ? ` · ${session.court.name}` : ''}
            </p>
            {venueAddress ? (
              <p className="flex items-start gap-1.5 text-body text-muted">
                <MapPin size={16} className="shrink-0 mt-0.5" aria-hidden />
                <span>
                  {venueAddress}
                  {mapUrl ? (
                    <>
                    <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-12 items-center gap-1 font-semibold underline text-brand-800">
                      Directions <ExternalLink size={15} aria-hidden />
                    </a>
                    </>
                  ) : null}
                </span>
              </p>
            ) : null}
            {session.signup_deadline ? (
              <p className="flex items-center gap-1.5 text-body text-muted">
                <Clock size={16} className="shrink-0" aria-hidden />
                Sign-up deadline: {fmtDateTime(session.signup_deadline)} (PH)
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-slate-50/70 px-3 py-2.5 text-body">
            <span className="flex items-center gap-1.5 font-semibold text-ink tabular-nums">
              <Users size={16} className="text-brand-700" aria-hidden />
              {isFull
                ? `0 places left (${occupied} of ${session.capacity})`
                : `${spotsLeft} ${spotsLeft === 1 ? 'place' : 'places'} left (${occupied} of ${session.capacity})`}
            </span>
            {(session.waitlist_count ?? 0) > 0 ? (
              <span className="text-muted tabular-nums">· {session.waitlist_count} on waitlist</span>
            ) : null}
          </div>

          <EventFeeBreakdown
            eventFee={Number(session.fee ?? 0)}
            platformFee={Number(session.platform_fee_php ?? 0)}
            eventLabel="Session fee"
          />

          {session.notes ? <p className="text-body text-muted">{session.notes}</p> : null}
        </section>

        <section className="card p-4 space-y-3" aria-labelledby="open-play-roster-heading">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="open-play-roster-heading" className="text-subtitle font-bold text-ink">
              Who&apos;s in ({roster.length || session.confirmed_seats || 0})
            </h2>
            <p className="text-body text-muted">
              Hide your name anytime in <Link to={user?.role === 'member' ? '/member' : '/login'} className="underline">Account → Open play privacy</Link>.
            </p>
          </div>
          {roster.length === 0 ? (
            <p className="text-body text-muted">No confirmed players yet — grab the first spot!</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {roster.map((player) => (
                <li key={player.id} className="flex items-center gap-2.5 rounded-xl border border-line bg-slate-50/70 px-3 py-2">
                  <MemberAvatar
                    name={player.is_anonymous ? '?' : player.display_name}
                    photoUrl={player.is_anonymous ? null : (player.photo_url ?? (player.photo_path ? memberPhotoUrl(player.photo_path) : null))}
                    size="sm"
                    shape="circle"
                  />
                  <span className={`min-w-0 truncate text-body font-semibold ${player.is_anonymous ? 'text-muted italic' : 'text-ink'}`}>
                    {player.display_name}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {notice ? (
          <p role="status" className="notice notice-ok text-body font-semibold">{notice}</p>
        ) : null}
        {actionError ? (
          <p role="alert" className="notice notice-error text-body font-semibold">{actionError}</p>
        ) : null}

        {/* Status / Action Card */}
        <section className="card p-4 space-y-3" aria-label="Your status">
          {!user ? (
            <div className="space-y-3">
              <p className="text-body text-ink">
                {!signupOpen
                  ? 'Sign-up is closed for this session.'
                  : isFull
                    ? 'This session is full. Sign in or create an account to join the waitlist — no payment needed yet.'
                    : totalFee > 0
                      ? 'Sign in or create an account to hold your place for 15 minutes and pay.'
                      : 'Sign in or create an account to confirm your free spot right away.'}
              </p>
              {signupOpen ? (
                <button
                  type="button"
                  className="btn-primary w-full min-h-13"
                  onClick={() => setShowAuthDialog(true)}
                >
                  <UserPlus size={18} aria-hidden />
                  {isFull ? 'Join waitlist' : 'Join this session'}
                </button>
              ) : null}
            </div>
          ) : user.role === 'superadmin' ? (
            <p className="notice text-body text-slate-700" role="note">
              Platform accounts cannot register as players.
            </p>
          ) : myReg?.status === 'confirmed' ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-brand-800">
                <CheckCircle2 size={20} aria-hidden />
                <p className="text-subtitle font-bold">You&apos;re confirmed!</p>
              </div>
              <p className="text-body text-muted">
                Your spot for {fmtDateTimeRange(session.start_at, session.end_at)} (PH) is locked in.
              </p>
              {new Date(session.start_at).getTime() > now ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleLeave()}
                  className="btn-compact btn-compact-danger"
                >
                  Leave session
                </button>
              ) : null}
            </div>
          ) : myReg?.status === 'awaiting_confirmation' ? (
            <div className="space-y-3">
              <span className="pill pill-brand">Payment sent — waiting for club</span>
              <p className="text-body text-ink">
                Your reference <strong className="tabular-nums">{myReg.payment_reference}</strong> is being checked by {club.name}. Your place stays held until they confirm or decline.
              </p>
              {myReg.payment_proof_path ? (
                <PaymentProofPreview path={myReg.payment_proof_path} label="Your uploaded receipt" />
              ) : null}
            </div>
          ) : myReg?.status === 'holding' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="pill pill-warn">Place held — pay now</span>
                {holdLeftMs != null && holdLeftMs > 0 ? (
                  <span className="flex items-center gap-1.5 text-subtitle font-bold tabular-nums text-amber-900">
                    <Timer size={18} aria-hidden />
                    {countdownClock(holdLeftMs)} left
                  </span>
                ) : (
                  <span className="text-body font-semibold text-red-700">Time ran out — refreshing…</span>
                )}
              </div>

              <EventFeeBreakdown
                eventFee={Math.max(0, myReg.fee_amount - myReg.platform_fee_php)}
                platformFee={myReg.platform_fee_php}
                eventLabel="Session fee"
              />

              {paymentMethods.length > 0 ? (
                <div className="space-y-3">
                  {paymentMethods.length > 1 ? (
                    <div className="flex flex-wrap gap-2" role="group" aria-label="Payment method">
                      {paymentMethods.map((pm) => (
                        <button
                          key={pm.id}
                          type="button"
                          aria-pressed={activeMethod?.id === pm.id}
                          onClick={() => setSelectedMethodId(pm.id)}
                          className={`control-feedback rounded-xl border px-3 py-2 min-h-12 text-subtitle font-semibold ${
                            activeMethod?.id === pm.id
                              ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700'
                              : 'border-field bg-white text-ink'
                          }`}
                        >
                          {pm.label}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {activeMethod ? (
                    <div className="rounded-xl border-2 border-line p-3 space-y-3 sm:flex sm:items-start sm:gap-5 sm:space-y-0">
                      <div className="min-w-0 flex-1 space-y-2">
                        <p className="text-title font-extrabold text-ink">{activeMethod.label}</p>
                        {qrBroken ? (
                          <p className="notice notice-warn text-body font-semibold">
                            QR did not load. Send {peso(myReg.fee_amount)} to the number below.
                          </p>
                        ) : null}
                        {activeMethod.account_name ? (
                          <div>
                            <p className="text-body text-muted">Account name</p>
                            <p className="text-subtitle font-bold text-ink">{activeMethod.account_name}</p>
                          </div>
                        ) : null}
                        {activeMethod.account_number ? (
                          <div>
                            <p className="text-body text-muted">Number to send to</p>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-heading-2 font-bold tabular-nums text-ink">
                                {activeMethod.account_number}
                              </span>
                              <button
                                type="button"
                                className="btn-secondary gap-1.5 min-h-12"
                                onClick={() => void handleCopyAccount(activeMethod.account_number!)}
                              >
                                {copiedNum ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
                                {copiedNum ? 'Copied' : 'Copy'}
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                      {activeMethod.qr_url ? (
                        <Photo
                          src={activeMethod.qr_url}
                          alt={`${activeMethod.label} QR code for ${activeMethod.account_name ?? club.name}`}
                          fit="contain"
                          priority
                          onError={() => setQrFailed(activeMethod.qr_url ?? null)}
                          className="mx-auto aspect-square w-full max-w-56 rounded-lg border border-line bg-white sm:mx-0 sm:w-44 sm:shrink-0"
                        />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="notice text-body text-slate-700" role="note">
                  Ask the club desk for their payment details, then enter your reference number below.
                </p>
              )}

              <form onSubmit={(e) => void handleSubmitPayment(e)} className="space-y-3">
                <div>
                  <label className="label" htmlFor="open-play-pay-ref">Payment reference number</label>
                  <input
                    id="open-play-pay-ref"
                    className="input"
                    placeholder="e.g. 10023456789"
                    maxLength={80}
                    value={paymentRef}
                    onChange={(e) => setPaymentRef(e.target.value)}
                    required
                  />
                </div>
                <PaymentProofPicker
                  id="open-play-pay-proof"
                  file={proofFile}
                  onChange={setProofFile}
                  disabled={busy}
                />
                <div className="action-row">
                  <button type="submit" disabled={busy || (holdLeftMs != null && holdLeftMs <= 0)} className="btn-primary min-h-13 max-sm:w-full">
                    <CreditCard size={18} aria-hidden />
                    {busy ? 'Sending…' : 'Send payment reference'}
                  </button>
                  <button type="button" disabled={busy} onClick={() => void handleLeave()} className="btn-secondary min-h-12">
                    Release place
                  </button>
                </div>
              </form>
            </div>
          ) : myReg?.status === 'offered' ? (
            <div className="space-y-3 rounded-xl border-2 border-brand-300 bg-brand-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="pill pill-brand">A place opened for you!</span>
                {offerLeftMs != null && offerLeftMs > 0 ? (
                  <span className="flex items-center gap-1.5 text-body font-bold text-brand-900">
                    <Timer size={16} aria-hidden />
                    {timeLeftLabel(offerLeftMs)} left to claim
                  </span>
                ) : null}
              </div>
              <p className="text-body text-ink">
                {myReg.fee_amount > 0
                  ? `Claim now to hold your place for 15 minutes and pay ${peso(myReg.fee_amount)}.`
                  : 'Claim now to confirm your free place right away.'}
              </p>
              <div className="action-row">
                <button type="button" disabled={busy} onClick={() => void handleClaimOffer()} className="btn-primary min-h-13 max-sm:w-full">
                  {myReg.fee_amount > 0 ? 'Claim place & pay' : 'Confirm my place'}
                </button>
                <button type="button" disabled={busy} onClick={() => void handleLeave()} className="btn-secondary min-h-12">
                  Decline offer
                </button>
              </div>
            </div>
          ) : myReg?.status === 'waitlisted' ? (
            <div className="space-y-3">
              <span className="pill pill-warn">Waitlist #{myReg.waitlist_position ?? 1}</span>
              <p className="text-body text-ink">
                No payment is needed right now. If a place opens, we&apos;ll offer it to you for{' '}
                {timeLeftLabel((session.waitlist_offer_minutes ?? 120) * 60000)}.
              </p>
              <button type="button" disabled={busy} onClick={() => void handleLeave()} className="btn-compact btn-compact-danger">
                Leave waitlist
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {myReg?.status === 'rejected' ? (
                <div className="notice notice-warn space-y-1" role="note">
                  <p className="text-body font-semibold">Your last payment was not confirmed.</p>
                  {myReg.decision_reason ? <p className="text-body">{myReg.decision_reason}</p> : null}
                </div>
              ) : null}
              {myReg?.status === 'expired' ? (
                <div className="notice notice-warn" role="note">
                  <p className="text-body font-semibold">Your previous hold or offer ran out of time.</p>
                </div>
              ) : null}
              {canJoin ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-busy={busy}
                  onClick={() => void executeJoin()}
                  className="btn-primary w-full min-h-13"
                >
                  <UserPlus size={18} aria-hidden />
                  {busy ? 'Please wait…' : isFull ? 'Join waitlist' : 'Join this session'}
                </button>
              ) : (
                <p className="text-body text-muted">Sign-up is closed for this session.</p>
              )}
            </div>
          )}
        </section>

        {user && myReg?.status === 'confirmed' ? (
          <OpenPlayChatPanel openPlayId={session.id} />
        ) : null}
      </div>

      {showAuthDialog ? (
        <LoginPage
          dialog
          clubName={club.name}
          clubLogoUrl={club.logo_url}
          clubSlug={club.slug}
          bookingSummary={`${session.title} · ${fmtDateTimeRange(session.start_at, session.end_at)} (PH)`}
          onClose={() => setShowAuthDialog(false)}
          onAuthenticated={() => {
            setShowAuthDialog(false)
            setPendingActionAfterAuth('join')
          }}
        />
      ) : null}
    </PublicFrame>
  )
}
