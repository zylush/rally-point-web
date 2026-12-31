import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  Copy,
  CreditCard,
  DoorOpen,
  Edit3,
  ExternalLink,
  MapPin,
  Play,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react'
import { MemberAvatar } from '../components/MemberIdentity'
import { OpenPlayChatPanel } from '../components/OpenPlayChatPanel'
import { OpenPlayDoorModal } from '../components/OpenPlayDoorModal'
import { OpenPlayManagersModal } from '../components/OpenPlayManagersPanel'
import { PaymentProofPicker } from '../components/PaymentProofPicker'
import { PaymentProofPreview } from '../components/PaymentProofPreview'
import { Photo } from '../components/Photo'
import { PublicFrame } from '../components/PublicFrame'
import { ShareLinkButton } from '../components/ShareLinkButton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { directionsUrl, mapEmbedUrl, placeLine } from '../lib/maps'
import { formatCrossMidnightNote } from '../lib/openPlay'
import { memberPhotoUrl } from '../lib/photos'
import { openPlayShareUrl } from '../lib/shareLink'
import LoginPage from './LoginPage'
import type { PublicOpenPlayDetail } from '../types'
import { fmtDateTimeRange, formatOpenPlaySkillLevels, peso } from '../types'

type HostedTab = 'details' | 'players' | 'waiting' | 'chat'

/**
 * Published player-hosted Open Play view (/open-play/:openPlayId).
 * Features 4 tabs (Details, Players, Waiting, Chat), Share button, and
 * a Host menu (Edit, Run in Rally, Managers, Door & payments, Cancel or delete).
 */
