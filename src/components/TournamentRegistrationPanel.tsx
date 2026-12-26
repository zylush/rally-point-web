import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, CreditCard, ShieldCheck, Ticket, Timer, UserPlus, Users, X } from 'lucide-react'
import { api } from '../lib/api'
import { isStructuredTeamFormat, registrationStatusMeta } from '../lib/tournamentFormats'
import { useModalDialog } from '../lib/useModalDialog'
import LoginPage from '../pages/LoginPage'
import { fmtDateTime, peso, timeLeftLabel } from '../types'
import type {
  CheckoutPaymentMethod,
  Profile,
  TournamentDetail,
  TournamentRegistration,
  TournamentRegistrationMode,
  TournamentRegistrationStatus,
  TournamentSummary,
} from '../types'
import { EventFeeBreakdown } from './EventFeeBreakdown'
import { PaymentProofPicker } from './PaymentProofPicker'
import { PaymentProofPreview } from './PaymentProofPreview'
import { Photo } from './Photo'

function countdownClock(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message : fallback
}

function registrationFeeSummary(tournament: TournamentSummary): string {
  const mode = tournament.fee_mode ?? 'free'
  const fee = Number(tournament.entry_fee_php ?? 0)
  if (mode === 'free' || fee <= 0) return 'Free'
  return mode === 'per_team' ? `${peso(fee)} / team` : `${peso(fee)} / player`
}

function useClipboardCopy() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [copyFailedKey, setCopyFailedKey] = useState<string | null>(null)

  useEffect(() => {
    if (!copiedKey && !copyFailedKey) return
    const timer = window.setTimeout(() => {
      setCopiedKey(null)
      setCopyFailedKey(null)
    }, 3500)
    return () => window.clearTimeout(timer)
  }, [copiedKey, copyFailedKey])

  async function copy(key: string, value: string, compact = false) {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error('No clipboard')
      const cleaned = compact ? value.replace(/\s+/g, '') : value.trim()
      await navigator.clipboard.writeText(cleaned)
      setCopyFailedKey(null)
      setCopiedKey(key)
    } catch {
      setCopiedKey(null)
      setCopyFailedKey(key)
    }
  }

  return { copiedKey, copyFailedKey, copy }
}