export function PlayerHostedOpenPlayView({
  detail,
  onReload,
}: {
  detail: PublicOpenPlayDetail
  onReload: () => Promise<void>
}) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const {
    venue,
    session,
    my_registration: myReg,
    payment_methods: paymentMethods,
    roster = [],
    public_waitlist: waitlist = [],
    can_manage: canManage = false,
    is_host_owner: isOwner = false,
    host_display_name: hostName,
    accepts_cash: acceptsCash = true,
    hidden_by_platform: hiddenByPlatform = false,
    hidden_reason: hiddenReason,
    registrations = [],
  } = detail

  const [tab, setTab] = useState<HostedTab>('details')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [showAuthDialog, setShowAuthDialog] = useState(false)

  // Payment submission state
  const [selectedMethodId, setSelectedMethodId] = useState(paymentMethods[0]?.id ?? '')
  const [paymentRef, setPaymentRef] = useState('')
  const [proofFile, setProofFile] = useState<File | null>(null)
  const [copiedNum, setCopiedNum] = useState(false)

  // Host tools modals
  const [managersOpen, setManagersOpen] = useState(false)
  const [doorOpen, setDoorOpen] = useState(false)
  const [paymentsOpen, setPaymentsOpen] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [rejectTarget, setRejectTarget] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('')

  const shareUrl = openPlayShareUrl(null, session.id)
  const occupied = session.occupied_seats ?? session.seats_taken ?? 0
  const spotsLeft = Math.max(session.capacity - occupied, 0)
  const isFull = spotsLeft <= 0
  const fee = Number(session.fee ?? 0)
  const crossesMidnight = formatCrossMidnightNote(session.start_at, session.end_at)
  const venueAddress = venue ? placeLine({ address: venue.address, city: venue.city }) : ''
  const mapUrl = venue ? directionsUrl(venue) : null
  const embedUrl = venue ? mapEmbedUrl(venue) : null
  const activeMethod = paymentMethods.find((pm) => pm.id === selectedMethodId) ?? paymentMethods[0] ?? null
  const hasActiveReg = Boolean(myReg && ['holding', 'awaiting_confirmation', 'confirmed', 'offered', 'waitlisted'].includes(myReg.status))
  const pendingRegs = registrations.filter((r) => r.status === 'awaiting_confirmation' || r.status === 'holding')
  const canChat = Boolean(user && (canManage || myReg?.status === 'confirmed'))
  const isEmptyForDelete = registrations.length === 0
  const venueApprovalStatus = session.hosted_venue_id ? (session.venue_approval_status ?? 'approved') : 'not_required'
  const isVenuePending = venueApprovalStatus === 'pending'
  const isVenueDeclined = venueApprovalStatus === 'declined'
  const canJoinNow = !hasActiveReg && session.status === 'open' && !isVenuePending && !isVenueDeclined

  async function handleJoin() {
    if (!user) {
      setShowAuthDialog(true)
      return
    }
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      const res = await api.joinPlayerHostedOpenPlay(session.id)
      await onReload()
      if (res.registration.status === 'confirmed') setNotice("You're in!")
      else if (res.registration.status === 'holding') setNotice('Spot held for 15 minutes. Send your payment below.')
      else setNotice(`You're #${res.registration.waitlist_position ?? 1} on the waiting list.`)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not join this session.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitPayment(e: FormEvent) {
    e.preventDefault()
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
      await api.submitOpenPlayPayment(
        myReg.id,
        cleanRef,
        activeMethod?.id ?? null,
        undefined,
        proofFile ?? undefined,
        undefined,
        user?.id,
      )
      setPaymentRef('')
      setProofFile(null)
      await onReload()
      setNotice('Payment sent! Waiting for the host to confirm.')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not submit payment.')
    } finally {
      setBusy(false)
    }
  }

  async function handleDecide(regId: string, decision: 'confirm' | 'reject') {
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      await api.decideOpenPlayRegistration(
        regId,
        decision,
        decision === 'reject' ? (rejectReason.trim() || 'Payment could not be verified') : undefined,
      )
      setRejectTarget(null)
      setRejectReason('')
      await onReload()
      setNotice(decision === 'confirm' ? 'Payment confirmed.' : 'Payment declined.')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not update payment.')
    } finally {
      setBusy(false)
    }
  }

  async function handleCancelOrDelete() {
    setBusy(true)
    setActionError(null)
    try {
      if (isEmptyForDelete) {
        await api.deleteOpenPlay(session.id)
        navigate('/open-play', { replace: true })
      } else {
        await api.cancelOpenPlay(session.id)
        setConfirmCancel(false)
        await onReload()
        setNotice('Session cancelled.')
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not update session.')
    } finally {
      setBusy(false)
    }
  }

  async function copyNum(num: string) {
    try {
      await navigator.clipboard.writeText(num.replace(/\s+/g, ''))
      setCopiedNum(true)
      setTimeout(() => setCopiedNum(false), 2500)
    } catch {
      setCopiedNum(false)
    }
  }

  const backLink = (
    <Link to="/open-play" className="text-link -ml-1 inline-flex min-h-12 items-center gap-1 text-subtitle">
      <ChevronLeft size={18} aria-hidden /> All open play
    </Link>
  )

  return (
    <PublicFrame
      title={session.title}
      subtitle={`Community hosted by ${hostName ?? 'Player'}`}
      back={backLink}
    >
      <div className="space-y-4">
        {hiddenByPlatform ? (
          <div role="alert" className="notice notice-warn space-y-1">
            <p className="text-body font-bold">Hidden by Brinely moderation</p>
            {hiddenReason ? <p className="text-body">{hiddenReason}</p> : null}
          </div>
        ) : null}

        {isVenuePending ? (
          <div role="status" className="notice notice-warn space-y-1">
            <p className="text-body font-bold">Waiting for club approval</p>
            <p className="text-body">
              Only you and the club admin can see this event until the club approves the venue. Players cannot join yet.
            </p>
          </div>
        ) : null}

        {isVenueDeclined ? (
          <div role="alert" className="notice notice-error space-y-1">
            <p className="text-body font-bold">Venue declined by club</p>
            <p className="text-body">
              {session.venue_approval_reason || 'The club did not approve hosting this session at their venue.'}
            </p>
          </div>
        ) : null}

        {/* Header summary + Share */}
        <section className="card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="pill pill-brand">Community hosted</span>
              {session.hosted_venue_id && venueApprovalStatus === 'approved' ? (
                <span className="pill pill-ok">
                  {session.venue_approved_by_booking_id ? 'Booking verified' : 'Venue approved'}
                </span>
              ) : isVenuePending ? (
                <span className="pill pill-warn">Pending club approval</span>
              ) : isVenueDeclined ? (
                <span className="pill pill-warn">Venue declined</span>
              ) : null}
              <span className={`pill ${session.status === 'cancelled' ? 'pill-warn' : isFull ? 'pill-warn' : 'pill-ok'}`}>
                {session.status === 'cancelled' ? 'Cancelled' : isFull ? 'Full · Waiting list' : `${spotsLeft} left`}
              </span>
              <span className="pill bg-slate-100 text-ink">{formatOpenPlaySkillLevels(session)}</span>
            </div>
            <ShareLinkButton
              compact
              url={shareUrl}
              title={session.title}
              text={`Join ${session.title}`}
            />
          </div>

          <p className="text-subtitle font-bold text-ink">
            {fmtDateTimeRange(session.start_at, session.end_at)} (PH)
            {crossesMidnight ? ' · next day' : ''}
          </p>

          <div className="flex flex-wrap items-center gap-3 text-body text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Users size={16} aria-hidden />
              {occupied} of {session.capacity} filled
              {waitlist.length > 0 ? ` · ${waitlist.length} waiting` : ''}
            </span>
            <span className="font-semibold text-ink">{fee > 0 ? peso(fee) : 'Free'}</span>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link to={`/open-play/${session.id}/watch`} className="btn-secondary min-h-12">
              Watch live board
            </Link>
          </div>
        </section>

        {/* Host menu (owner & co-host managers only) */}
        {canManage ? (
          <section className="card p-4 space-y-3" aria-labelledby="host-menu-heading">
            <h2 id="host-menu-heading" className="text-subtitle font-bold text-ink">Host menu</h2>
            <div className="flex flex-wrap gap-2">
              {isOwner ? (
                <Link to={`/host/open-play/${session.id}/edit`} className="btn-secondary min-h-12">
                  <Edit3 size={16} aria-hidden /> Edit
                </Link>
              ) : null}
              <Link to={`/open-play/${session.id}/rally`} className="btn-primary min-h-12">
                <Play size={16} aria-hidden /> Run in Rally
              </Link>
              {isOwner ? (
                <button type="button" onClick={() => setManagersOpen(true)} className="btn-secondary min-h-12">
                  <ShieldCheck size={16} aria-hidden /> Managers
                </button>
              ) : null}
              <button type="button" onClick={() => setDoorOpen(true)} className="btn-secondary min-h-12">
                <DoorOpen size={16} aria-hidden /> Door &amp; walk-ins
              </button>
              {session.can_confirm_payments || isOwner ? (
                <button
                  type="button"
                  onClick={() => setPaymentsOpen((v) => !v)}
                  className="btn-secondary min-h-12"
                >
                  <CreditCard size={16} aria-hidden /> Payments ({pendingRegs.length})
                </button>
              ) : null}
              {isOwner ? (
                <button
                  type="button"
                  onClick={() => setConfirmCancel((v) => !v)}
                  className="btn-compact btn-compact-danger min-h-12"
                >
                  {isEmptyForDelete ? <Trash2 size={16} aria-hidden /> : <XCircle size={16} aria-hidden />}
                  {isEmptyForDelete ? 'Delete' : 'Cancel'}
                </button>
              ) : null}
            </div>

            {confirmCancel ? (
              <div role="alert" className="notice notice-warn space-y-2">
                <p className="text-body font-semibold">
                  {isEmptyForDelete
                    ? 'Delete this empty Open Play session?'
                    : 'Cancel this Open Play session for all registered players?'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => void handleCancelOrDelete()} className="btn-primary min-h-12">
                    {isEmptyForDelete ? 'Yes, delete' : 'Yes, cancel session'}
                  </button>
                  <button type="button" onClick={() => setConfirmCancel(false)} className="btn-secondary min-h-12">
                    Keep event
                  </button>
                </div>
              </div>
            ) : null}

            {paymentsOpen ? (
              <div className="space-y-2 rounded-xl border border-line bg-slate-50/70 p-3">
                <h3 className="text-body font-bold text-ink">Pending payment approvals</h3>
                {pendingRegs.length === 0 ? (
                  <p className="text-body text-muted">No pending payment proofs right now.</p>
                ) : (
                  <ul className="space-y-2">
                    {pendingRegs.map((r) => (
                      <li key={r.id} className="rounded-xl border border-line bg-white p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-body font-bold text-ink">{r.member_name ?? 'Player'}</p>
                            <p className="text-caption text-muted">
                              {r.payment_reference ? `Ref: ${r.payment_reference}` : 'Holding spot (no reference yet)'}
                              {' · '}{peso(r.fee_amount)}
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDecide(r.id, 'confirm')}
                              className="btn-primary min-h-12"
                            >
                              <CheckCircle2 size={16} aria-hidden /> Confirm
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setRejectTarget(r.id)}
                              className="btn-secondary min-h-12"
                            >
                              Decline
                            </button>
                          </div>
                        </div>
                        {r.payment_proof_path ? (
                          <PaymentProofPreview path={r.payment_proof_path} />
                        ) : null}
                        {rejectTarget === r.id ? (
                          <div className="space-y-2">
                            <input
                              className="input min-h-12"
                              placeholder="Reason for declining"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDecide(r.id, 'reject')}
                              className="btn-compact btn-compact-danger min-h-12"
                            >
                              Confirm decline
                            </button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </section>
        ) : null}

        {notice ? <p role="status" className="notice notice-ok text-body font-semibold">{notice}</p> : null}
        {actionError ? <p role="alert" className="notice notice-error text-body font-semibold">{actionError}</p> : null}

        {/* 4 Tabs */}
        <div className="segmented" role="tablist" aria-label="Open Play sections">
          {(
            [
              ['details', 'Details'],
              ['players', `Players (${roster.length})`],
              ['waiting', `Waiting (${waitlist.length})`],
              ['chat', 'Chat'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'details' ? (
          <div className="space-y-4">
            <section className="card p-4 space-y-3">
              <div className="space-y-1">
                <h2 className="text-subtitle font-bold text-ink">{venue?.name ?? 'Location'}</h2>
                {venueAddress ? <p className="text-body text-muted">{venueAddress}</p> : null}
                <p className="text-caption text-muted">
                  {session.hosted_venue_id
                    ? 'Community hosted · Does not reserve a court · Not an official club event. Community games do not affect leaderboards or ratings yet.'
                    : 'Community hosted · Picking a location does not reserve a court. Community games do not affect leaderboards or ratings yet.'}
                </p>
              </div>
              {embedUrl ? (
                <iframe
                  title="Event location map"
                  src={embedUrl}
                  className="h-52 w-full rounded-xl border border-line"
                  loading="lazy"
                />
              ) : null}
              {mapUrl ? (
                <a href={mapUrl} target="_blank" rel="noreferrer" className="btn-secondary min-h-12 inline-flex">
                  <MapPin size={16} aria-hidden /> Open directions <ExternalLink size={15} aria-hidden />
                </a>
              ) : null}
              {session.notes ? <p className="text-body text-ink whitespace-pre-wrap">{session.notes}</p> : null}
            </section>

            {/* Registration & payment section */}
            <section className="card p-4 space-y-3">
              <h2 className="text-subtitle font-bold text-ink">
                {myReg?.status === 'confirmed'
                  ? "You're confirmed!"
                  : myReg?.status === 'awaiting_confirmation'
                    ? 'Payment sent'
                    : myReg?.status === 'holding'
                      ? 'Finish payment'
                      : myReg?.status === 'waitlisted'
                        ? `On waiting list (#${myReg.waitlist_position ?? 1})`
                        : 'Join this session'}
              </h2>

              {myReg?.status === 'confirmed' ? (
                <p className="text-body text-ok font-semibold">See you on the court!</p>
              ) : myReg?.status === 'awaiting_confirmation' ? (
                <p className="text-body text-muted">
                  Reference sent ({myReg.payment_reference}). Waiting for the host to confirm.
                </p>
              ) : myReg?.status === 'holding' ? (
                <div className="space-y-3">
                  {fee > 0 ? (
                    <div className="space-y-2 text-body">
                      <p className="text-ink">
                        Amount to pay: <strong>{peso(fee)}</strong> (₱0 platform fee)
                      </p>
                      {acceptsCash ? (
                        <p className="text-muted">Cash at the court is accepted.</p>
                      ) : null}
                      {paymentMethods.length > 0 ? (
                        <div className="space-y-2">
                          <div className="flex flex-wrap gap-2">
                            {paymentMethods.map((pm) => (
                              <button
                                key={pm.id}
                                type="button"
                                aria-pressed={activeMethod?.id === pm.id}
                                onClick={() => setSelectedMethodId(pm.id)}
                                className={`control-feedback min-h-12 rounded-xl border px-3 text-body font-semibold ${
                                  activeMethod?.id === pm.id ? 'border-brand-700 bg-brand-50 text-ink' : 'border-field bg-white text-ink'
                                }`}
                              >
                                {pm.label}
                              </button>
                            ))}
                          </div>
                          {activeMethod ? (
                            <div className="rounded-xl border border-line p-3 space-y-2">
                              <p className="text-body font-semibold text-ink">{activeMethod.account_name}</p>
                              {activeMethod.account_number ? (
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-title font-bold tabular-nums">{activeMethod.account_number}</span>
                                  <button type="button" onClick={() => void copyNum(activeMethod.account_number!)} className="btn-secondary min-h-12">
                                    {copiedNum ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
                                    {copiedNum ? 'Copied' : 'Copy'}
                                  </button>
                                </div>
                              ) : null}
                              {activeMethod.qr_url ? (
                                <Photo src={activeMethod.qr_url} alt={`${activeMethod.label} QR`} fit="contain" className="h-48 w-48 rounded-lg border border-line bg-white" />
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  <form onSubmit={(e) => void handleSubmitPayment(e)} className="space-y-3">
                    <div>
                      <label className="label" htmlFor="hosted-pay-ref">Payment reference number</label>
                      <input
                        id="hosted-pay-ref"
                        className="input min-h-12"
                        value={paymentRef}
                        onChange={(e) => setPaymentRef(e.target.value)}
                        placeholder="e.g. 10023456789"
                        required
                      />
                    </div>
                    <PaymentProofPicker id="hosted-pay-proof" file={proofFile} onChange={setProofFile} disabled={busy} />
                    <button type="submit" disabled={busy} className="btn-primary min-h-12 w-full">
                      {busy ? 'Sending…' : 'Send payment reference'}
                    </button>
                  </form>
                </div>
              ) : canJoinNow ? (
                <button type="button" disabled={busy} onClick={() => void handleJoin()} className="btn-primary min-h-12 w-full">
                  <UserPlus size={18} aria-hidden />
                  {busy ? 'Joining…' : isFull ? 'Join waiting list' : 'Join this session'}
                </button>
              ) : isVenuePending ? (
                <p className="text-body text-muted">
                  Registration opens automatically once the club approves this venue.
                </p>
              ) : isVenueDeclined ? (
                <p className="text-body text-muted">
                  This session is not open for registration because the venue request was declined.
                </p>
              ) : null}
            </section>
          </div>
        ) : null}

        {tab === 'players' ? (
          <section className="card p-4 space-y-3">
            <h2 className="text-subtitle font-bold text-ink">Players ({roster.length})</h2>
            {roster.length === 0 ? (
              <p className="text-body text-muted">No confirmed players yet.</p>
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
        ) : null}

        {tab === 'waiting' ? (
          <section className="card p-4 space-y-3">
            <h2 className="text-subtitle font-bold text-ink">Waiting list ({waitlist.length})</h2>
            {waitlist.length === 0 ? (
              <p className="text-body text-muted">No one is waiting right now.</p>
            ) : (
              <ol className="space-y-2">
                {waitlist.map((player, idx) => (
                  <li key={player.id} className="flex items-center gap-2.5 rounded-xl border border-line bg-slate-50/70 px-3 py-2">
                    <span className="pill pill-warn tabular-nums">#{idx + 1}</span>
                    <span className="text-body font-semibold text-ink">{player.display_name}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        ) : null}

        {tab === 'chat' ? (
          canChat ? (
            <OpenPlayChatPanel openPlayId={session.id} />
          ) : (
            <section className="card p-4">
              <p className="text-body text-muted">Join and get confirmed to view and post in the group chat.</p>
            </section>
          )
        ) : null}
      </div>

      {canManage ? (
        <>
          <OpenPlayManagersModal
            open={managersOpen}
            session={session}
            onClose={() => setManagersOpen(false)}
          />
          <OpenPlayDoorModal
            open={doorOpen}
            session={session}
            onClose={() => setDoorOpen(false)}
            onUpdated={onReload}
          />
        </>
      ) : null}

      {showAuthDialog ? (
        <LoginPage
          dialog
          clubName="Community Open Play"
          clubLogoUrl={null}
          clubSlug=""
          bookingSummary={`${session.title} · ${fmtDateTimeRange(session.start_at, session.end_at)} (PH)`}
          onClose={() => setShowAuthDialog(false)}
          onAuthenticated={() => {
            setShowAuthDialog(false)
            void onReload()
          }}
        />
      ) : null}
    </PublicFrame>
  )
}