function TournamentRegisterModal({
  open,
  initialMode,
  tournament,
  clubName,
  clubSlug,
  isPublicView,
  onClose,
  onRegistered,
}: {
  open: boolean
  initialMode: 'default' | 'join_invite'
  tournament: TournamentSummary
  clubName?: string | null
  clubSlug: string
  isPublicView?: boolean
  onClose: () => void
  onRegistered: (registration: TournamentRegistration) => Promise<void> | void
}) {
  const isFixedDoubles =
    isStructuredTeamFormat(tournament.format) &&
    tournament.team_size === 2 &&
    tournament.team_mode === 'fixed'

  const [mode, setMode] = useState<TournamentRegistrationMode | 'join_invite'>(
    isFixedDoubles ? (initialMode === 'join_invite' ? 'join_invite' : 'create_invite') : 'solo',
  )
  const [teamName, setTeamName] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [partnerCode, setPartnerCode] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    setMode(isFixedDoubles ? (initialMode === 'join_invite' ? 'join_invite' : 'create_invite') : 'solo')
    setTeamName('')
    setInviteCode('')
    setPartnerCode('')
    setSaving(false)
    setError(null)
  }, [open, initialMode, isFixedDoubles, tournament.id])

  useModalDialog(open, {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: () => {
      if (!saving) onClose()
    },
    lockScroll: true,
  })

  if (!open) return null

  const modeBtn = (active: boolean) =>
    `control-feedback rounded-xl border px-3 py-2 text-left min-h-12 ${
      active
        ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700'
        : 'border-field bg-white text-ink'
    }`

  async function handleSubmit() {
    if (saving) return
    setError(null)
    if (mode === 'join_invite' && !inviteCode.trim()) {
      setError('Enter the team invite code from your partner.')
      return
    }
    if (mode === 'partner_code' && !partnerCode.trim()) {
      setError('Enter your partner’s BR- or RP- member code.')
      return
    }
    setSaving(true)
    try {
      const res =
        mode === 'join_invite'
          ? await api.joinTournamentInvite(inviteCode.trim(), clubSlug)
          : await api.registerForTournament(
              {
                tournament_id: tournament.id,
                mode,
                partner_member_code: mode === 'partner_code' ? partnerCode.trim() : null,
                team_name:
                  mode === 'create_invite' || mode === 'partner_code'
                    ? teamName.trim() || null
                    : null,
              },
              clubSlug,
            )
      await onRegistered(res.registration)
    } catch (cause) {
      setError(errorMessage(cause, 'Could not complete your registration.'))
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tournament-register-modal-title"
        tabIndex={-1}
        className="play-dialog rounded-t-3xl sm:rounded-2xl"
      >
        <div className="play-dialog-head">
          <div>
            <h2 id="tournament-register-modal-title" className="text-title font-bold text-ink">
              Register for {tournament.division_label ?? tournament.title}
            </h2>
            <p className="text-body text-muted">
              Entry fee: {registrationFeeSummary(tournament)}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Close registration form"
            className="control-feedback inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink"
          >
            <X size={20} aria-hidden />
          </button>
        </div>

        <div className="play-dialog-body space-y-4">
          {isPublicView ? (
            <p className="notice text-body text-slate-700" role="note">
              Signing up automatically adds you as a player at {clubName ?? 'this club'} if you haven&apos;t joined yet.
            </p>
          ) : null}

          {isFixedDoubles ? (
            <>
              <div className="space-y-2">
                <p id="reg-mode-label" className="label">How are you entering?</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-labelledby="reg-mode-label">
                  <button
                    type="button"
                    aria-pressed={mode === 'create_invite'}
                    onClick={() => { setMode('create_invite'); setError(null) }}
                    className={modeBtn(mode === 'create_invite')}
                  >
                    <span className="block text-subtitle font-semibold">Create team invite</span>
                    <span className="block text-body text-muted">Get a TM- code for your partner</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={mode === 'join_invite'}
                    onClick={() => { setMode('join_invite'); setError(null) }}
                    className={modeBtn(mode === 'join_invite')}
                  >
                    <span className="block text-subtitle font-semibold">Join invite code</span>
                    <span className="block text-body text-muted">Enter your partner&apos;s TM- code</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={mode === 'partner_code'}
                    onClick={() => { setMode('partner_code'); setError(null) }}
                    className={modeBtn(mode === 'partner_code')}
                  >
                    <span className="block text-subtitle font-semibold">Enter partner code</span>
                    <span className="block text-body text-muted">Register both players by BR-/RP- code</span>
                  </button>
                  {tournament.allow_free_agents !== false ? (
                    <button
                      type="button"
                      aria-pressed={mode === 'free_agent'}
                      onClick={() => { setMode('free_agent'); setError(null) }}
                      className={modeBtn(mode === 'free_agent')}
                    >
                      <span className="block text-subtitle font-semibold">Find a partner (Free agent)</span>
                      <span className="block text-body text-muted">Staff can pair you before draw</span>
                    </button>
                  ) : null}
                </div>
              </div>

              {mode === 'join_invite' ? (
                <div>
                  <label className="label" htmlFor="reg-invite-code">Team invite code</label>
                  <input
                    id="reg-invite-code"
                    className="input uppercase"
                    placeholder="TM-XXXXXX"
                    maxLength={24}
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                  />
                </div>
              ) : null}

              {mode === 'partner_code' ? (
                <div>
                  <label className="label" htmlFor="reg-partner-code">Partner member code</label>
                  <input
                    id="reg-partner-code"
                    className="input uppercase"
                    placeholder="BR-0001 or RP-0001"
                    maxLength={24}
                    value={partnerCode}
                    onChange={(e) => setPartnerCode(e.target.value)}
                  />
                </div>
              ) : null}

              {(mode === 'create_invite' || mode === 'partner_code') ? (
                <div>
                  <label className="label" htmlFor="reg-team-name">Team name (optional)</label>
                  <input
                    id="reg-team-name"
                    className="input"
                    placeholder="Davao Smashers"
                    maxLength={80}
                    value={teamName}
                    onChange={(e) => setTeamName(e.target.value)}
                  />
                </div>
              ) : null}

              {mode === 'free_agent' ? (
                <p className="text-body text-muted">
                  You&apos;ll be listed in the free-agent pool for this division so club staff can pair you with another waiting player.
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-body text-ink">
              {tournament.team_size === 2
                ? 'You are signing up as an individual player for randomized doubles pairs in this division.'
                : 'Confirm your individual entry for this division.'}
            </p>
          )}
        </div>

        <div className="play-dialog-foot space-y-2">
          {error ? <p role="alert" className="text-body font-semibold text-red-700">{error}</p> : null}
          <button
            type="button"
            disabled={saving}
            aria-busy={saving}
            onClick={() => void handleSubmit()}
            className="btn-primary max-sm:w-full"
          >
            <Check size={18} aria-hidden />
            {saving
              ? 'Submitting…'
              : mode === 'join_invite'
                ? 'Join team'
                : mode === 'create_invite'
                  ? 'Create team invite'
                  : mode === 'free_agent'
                    ? 'Join as free agent'
                    : 'Confirm registration'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function TournamentPaymentModal({
  open,
  registration,
  paymentMethods,
  clubSlug,
  clubId,
  userId,
  onClose,
  onSubmitted,
}: {
  open: boolean
  registration: TournamentRegistration | null
  paymentMethods: CheckoutPaymentMethod[]
  clubSlug: string
  clubId?: string
  userId?: string
  onClose: () => void
  onSubmitted: () => Promise<void> | void
}) {
  const [selectedMethodId, setSelectedMethodId] = useState('')
  const [reference, setReference] = useState('')
  const [proofFile, setProofFile] = useState<File | null>(null)
  const [qrFailed, setQrFailed] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const { copiedKey, copyFailedKey, copy } = useClipboardCopy()

  useEffect(() => {
    if (!open || !registration?.hold_expires_at) return
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [open, registration?.hold_expires_at])

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    setSelectedMethodId(registration?.payment_method_id ?? paymentMethods[0]?.id ?? '')
    setReference(registration?.payment_reference ?? '')
    setProofFile(null)
    setQrFailed(null)
    setSaving(false)
    setError(null)
  }, [open, registration, paymentMethods])

  useModalDialog(open, {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: () => {
      if (!saving) onClose()
    },
    lockScroll: true,
  })

  if (!open || !registration) return null

  const activeMethod = paymentMethods.find((m) => m.id === selectedMethodId) ?? paymentMethods[0] ?? null
  const qrBroken = Boolean(activeMethod?.qr_url) && qrFailed === activeMethod?.qr_url
  const holdLeftMs = registration.hold_expires_at ? new Date(registration.hold_expires_at).getTime() - now : null
  const platFee = Number(registration.platform_fee_php ?? 0)
  const entryFeeOnly = Math.max(0, Number(registration.fee_amount ?? 0) - platFee)

  async function submit() {
    if (saving || !registration) return
    const cleanRef = reference.trim()
    if (cleanRef.length < 2 || cleanRef.length > 80) {
      setError('Enter your payment reference number (2 to 80 characters).')
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (proofFile) {
        await api.submitTournamentPayment(
          registration.id,
          cleanRef,
          activeMethod?.id ?? null,
          clubSlug,
          proofFile,
          clubId,
          userId,
        )
      } else {
        await api.submitTournamentPayment(
          registration.id,
          cleanRef,
          activeMethod?.id ?? null,
          clubSlug,
        )
      }
      await onSubmitted()
    } catch (cause) {
      setError(errorMessage(cause, 'Could not submit payment reference.'))
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tournament-payment-modal-title"
        tabIndex={-1}
        className="play-dialog rounded-t-3xl sm:rounded-2xl"
      >
        <div className="play-dialog-head">
          <div>
            <h2 id="tournament-payment-modal-title" className="text-title font-bold text-ink">
              Submit tournament payment
            </h2>
            <p className="text-body text-muted">
              Amount due: <strong className="text-ink">{peso(registration.fee_amount)}</strong>
              {holdLeftMs != null && holdLeftMs > 0 ? (
                <span className="ml-2 inline-flex items-center gap-1 font-semibold tabular-nums text-amber-900">
                  <Timer size={15} aria-hidden /> {countdownClock(holdLeftMs)} left
                </span>
              ) : holdLeftMs != null ? (
                <span className="ml-2 font-semibold text-red-700">Hold expired</span>
              ) : null}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Close payment form"
            className="control-feedback inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink"
          >
            <X size={20} aria-hidden />
          </button>
        </div>

        <div className="play-dialog-body space-y-4">
          <EventFeeBreakdown
            eventFee={entryFeeOnly}
            platformFee={platFee}
            eventLabel="Entry fee"
          />
          <p className="text-body text-muted">Paid directly to the club.</p>

          {paymentMethods.length > 0 ? (
            <div className="space-y-3">
              {paymentMethods.length > 1 ? (
                <div className="flex flex-wrap gap-2" role="group" aria-label="Payment method">
                  {paymentMethods.map((pm) => {
                    const selected = activeMethod?.id === pm.id
                    return (
                      <button
                        key={pm.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSelectedMethodId(pm.id)}
                        className={`control-feedback rounded-xl border px-3 py-2 min-h-12 text-subtitle font-semibold ${
                          selected
                            ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700'
                            : 'border-field bg-white text-ink'
                        }`}
                      >
                        {pm.label}
                      </button>
                    )
                  })}
                </div>
              ) : null}

              {activeMethod ? (
                <div className="rounded-xl border-2 border-line p-3 sm:flex sm:items-start sm:gap-x-5">
                  <div className="min-w-0 space-y-2 sm:flex-1">
                    <p className="text-title font-extrabold text-ink">{activeMethod.label}</p>
                    {qrBroken ? (
                      <p className="notice notice-warn text-body font-semibold">
                        {activeMethod.account_number
                          ? `The QR code did not load. Send ${peso(registration.fee_amount)} to the number below.`
                          : `The QR code did not load. Ask the desk for the club's ${activeMethod.label} number.`}
                      </p>
                    ) : null}
                    {activeMethod.account_name ? (
                      <div>
                        <p className="text-body text-muted">Account name</p>
                        <p className="text-subtitle font-bold break-words text-ink">{activeMethod.account_name}</p>
                      </div>
                    ) : null}
                    {activeMethod.account_number ? (
                      <div>
                        <p className="text-body text-muted">Number to send to</p>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-heading-2 font-bold tabular-nums tracking-wide text-ink">
                            {activeMethod.account_number}
                          </span>
                          <button
                            type="button"
                            onClick={() => void copy('pay-num', activeMethod.account_number ?? '', true)}
                            className="btn-secondary gap-1.5"
                          >
                            {copiedKey === 'pay-num' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
                            {copiedKey === 'pay-num' ? 'Copied' : 'Copy'}
                          </button>
                          <span
                            role="status"
                            className={copyFailedKey === 'pay-num' ? 'basis-full text-body font-semibold text-red-700' : 'sr-only'}
                          >
                            {copiedKey === 'pay-num'
                              ? 'Account number copied.'
                              : copyFailedKey === 'pay-num'
                                ? 'Copy failed on this device. Type the number directly into your payment app.'
                                : ''}
                          </span>
                        </div>
                      </div>
                    ) : null}
                  </div>
                  {activeMethod.qr_url ? (
                    <Photo
                      src={activeMethod.qr_url}
                      alt={`${activeMethod.label} QR code to pay ${activeMethod.account_name ?? 'the club'}`}
                      fit="contain"
                      priority
                      onError={() => setQrFailed(activeMethod.qr_url ?? null)}
                      className="mx-auto mt-3 aspect-square w-full max-w-60 rounded-lg border border-line bg-white sm:mx-0 sm:mt-0 sm:w-48 sm:shrink-0"
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="notice text-body text-slate-700" role="note">
              Ask the club desk for their GCash or Maya account details, then enter your reference number below.
            </p>
          )}

          <div>
            <label className="label" htmlFor="tournament-payment-ref">Payment reference number</label>
            <input
              id="tournament-payment-ref"
              className="input"
              placeholder="e.g. GCASH-1234567890"
              minLength={2}
              maxLength={80}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </div>

          <PaymentProofPicker
            id="tournament-payment-proof"
            file={proofFile}
            onChange={setProofFile}
            disabled={saving}
          />
        </div>

        <div className="play-dialog-foot space-y-2">
          {error ? <p role="alert" className="text-body font-semibold text-red-700">{error}</p> : null}
          <button
            type="button"
            disabled={saving || (holdLeftMs != null && holdLeftMs <= 0)}
            aria-busy={saving}
            onClick={() => void submit()}
            className="btn-primary max-sm:w-full"
          >
            <Check size={18} aria-hidden />
            {saving ? 'Sending…' : 'Submit payment reference'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function TournamentRegistrationBanner({
  detail,
  clubSlug,
  user,
  onUpdated,
  onToast,
  isPublicView = false,
}: {
  detail: TournamentDetail
  clubSlug: string
  user: Profile | null
  onUpdated: () => Promise<void> | void
  onToast?: (message: string) => void
  isPublicView?: boolean
}) {
  const { tournament } = detail
  const [registerOpen, setRegisterOpen] = useState<'default' | 'join_invite' | null>(null)
  const [paymentModalReg, setPaymentModalReg] = useState<TournamentRegistration | null>(null)
  const [showAuthDialog, setShowAuthDialog] = useState(false)
  const [claimBusy, setClaimBusy] = useState(false)
  const [claimError, setClaimError] = useState<string | null>(null)
  const [confirmWithdraw, setConfirmWithdraw] = useState(false)
  const [withdrawBusy, setWithdrawBusy] = useState(false)
  const [withdrawError, setWithdrawError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const { copiedKey, copyFailedKey, copy } = useClipboardCopy()

  useEffect(() => {
    setConfirmWithdraw(false)
    setWithdrawError(null)
    setClaimError(null)
  }, [tournament.id, detail.my_registration?.id, detail.my_registration?.status])

  const myReg = detail.my_registration ?? null
  const expiredRefreshKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (myReg?.status !== 'pending_payment' && myReg?.status !== 'offered') return
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [myReg?.status])

  useEffect(() => {
    if (myReg?.status !== 'awaiting_confirmation') return
    const poll = window.setInterval(() => void onUpdated(), 15000)
    return () => window.clearInterval(poll)
  }, [myReg?.status, onUpdated])

  useEffect(() => {
    if (!myReg) return
    const holdDeadline = myReg.status === 'pending_payment' ? myReg.hold_expires_at : null
    const offerDeadline = myReg.status === 'offered' ? myReg.offer_expires_at : null
    const deadline = holdDeadline ?? offerDeadline
    if (!deadline) return
    const remaining = new Date(deadline).getTime() - now
    if (remaining > 0) return
    const key = `${myReg.id}:${myReg.status}:${deadline}`
    if (expiredRefreshKeyRef.current === key) return
    expiredRefreshKeyRef.current = key
    void onUpdated()
  }, [myReg, now, onUpdated])

  if (tournament.status !== 'setup') return null
  if (!tournament.registration_open && !myReg) return null

  const isTeamSlot = isStructuredTeamFormat(tournament.format) && tournament.team_size === 2
  const isFixedDoubles = isTeamSlot && tournament.team_mode === 'fixed'
  const feeMode = tournament.fee_mode ?? 'free'
  const feePhp = Number(tournament.entry_fee_php ?? 0)
  const platformFeePhp = Number(tournament.platform_fee_php ?? 0)
  const isPaid = (feeMode !== 'free' && feePhp > 0) || platformFeePhp > 0
  const occupiedSlots = tournament.occupied_slots ?? tournament.confirmed_slots ?? 0
  const spotsLeft = tournament.max_entries == null ? null : (tournament.spots_left ?? Math.max(tournament.max_entries - occupiedSlots, 0))
  const isFull = spotsLeft != null && spotsLeft <= 0
  const holdLeftMs = myReg?.hold_expires_at ? new Date(myReg.hold_expires_at).getTime() - now : null
  const offerLeftMs = myReg?.offer_expires_at ? new Date(myReg.offer_expires_at).getTime() - now : null
  const hasActiveReg =
    myReg !== null && myReg.status !== 'cancelled' && myReg.status !== 'rejected' && myReg.status !== 'expired'

  async function handleRegistered(createdReg: TournamentRegistration) {
    setRegisterOpen(null)
    await onUpdated()
    if (createdReg.status === 'pending_payment') {
      setPaymentModalReg(createdReg)
      onToast?.('Registered! Submit your payment reference to confirm your spot.')
    } else if (createdReg.status === 'pending_partner') {
      onToast?.(
        createdReg.is_free_agent
          ? 'Added to the free-agent pool for this division.'
          : 'Team invite created! Share your code with your partner.',
      )
    } else if (createdReg.status === 'waitlisted') {
      onToast?.('Added to the waitlist.')
    } else {
      onToast?.("You're registered!")
    }
  }

  async function handlePaymentSubmitted() {
    setPaymentModalReg(null)
    await onUpdated()
    onToast?.('Payment reference sent! Waiting for club confirmation.')
  }

  async function handleWithdraw() {
    if (!myReg || withdrawBusy) return
    setWithdrawBusy(true)
    setWithdrawError(null)
    try {
      await api.withdrawTournamentRegistration(myReg.id, clubSlug)
      setConfirmWithdraw(false)
      await onUpdated()
      onToast?.('Registration withdrawn.')
    } catch (cause) {
      setWithdrawError(errorMessage(cause, 'Could not withdraw registration.'))
    } finally {
      setWithdrawBusy(false)
    }
  }

  async function handleClaimOffer() {
    if (!myReg || claimBusy || typeof api.claimTournamentOffer !== 'function') return
    setClaimBusy(true)
    setClaimError(null)
    try {
      const res = await api.claimTournamentOffer(myReg.id, clubSlug)
      await onUpdated()
      if (res.registration.status === 'pending_payment') {
        setPaymentModalReg(res.registration)
        onToast?.('Place held for 15 minutes. Complete your payment reference below.')
      } else {
        onToast?.('Your spot is confirmed!')
      }
    } catch (cause) {
      setClaimError(errorMessage(cause, 'Could not claim this offer.'))
      await onUpdated()
    } finally {
      setClaimBusy(false)
    }
  }

  const activeBadge = myReg ? registrationStatusMeta(myReg) : null

  return (
    <>
      <section className="card p-4 space-y-3" aria-label="Tournament registration">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`pill ${tournament.registration_open ? 'pill-ok' : 'bg-slate-200 text-slate-800'}`}>
              {tournament.registration_open ? 'Registration open' : 'Registration closed'}
            </span>
            <span className="pill bg-slate-100 text-ink font-semibold">
              {registrationFeeSummary(tournament)}
            </span>
            <span className="pill bg-slate-100 text-ink">
              {tournament.eligibility === 'members_only' ? 'Club members only' : 'Open to everyone'}
            </span>
          </div>
          {tournament.max_entries != null ? (
            <span className="text-body font-semibold text-muted tabular-nums">
              {isFull
                ? `0 ${isTeamSlot ? 'teams' : 'places'} left (${occupiedSlots} / ${tournament.max_entries})`
                : `${spotsLeft} ${isTeamSlot ? (spotsLeft === 1 ? 'team' : 'teams') : (spotsLeft === 1 ? 'place' : 'places')} left (${occupiedSlots} / ${tournament.max_entries})`}
            </span>
          ) : null}
        </div>

        <div className="space-y-1">
          {isPaid ? (
            <EventFeeBreakdown
              eventFee={feePhp}
              platformFee={platformFeePhp}
              eventLabel={feeMode === 'per_team' ? 'Entry fee (per team)' : 'Entry fee (per player)'}
            />
          ) : null}
          {isFull && tournament.waitlist_enabled !== false ? (
            <p className="text-body font-semibold text-amber-800">
              Division is full · Waitlist open ({tournament.waitlist_count ?? 0} waiting)
            </p>
          ) : null}
          {tournament.registration_opens_at || tournament.registration_closes_at ? (
            <p className="text-body text-muted">
              {tournament.registration_opens_at ? `Opens ${fmtDateTime(tournament.registration_opens_at)} (PH)` : ''}
              {tournament.registration_opens_at && tournament.registration_closes_at ? ' · ' : ''}
              {tournament.registration_closes_at ? `Deadline ${fmtDateTime(tournament.registration_closes_at)} (PH)` : ''}
            </p>
          ) : null}
        </div>

        {!user ? (
          <div className="action-row pt-1">
            <button
              type="button"
              onClick={() => setShowAuthDialog(true)}
              className="btn-primary min-h-13"
            >
              <UserPlus size={18} aria-hidden />
              {isFull && tournament.waitlist_enabled !== false ? 'Join waitlist' : 'Sign in to register'}
            </button>
          </div>
        ) : user.role === 'superadmin' ? (
          <p className="notice text-body text-slate-700" role="note">
            Platform accounts cannot register as players.
          </p>
        ) : hasActiveReg && myReg && activeBadge ? (
          <div className="rounded-xl border border-line bg-slate-50/70 p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`pill ${activeBadge.className}`}>{activeBadge.label}</span>
              <span className="text-body font-semibold text-ink">
                {myReg.fee_amount > 0 ? peso(myReg.fee_amount) : 'Free'}
              </span>
            </div>

            <div className="space-y-1 text-body text-ink">
              {myReg.team_name ? (
                <p>
                  <span className="text-muted">Team: </span>
                  <strong>{myReg.team_name}</strong>
                </p>
              ) : null}
              {myReg.partner_name ? (
                <p>
                  <span className="text-muted">Partner: </span>
                  <strong>{myReg.partner_name}</strong>
                  {myReg.partner_code ? ` (${myReg.partner_code})` : ''}
                </p>
              ) : null}
              {myReg.status === 'pending_partner' && myReg.invite_code ? (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-muted">Invite code:</span>
                  <span className="text-title font-extrabold tabular-nums tracking-wide text-ink">
                    {myReg.invite_code}
                  </span>
                  <button
                    type="button"
                    onClick={() => void copy('invite-code', myReg.invite_code ?? '', false)}
                    className="btn-secondary gap-1.5"
                  >
                    {copiedKey === 'invite-code' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
                    {copiedKey === 'invite-code' ? 'Copied' : 'Copy invite code'}
                  </button>
                  <span
                    role="status"
                    className={copyFailedKey === 'invite-code' ? 'basis-full text-body font-semibold text-red-700' : 'sr-only'}
                  >
                    {copiedKey === 'invite-code'
                      ? 'Invite code copied.'
                      : copyFailedKey === 'invite-code'
                        ? 'Copy failed on this device. Share the code manually.'
                        : ''}
                  </span>
                </div>
              ) : null}
              {myReg.status === 'pending_payment' && holdLeftMs != null ? (
                <p className={`flex items-center gap-1.5 text-body font-bold ${holdLeftMs > 0 ? 'text-amber-900' : 'text-red-700'}`}>
                  <Timer size={16} aria-hidden />
                  {holdLeftMs > 0 ? `${countdownClock(holdLeftMs)} left to pay before your place is released` : 'Your 15-minute hold expired — refreshing…'}
                </p>
              ) : null}
              {myReg.status === 'offered' ? (
                <div className="space-y-1">
                  <p className="text-body font-semibold text-brand-900">
                    A place opened for you!
                    {offerLeftMs != null && offerLeftMs > 0 ? ` ${timeLeftLabel(offerLeftMs)} left to claim.` : ''}
                  </p>
                  <p className="text-body text-muted">
                    {myReg.fee_amount > 0
                      ? `Claim now to hold the place for 15 minutes and pay ${peso(myReg.fee_amount)}.`
                      : 'Claim now to confirm your free entry.'}
                  </p>
                </div>
              ) : null}
              {myReg.status === 'awaiting_confirmation' ? (
                <div className="space-y-2">
                  <p className="text-body text-muted">
                    Reference <strong className="text-ink">{myReg.payment_reference}</strong> · Club staff are reviewing your payment reference.
                  </p>
                  {myReg.payment_proof_path ? (
                    <PaymentProofPreview path={myReg.payment_proof_path} label="Your uploaded receipt" />
                  ) : null}
                </div>
              ) : null}
            </div>

            {claimError ? (
              <p role="alert" className="text-body font-semibold text-red-700">{claimError}</p>
            ) : null}
            {withdrawError ? (
              <p role="alert" className="text-body font-semibold text-red-700">{withdrawError}</p>
            ) : null}

            <div className="action-row">
              {myReg.status === 'offered' ? (
                <button
                  type="button"
                  disabled={claimBusy}
                  aria-busy={claimBusy}
                  onClick={() => void handleClaimOffer()}
                  className="btn-primary min-h-13"
                >
                  <Check size={18} aria-hidden />
                  {claimBusy ? 'Claiming…' : myReg.fee_amount > 0 ? 'Claim place & pay' : 'Confirm my place'}
                </button>
              ) : null}
              {myReg.status === 'pending_payment' ? (
                <button
                  type="button"
                  onClick={() => setPaymentModalReg(myReg)}
                  className="btn-primary min-h-13"
                >
                  <CreditCard size={18} aria-hidden />
                  Pay &amp; submit reference
                </button>
              ) : null}

              {myReg.status === 'awaiting_confirmation' ? null : confirmWithdraw ? (
                <>
                  <button
                    type="button"
                    disabled={withdrawBusy}
                    aria-busy={withdrawBusy}
                    onClick={() => void handleWithdraw()}
                    className="btn-primary btn-primary-danger"
                  >
                    {withdrawBusy ? 'Withdrawing…' : 'Confirm withdraw'}
                  </button>
                  <button
                    type="button"
                    disabled={withdrawBusy}
                    onClick={() => setConfirmWithdraw(false)}
                    className="btn-secondary"
                  >
                    Keep
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={withdrawBusy}
                  onClick={() => setConfirmWithdraw(true)}
                  className="btn-compact btn-compact-danger"
                >
                  {myReg.status === 'offered' ? 'Decline offer' : 'Withdraw registration'}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {myReg?.status === 'rejected' ? (
              <div className="notice notice-warn space-y-1" role="note">
                <p className="text-body font-semibold">Your previous registration was declined.</p>
                {myReg.decision_reason ? <p className="text-body">{myReg.decision_reason}</p> : null}
              </div>
            ) : null}
            {myReg?.status === 'expired' ? (
              <div className="notice notice-warn" role="note">
                <p className="text-body font-semibold">Your previous hold or offer ran out of time.</p>
              </div>
            ) : null}
            {tournament.registration_open ? (
              <div className="action-row">
                <button
                  type="button"
                  onClick={() => setRegisterOpen('default')}
                  className="btn-primary min-h-13"
                >
                  <UserPlus size={18} aria-hidden />
                  Register for this division
                </button>
                {isFixedDoubles ? (
                  <button
                    type="button"
                    onClick={() => setRegisterOpen('join_invite')}
                    className="btn-secondary"
                  >
                    <Ticket size={18} aria-hidden />
                    Join with invite code
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </section>

      <TournamentRegisterModal
        open={registerOpen !== null}
        initialMode={registerOpen ?? 'default'}
        tournament={tournament}
        clubName={detail.club?.name}
        clubSlug={clubSlug}
        isPublicView={isPublicView}
        onClose={() => setRegisterOpen(null)}
        onRegistered={handleRegistered}
      />

      <TournamentPaymentModal
        open={paymentModalReg !== null}
        registration={paymentModalReg}
        paymentMethods={detail.payment_methods ?? []}
        clubSlug={clubSlug}
        clubId={detail.club?.id}
        userId={user?.id}
        onClose={() => setPaymentModalReg(null)}
        onSubmitted={handlePaymentSubmitted}
      />

      {showAuthDialog ? (
        <LoginPage
          dialog
          clubName={detail.club?.name}
          clubLogoUrl={detail.club?.logo_url}
          clubSlug={clubSlug}
          bookingSummary={tournament.division_label ?? tournament.title}
          onClose={() => setShowAuthDialog(false)}
          onAuthenticated={() => {
            setShowAuthDialog(false)
            void onUpdated()
          }}
        />
      ) : null}
    </>
  )
}

type QueueFilter = 'all' | 'review' | 'waitlist' | 'free_agents' | 'confirmed'

export function StaffRegistrationQueueCard({
  tournament,
  registrations,
  clubSlug,
  onDecisionApplied,
  onToast,
}: {
  tournament: TournamentSummary
  registrations: TournamentRegistration[]
  clubSlug: string
  onDecisionApplied: (updatedDetail: TournamentDetail) => Promise<void> | void
  onToast: (message: string) => void
}) {
  const [filter, setFilter] = useState<QueueFilter>('all')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [fa1Id, setFa1Id] = useState('')
  const [fa2Id, setFa2Id] = useState('')
  const [pairTeamName, setPairTeamName] = useState('')

  const visible = tournament.status === 'setup' && (Boolean(tournament.registration_open) || registrations.length > 0)

  const counts = useMemo(() => {
    let review = 0
    let waitlist = 0
    let freeAgents = 0
    let confirmed = 0
    for (const r of registrations) {
      if (r.status === 'awaiting_confirmation' || r.status === 'pending_payment' || r.status === 'offered') review += 1
      if (r.status === 'waitlisted') waitlist += 1
      if (r.is_free_agent && r.status === 'pending_partner') freeAgents += 1
      if (r.status === 'confirmed') confirmed += 1
    }
    return { review, waitlist, freeAgents, confirmed }
  }, [registrations])

  const freeAgents = useMemo(
    () => registrations.filter((r) => r.is_free_agent && r.status === 'pending_partner'),
    [registrations],
  )

  const filtered = useMemo(() => {
    if (filter === 'review') {
      return registrations.filter((r) => r.status === 'awaiting_confirmation' || r.status === 'pending_payment' || r.status === 'offered')
    }
    if (filter === 'waitlist') return registrations.filter((r) => r.status === 'waitlisted')
    if (filter === 'free_agents') {
      return registrations.filter((r) => r.is_free_agent && r.status === 'pending_partner')
    }
    if (filter === 'confirmed') return registrations.filter((r) => r.status === 'confirmed')
    return registrations
  }, [registrations, filter])

  if (!visible) return null

  async function decide(
    reg: TournamentRegistration,
    decision: 'confirm' | 'promote' | 'reject',
    reason: string | null,
    successToast: string,
  ) {
    if (busyId || typeof api.decideTournamentRegistration !== 'function') return
    setBusyId(`${decision}-${reg.id}`)
    setError(null)
    try {
      const res = await api.decideTournamentRegistration(reg.id, decision, reason, clubSlug)
      setRejectingId(null)
      setRejectReason('')
      await onDecisionApplied(res.detail)
      onToast(successToast)
    } catch (cause) {
      setError(errorMessage(cause, 'Could not update registration.'))
    } finally {
      setBusyId(null)
    }
  }

  async function handlePairFreeAgents() {
    if (busyId || typeof api.pairTournamentFreeAgents !== 'function') return
    if (!fa1Id || !fa2Id || fa1Id === fa2Id) {
      setError('Select two different free agents to pair.')
      return
    }
    setBusyId('pair-free-agents')
    setError(null)
    try {
      const res = await api.pairTournamentFreeAgents(
        tournament.id,
        fa1Id,
        fa2Id,
        pairTeamName.trim() || null,
        clubSlug,
      )
      setFa1Id('')
      setFa2Id('')
      setPairTeamName('')
      await onDecisionApplied(res.detail)
      onToast('Free agents paired.')
    } catch (cause) {
      setError(errorMessage(cause, 'Could not pair free agents.'))
    } finally {
      setBusyId(null)
    }
  }

  const filterButtons: { key: QueueFilter; label: string }[] = [
    { key: 'all', label: `All (${registrations.length})` },
    { key: 'review', label: `To confirm (${counts.review})` },
    { key: 'waitlist', label: `Waitlist (${counts.waitlist})` },
    { key: 'free_agents', label: `Free agents (${counts.freeAgents})` },
    { key: 'confirmed', label: `Confirmed (${counts.confirmed})` },
  ]

  const canDecide = typeof api.decideTournamentRegistration === 'function'

  return (
    <section className="card p-4 space-y-3" aria-labelledby="reg-queue-heading">
      <div className="flex items-start gap-2.5">
        <ShieldCheck size={20} className="shrink-0 text-brand-700 mt-0.5" aria-hidden />
        <div>
          <h2 id="reg-queue-heading" className="text-subtitle font-semibold text-ink">
            Player registrations ({registrations.length})
          </h2>
          <p className="text-body text-muted">
            Review payment references, promote waitlisted players, and pair free agents before starting.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter registrations">
        {filterButtons.map((btn) => (
          <button
            key={btn.key}
            type="button"
            aria-pressed={filter === btn.key}
            onClick={() => setFilter(btn.key)}
            className={`control-feedback rounded-xl border px-3 py-2 min-h-12 text-body font-semibold ${
              filter === btn.key
                ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700'
                : 'border-line bg-white text-ink'
            }`}
          >
            {btn.label}
          </button>
        ))}
      </div>

      {freeAgents.length >= 2 && typeof api.pairTournamentFreeAgents === 'function' ? (
        <div className="rounded-xl border border-line bg-slate-50/70 p-3 space-y-2">
          <div className="flex items-center gap-2">
            <Users size={16} className="text-brand-700" aria-hidden />
            <p className="text-body font-semibold text-ink">Pair free agents</p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor={`fa-1-${tournament.id}`}>Free agent 1</label>
              <select
                id={`fa-1-${tournament.id}`}
                aria-label="Free agent 1"
                className="input"
                value={fa1Id}
                onChange={(e) => setFa1Id(e.target.value)}
              >
                <option value="">Select player 1…</option>
                {freeAgents.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.member_name} ({r.member_code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor={`fa-2-${tournament.id}`}>Free agent 2</label>
              <select
                id={`fa-2-${tournament.id}`}
                aria-label="Free agent 2"
                className="input"
                value={fa2Id}
                onChange={(e) => setFa2Id(e.target.value)}
              >
                <option value="">Select player 2…</option>
                {freeAgents
                  .filter((r) => r.id !== fa1Id)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.member_name} ({r.member_code})
                    </option>
                  ))}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <input
              type="text"
              aria-label="Paired team name (optional)"
              placeholder="Team name (optional)"
              maxLength={80}
              className="input min-w-0 flex-1"
              value={pairTeamName}
              onChange={(e) => setPairTeamName(e.target.value)}
            />
            <button
              type="button"
              disabled={!fa1Id || !fa2Id || Boolean(busyId)}
              aria-busy={busyId === 'pair-free-agents'}
              onClick={() => void handlePairFreeAgents()}
              className="btn-secondary shrink-0"
            >
              Pair free agents
            </button>
          </div>
        </div>
      ) : null}

      {error ? <p role="alert" className="text-body font-semibold text-red-700">{error}</p> : null}

      {filtered.length === 0 ? (
        <p className="text-body text-muted">
          {registrations.length === 0 ? 'No player registrations yet.' : 'No registrations in this view.'}
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {filtered.map((reg) => {
            const badge = registrationStatusMeta(reg)
            const isRejecting = rejectingId === reg.id
            const status: TournamentRegistrationStatus = reg.status
            const canConfirm = status === 'awaiting_confirmation' || status === 'pending_payment'
            const canPromote = status === 'waitlisted' || status === 'offered'
            const canDecline = canConfirm || status === 'offered'
            const canRemove =
              status === 'confirmed' ||
              status === 'pending_partner' ||
              status === 'waitlisted' ||
              status === 'awaiting_confirmation' ||
              status === 'pending_payment' ||
              status === 'offered'

            return (
              <li key={reg.id} className="p-3 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-subtitle font-semibold text-ink">
                      {reg.member_name}
                      {reg.member_code ? <span className="text-body font-normal text-muted"> ({reg.member_code})</span> : null}
                      {reg.partner_name ? (
                        <>
                          {' & '}
                          {reg.partner_name}
                          {reg.partner_code ? <span className="text-body font-normal text-muted"> ({reg.partner_code})</span> : null}
                        </>
                      ) : null}
                    </p>
                    {reg.team_name ? (
                      <p className="text-body text-muted">Team: <strong className="text-ink">{reg.team_name}</strong></p>
                    ) : null}
                    {reg.payment_reference ? (
                      <p className="text-body text-ink">
                        Ref: <strong className="tabular-nums">{reg.payment_reference}</strong>
                      </p>
                    ) : null}
                    {reg.payment_proof_path ? (
                      <div className="pt-1">
                        <PaymentProofPreview path={reg.payment_proof_path} label={`Receipt from ${reg.member_name}`} />
                      </div>
                    ) : null}
                    {reg.status === 'pending_partner' && reg.invite_code ? (
                      <p className="text-body text-muted">Invite: {reg.invite_code}</p>
                    ) : null}
                    {reg.status === 'offered' && reg.offer_expires_at ? (
                      <p className="text-body text-muted">
                        Offer ends in {timeLeftLabel(Math.max(0, new Date(reg.offer_expires_at).getTime() - Date.now()))}
                      </p>
                    ) : null}
                    {reg.decision_reason && reg.status === 'rejected' ? (
                      <p className="text-body text-muted">Reason: {reg.decision_reason}</p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {reg.fee_amount > 0 ? (
                      <span className="text-body font-semibold text-ink">{peso(reg.fee_amount)}</span>
                    ) : null}
                    <span className={`pill ${badge.className}`}>{badge.label}</span>
                  </div>
                </div>

                {canDecide && (canConfirm || canPromote || canRemove) ? (
                  isRejecting ? (
                    <div className="space-y-2 rounded-xl border border-line bg-slate-50/70 p-2.5">
                      <label className="label" htmlFor={`reject-reason-${reg.id}`}>Reason player will see (required)</label>
                      <input
                        id={`reject-reason-${reg.id}`}
                        className="input"
                        placeholder="e.g. Reference number not found"
                        maxLength={200}
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                      />
                      <div className="action-row">
                        <button
                          type="button"
                          disabled={Boolean(busyId)}
                          aria-busy={busyId === `reject-${reg.id}`}
                          onClick={() => {
                            const clean = rejectReason.trim()
                            if (!clean) {
                              setError('Enter a short reason before declining this payment.')
                              return
                            }
                            void decide(reg, 'reject', clean, 'Registration rejected.')
                          }}
                          className="btn-primary btn-primary-danger"
                        >
                          Confirm reject
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(busyId)}
                          onClick={() => { setRejectingId(null); setRejectReason('') }}
                          className="btn-secondary"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="action-row">
                      {canConfirm ? (
                        <button
                          type="button"
                          disabled={Boolean(busyId)}
                          aria-busy={busyId === `confirm-${reg.id}`}
                          onClick={() => void decide(reg, 'confirm', null, 'Payment confirmed.')}
                          className="btn-primary"
                        >
                          <Check size={16} aria-hidden />
                          Confirm payment
                        </button>
                      ) : null}
                      {canPromote ? (
                        <button
                          type="button"
                          disabled={Boolean(busyId)}
                          aria-busy={busyId === `promote-${reg.id}`}
                          onClick={() => void decide(reg, 'promote', null, 'Promoted from waitlist.')}
                          className="btn-secondary"
                        >
                          Promote
                        </button>
                      ) : null}
                      {canDecline ? (
                        <button
                          type="button"
                          disabled={Boolean(busyId)}
                          onClick={() => { setRejectingId(reg.id); setRejectReason('') }}
                          className="btn-compact btn-compact-danger"
                        >
                          Reject
                        </button>
                      ) : canRemove ? (
                        <button
                          type="button"
                          disabled={Boolean(busyId)}
                          aria-busy={busyId === `reject-${reg.id}`}
                          onClick={() => void decide(reg, 'reject', null, 'Registration removed.')}
                          className="btn-compact btn-compact-danger"
                        >
                          Remove
                        </button>
                      ) : null}
                    </div>
                  )
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
