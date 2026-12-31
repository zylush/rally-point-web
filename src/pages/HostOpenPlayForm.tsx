import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { CalendarDays, MapPin, Plus, QrCode, Repeat, Trash2, Users } from 'lucide-react'
import { BackButton } from '../components/BackButton'
import { InteractiveMapPinPicker, type MapPin as PinCoords } from '../components/InteractiveMapPinPicker'
import { AppHeader, AppShell, LoadingBlock } from '../components/Shell'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { directionsUrl } from '../lib/maps'
import { phRangeCrossMidnightISO } from '../lib/openPlay'
import type {
  HostBookableVenueOption,
  OpenPlaySkillLevelOption,
  PlayerPaymentMethod,
  PlayerPaymentProvider,
} from '../types'
import {
  MAX_ACTIVE_HOSTED_OPEN_PLAYS,
  OPEN_PLAY_SKILL_OPTIONS,
  fmtDateTimeRange,
  formatOpenPlaySkillLevels,
  peso,
  resolveOpenPlaySkillLevels,
  ymdLocal,
} from '../types'

function isoToManilaTime(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso))
  const hh = parts.find((p) => p.type === 'hour')?.value ?? '18'
  const mm = parts.find((p) => p.type === 'minute')?.value ?? '00'
  return `${hh === '24' ? '00' : hh}:${mm}`
}

function isoToManilaDate(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso))
}

/**
 * Courtly-style Host Open Play creation & edit form for any registered player
 * (no club or court owner required). Shows a live-updating summary card beside
 * the form on desktop and above the publish button on mobile.
 */
export function HostOpenPlayFormPage() {
  const { openPlayId } = useParams()
  const isEditing = Boolean(openPlayId)
  const navigate = useNavigate()
  const { user } = useAuth()

  const [loading, setLoading] = useState(isEditing)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeHostedCount, setActiveHostedCount] = useState(0)

  // Event fields
  const [title, setTitle] = useState('Community Open Play')
  const [date, setDate] = useState(() => ymdLocal(new Date(Date.now() + 86400000)))
  const [startTime, setStartTime] = useState('18:00')
  const [endTime, setEndTime] = useState('21:00')
  const [repeatWeekly, setRepeatWeekly] = useState(false)
  const [repeatWeeksInput, setRepeatWeeksInput] = useState('4')
  const [capacityInput, setCapacityInput] = useState('12')
  const [skillLevels, setSkillLevels] = useState<OpenPlaySkillLevelOption[]>([])
  const [skillLevelOther, setSkillLevelOther] = useState('')
  const [feeInput, setFeeInput] = useState('0')
  const [acceptsCash, setAcceptsCash] = useState(true)
  const [description, setDescription] = useState('')

  const fee = feeInput.trim() === '' ? 0 : Math.max(0, Math.min(100000, Number(feeInput) || 0))
  const capacity = capacityInput.trim() === '' ? 0 : Math.round(Number(capacityInput) || 0)
  const repeatWeeks = Math.max(2, Math.min(26, Math.round(Number(repeatWeeksInput) || 2)))

  // Place fields
  const [placeMode, setPlaceMode] = useState<'brinely' | 'other'>('other')
  const [bookableVenues, setBookableVenues] = useState<HostBookableVenueOption[]>([])
  const [hostedVenueId, setHostedVenueId] = useState('')
  const [customPlaceName, setCustomPlaceName] = useState('')
  const [customPlaceAddress, setCustomPlaceAddress] = useState('')
  const [customPlaceCity, setCustomPlaceCity] = useState('')
  const [mapPin, setMapPin] = useState<PinCoords | null>(null)

  // Host QR payment methods
  const [savedMethods, setSavedMethods] = useState<PlayerPaymentMethod[]>([])
  const [selectedMethodIds, setSelectedMethodIds] = useState<string[]>([])
  const [showAddQr, setShowAddQr] = useState(false)
  const [qrLabel, setQrLabel] = useState('GCash')
  const [qrProvider, setQrProvider] = useState<PlayerPaymentProvider>('gcash')
  const [qrAcctName, setQrAcctName] = useState(user?.full_name ?? '')
  const [qrAcctNum, setQrAcctNum] = useState('')
  const [qrInstructions, setQrInstructions] = useState('')
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null)
  const [savingQr, setSavingQr] = useState(false)

  const previewRange = useMemo(() => {
    try {
      return phRangeCrossMidnightISO(date, startTime, endTime)
    } catch {
      return null
    }
  }, [date, startTime, endTime])

  const loadMeta = useCallback(async () => {
    const [methods, mine] = await Promise.all([
      api.listMyPlayerPaymentMethods().catch(() => []),
      api.listMyHostedOpenPlays().catch(() => []),
    ])
    setSavedMethods(methods)
    const nowMs = Date.now()
    const keys = new Set<string>()
    for (const op of mine) {
      if (op.host_user_id === user?.id && op.status === 'open' && !op.hidden_by_platform && new Date(op.end_at).getTime() > nowMs) {
        keys.add(op.series_id ?? op.id)
      }
    }
    setActiveHostedCount(keys.size)
  }, [user?.id])

  useEffect(() => {
    void loadMeta()
  }, [loadMeta])

  useEffect(() => {
    let active = true
    if (!date) {
      setBookableVenues([])
      return
    }
    void api.listMyHostBookableVenues(date, previewRange?.start_at ?? null, previewRange?.end_at ?? null)
      .then((rows) => {
        if (!active) return
        setBookableVenues(rows)
        setHostedVenueId((curr) => (curr && rows.some((r) => r.venue_id === curr) ? curr : rows[0]?.venue_id ?? ''))
      })
      .catch(() => {
        if (active) setBookableVenues([])
      })
    return () => { active = false }
  }, [date, previewRange?.start_at, previewRange?.end_at])

  useEffect(() => {
    if (!isEditing || !openPlayId) return
    let active = true
    setLoading(true)
    void api.playerHostedOpenPlayDetail(openPlayId)
      .then((detail) => {
        if (!active) return
        if (!detail || !detail.is_host_owner) {
          setError('You can only edit your own hosted Open Play sessions.')
          return
        }
        const s = detail.session
        setTitle(s.title)
        setDate(isoToManilaDate(s.start_at))
        setStartTime(isoToManilaTime(s.start_at))
        setEndTime(isoToManilaTime(s.end_at))
        setCapacityInput(String(s.capacity))
        setSkillLevels(resolveOpenPlaySkillLevels(s))
        setSkillLevelOther(s.skill_level_other ?? '')
        setFeeInput(String(Number(s.fee ?? 0)))
        setAcceptsCash(s.accepts_cash ?? true)
        setSelectedMethodIds(s.host_payment_method_ids ?? [])
        setDescription(s.notes ?? '')
        if (s.hosted_venue_id) {
          setPlaceMode('brinely')
          setHostedVenueId(s.hosted_venue_id)
        } else {
          setPlaceMode('other')
          setCustomPlaceName(s.custom_place_name ?? '')
          setCustomPlaceAddress(s.custom_place_address ?? '')
          setCustomPlaceCity(s.custom_place_city ?? '')
          if (typeof s.custom_place_lat === 'number' && typeof s.custom_place_lng === 'number') {
            setMapPin({ lat: s.custom_place_lat, lng: s.custom_place_lng })
          } else {
            setMapPin(null)
          }
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Could not load session.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [isEditing, openPlayId])

  function openQuickAddPayment(provider: PlayerPaymentProvider, defaultLabel: string) {
    setQrProvider(provider)
    setQrLabel(defaultLabel)
    setQrAcctName((curr) => curr || user?.full_name || '')
    setQrAcctNum('')
    setQrInstructions('')
    setQrDataUrl(null)
    setShowAddQr(true)
  }

  function toggleLevel(opt: OpenPlaySkillLevelOption) {
    setSkillLevels((curr) => (curr.includes(opt) ? curr.filter((x) => x !== opt) : [...curr, opt]))
  }

  function handleQrFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Upload a PNG, JPEG, or WebP image for your QR code.')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') setQrDataUrl(reader.result)
    }
    reader.readAsDataURL(file)
  }

  async function handleSaveQr() {
    setSavingQr(true)
    setError(null)
    try {
      const saved = await api.saveMyPlayerPaymentMethod({
        label: qrLabel,
        provider: qrProvider,
        account_name: qrAcctName,
        account_number: qrAcctNum,
        instructions: qrInstructions || null,
        qr_data_url: qrDataUrl,
      })
      setSavedMethods((curr) => [...curr, saved])
      setSelectedMethodIds((curr) => [...curr, saved.id])
      setQrAcctNum('')
      setQrInstructions('')
      setQrDataUrl(null)
      setShowAddQr(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save payment QR.')
    } finally {
      setSavingQr(false)
    }
  }

  async function handleDeleteQr(id: string) {
    try {
      await api.deleteMyPlayerPaymentMethod(id)
      setSavedMethods((curr) => curr.filter((m) => m.id !== id))
      setSelectedMethodIds((curr) => curr.filter((x) => x !== id))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove payment method.')
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setError(null)
    if (!previewRange) {
      setError('Choose a valid date and time (30 minutes to 12 hours).')
      return
    }
    if (skillLevels.includes('other') && !skillLevelOther.trim()) {
      setError('Please specify the other skill level.')
      return
    }
    if (!Number.isFinite(capacity) || capacity < 2 || capacity > 64) {
      setError('Maximum players must be between 2 and 64.')
      return
    }
    if (fee > 0 && !acceptsCash && selectedMethodIds.length === 0) {
      setError('Pick at least one payment method (Cash or one of your QR codes).')
      return
    }
    if (placeMode === 'brinely' && !hostedVenueId) {
      setError('Pick a Brinely location or choose Other place.')
      return
    }
    if (placeMode === 'other' && !customPlaceName.trim()) {
      setError('Enter the place name.')
      return
    }

    setBusy(true)
    try {
      const saved = await api.savePlayerHostedOpenPlay({
        ...(isEditing && openPlayId ? { id: openPlayId } : {}),
        title: title.trim(),
        start_at: previewRange.start_at,
        end_at: previewRange.end_at,
        repeat_weeks: !isEditing && repeatWeekly ? repeatWeeks : 1,
        capacity,
        skill_levels: skillLevels,
        skill_level_other: skillLevels.includes('other') ? skillLevelOther.trim() : null,
        fee,
        accepts_cash: acceptsCash,
        host_payment_method_ids: selectedMethodIds,
        notes: description.trim() || null,
        place_mode: placeMode,
        hosted_venue_id: placeMode === 'brinely' ? hostedVenueId : null,
        custom_place_name: placeMode === 'other' ? customPlaceName.trim() : null,
        custom_place_address: placeMode === 'other' ? customPlaceAddress.trim() || null : null,
        custom_place_city: placeMode === 'other' ? customPlaceCity.trim() || null : null,
        custom_place_lat: placeMode === 'other' ? (mapPin?.lat ?? null) : null,
        custom_place_lng: placeMode === 'other' ? (mapPin?.lng ?? null) : null,
        is_published: true,
      })
      navigate(`/open-play/${saved.id}`, { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish open play.')
    } finally {
      setBusy(false)
    }
  }

  const chosenVenue = bookableVenues.find((v) => v.venue_id === hostedVenueId)
  const summaryPlace = placeMode === 'brinely'
    ? (chosenVenue ? `${chosenVenue.venue_name} (${chosenVenue.club_name})` : 'Select a Brinely location')
    : (customPlaceName.trim() || 'Other place')
  const summaryLevels = formatOpenPlaySkillLevels({
    skill_level: 'all',
    skill_levels: skillLevels,
    skill_level_other: skillLevelOther || null,
  })
  const testDirUrl = mapPin
    ? directionsUrl({ latitude: mapPin.lat, longitude: mapPin.lng })
    : customPlaceAddress.trim()
      ? directionsUrl({ address: customPlaceAddress.trim(), city: customPlaceCity.trim() || null })
      : null

  const summaryCard = (
    <aside className="card p-4 space-y-3 lg:sticky lg:top-4" aria-label="Live event summary">
      <div className="flex items-center justify-between gap-2">
        <p className="text-caption font-semibold uppercase tracking-wide text-muted">Summary</p>
        <span className="pill pill-muted text-caption font-semibold">
          {activeHostedCount} of {MAX_ACTIVE_HOSTED_OPEN_PLAYS} open
        </span>
      </div>
      <h2 className="text-title font-bold text-ink break-words">{title.trim() || 'Untitled Open Play'}</h2>
      <dl className="space-y-2 text-body">
        <div className="flex items-start gap-2">
          <CalendarDays size={16} className="mt-1 shrink-0 text-brand-700" aria-hidden />
          <div>
            <dd className="font-semibold text-ink">
              {previewRange ? `${fmtDateTimeRange(previewRange.start_at, previewRange.end_at)} (PH)` : 'Pick a valid date & time'}
            </dd>
            {previewRange?.crossesMidnight ? (
              <p className="text-caption font-semibold text-brand-700">Ends next day (past midnight)</p>
            ) : null}
            {!isEditing && repeatWeekly ? (
              <p className="text-caption text-muted">Repeats weekly for {repeatWeeks} weeks (counts as 1 event)</p>
            ) : null}
          </div>
        </div>
        <div className="flex items-start gap-2">
          <MapPin size={16} className="mt-1 shrink-0 text-brand-700" aria-hidden />
          <div>
            <dd className="font-semibold text-ink">{summaryPlace}</dd>
            <p className="text-caption text-muted">
              {placeMode === 'brinely'
                ? chosenVenue?.has_booking
                  ? 'Confirmed booking found · Does not create a new court reservation.'
                  : 'Needs club approval unless covered by a confirmed booking.'
                : 'Picking a location does not reserve a court.'}
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <Users size={16} className="mt-1 shrink-0 text-brand-700" aria-hidden />
          <dd className="text-ink">
            Up to <strong>{capacity || '—'}</strong> players · {summaryLevels}
          </dd>
        </div>
      </dl>
      <div className="border-t border-line pt-3 flex items-center justify-between text-subtitle">
        <span className="text-muted">Price</span>
        <span className="font-bold text-ink">{fee > 0 ? `${peso(fee)} / player` : 'Free'}</span>
      </div>
      <p className="text-caption text-muted">
        Platform fee: <strong>₱0</strong>. Community games do not affect club leaderboards or ratings yet.
      </p>
      <button
        type="submit"
        form="host-open-play-form"
        disabled={busy}
        className="btn-primary min-h-12 w-full"
      >
        {busy
          ? 'Saving…'
          : isEditing
            ? 'Save changes'
            : placeMode === 'brinely' && chosenVenue && !chosenVenue.has_booking
              ? 'Submit for club approval'
              : 'Publish open play'}
      </button>
    </aside>
  )

  return (
    <AppShell role={user?.role ?? 'member'}>
      <AppHeader
        title={isEditing ? 'Edit hosted open play' : 'Host open play'}
        subtitle="No club or court owner needed"
        left={<BackButton />}
      />
      <main className="safe-bottom px-4 pt-4 pb-8">
        {loading ? (
          <LoadingBlock label="Loading your event…" />
        ) : (
          <form
            id="host-open-play-form"
            onSubmit={handleSubmit}
            className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start"
          >
            <div className="space-y-4">
              {error ? <p role="alert" className="notice notice-error text-body font-semibold">{error}</p> : null}

              {/* Basics */}
              <section className="card p-4 space-y-3">
                <h2 className="text-subtitle font-bold text-ink">Event details</h2>
                <div>
                  <label className="label" htmlFor="host-op-title">Title</label>
                  <input
                    id="host-op-title"
                    className="input min-h-12"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={120}
                    required
                    placeholder="e.g. Friday Night Pickleball"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="label" htmlFor="host-op-date">Date (PH)</label>
                    <input
                      id="host-op-date"
                      type="date"
                      className="input min-h-12"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="host-op-start">Start time</label>
                    <input
                      id="host-op-start"
                      type="time"
                      className="input min-h-12"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="host-op-end">
                      End time {previewRange?.crossesMidnight ? '(next day)' : ''}
                    </label>
                    <input
                      id="host-op-end"
                      type="time"
                      className="input min-h-12"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      required
                    />
                  </div>
                </div>

                {!isEditing ? (
                  <div className="space-y-2 rounded-xl border border-line bg-slate-50/70 p-3">
                    <label className="flex min-h-12 cursor-pointer items-center gap-2 text-body font-medium text-ink">
                      <input
                        type="checkbox"
                        checked={repeatWeekly}
                        onChange={(e) => setRepeatWeekly(e.target.checked)}
                        className="h-5 w-5 accent-brand-700"
                      />
                      <Repeat size={16} aria-hidden /> Repeat weekly
                    </label>
                    {repeatWeekly ? (
                      <div className="space-y-1.5 max-w-xs">
                        <label className="label" htmlFor="host-op-weeks">Number of weeks (2–26)</label>
                        <input
                          id="host-op-weeks"
                          type="number"
                          inputMode="numeric"
                          min={2}
                          max={26}
                          placeholder="4"
                          className="input min-h-12 tabular-nums"
                          value={repeatWeeksInput}
                          onChange={(e) => {
                            const raw = e.target.value
                            setRepeatWeeksInput(raw === '' ? '' : raw.replace(/^0+(?=\d)/, ''))
                          }}
                          onBlur={() => {
                            if (repeatWeeksInput.trim() !== '') setRepeatWeeksInput(String(repeatWeeks))
                          }}
                        />
                        {placeMode === 'brinely' ? (
                          <p className="text-caption text-muted">
                            Each week without a confirmed booking will wait for club approval.
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor="host-op-capacity">Maximum players</label>
                    <input
                      id="host-op-capacity"
                      type="number"
                      inputMode="numeric"
                      min={2}
                      max={64}
                      placeholder="12"
                      className="input min-h-12 tabular-nums"
                      value={capacityInput}
                      onChange={(e) => {
                        const raw = e.target.value
                        setCapacityInput(raw === '' ? '' : raw.replace(/^0+(?=\d)/, ''))
                      }}
                      onBlur={() => {
                        if (capacityInput.trim() !== '') {
                          setCapacityInput(String(Math.max(2, Math.min(64, capacity || 2))))
                        }
                      }}
                      required
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="host-op-fee">Price per player (PHP)</label>
                    <input
                      id="host-op-fee"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100000}
                      placeholder="0"
                      className="input min-h-12 tabular-nums"
                      value={feeInput}
                      onChange={(e) => {
                        const raw = e.target.value
                        setFeeInput(raw === '' ? '' : raw.replace(/^0+(?=\d)/, ''))
                      }}
                      onBlur={() => {
                        if (feeInput.trim() !== '') setFeeInput(String(fee))
                      }}
                    />
                    <p className="text-caption text-muted mt-1">₱0 = Free · No platform fee</p>
                  </div>
                </div>

                <fieldset className="space-y-2">
                  <legend className="label">Levels (select one or more)</legend>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      aria-pressed={skillLevels.length === 0}
                      onClick={() => {
                        setSkillLevels([])
                        setSkillLevelOther('')
                      }}
                      className={`control-feedback min-h-12 rounded-xl border px-3 text-body font-semibold ${
                        skillLevels.length === 0 ? 'border-brand-700 bg-brand-700 text-white' : 'border-field bg-white text-ink'
                      }`}
                    >
                      All levels
                    </button>
                    {OPEN_PLAY_SKILL_OPTIONS.map((opt) => {
                      const active = skillLevels.includes(opt.value)
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleLevel(opt.value)}
                          className={`control-feedback min-h-12 rounded-xl border px-3 text-body font-semibold ${
                            active ? 'border-brand-700 bg-brand-700 text-white' : 'border-field bg-white text-ink'
                          }`}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                  {skillLevels.includes('other') ? (
                    <input
                      aria-label="Other skill level"
                      className="input min-h-12"
                      value={skillLevelOther}
                      onChange={(e) => setSkillLevelOther(e.target.value)}
                      placeholder="Describe the level (e.g. 3.5+ social)"
                      maxLength={60}
                    />
                  ) : null}
                </fieldset>

                <div>
                  <label className="label" htmlFor="host-op-notes">Description</label>
                  <textarea
                    id="host-op-notes"
                    rows={3}
                    className="input min-h-24"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="What to bring, paddle rules, parking notes, etc."
                  />
                </div>
              </section>

              {/* Place picker */}
              <section className="card p-4 space-y-3" aria-labelledby="host-place-heading">
                <h2 id="host-place-heading" className="text-subtitle font-bold text-ink">Place</h2>
                <div className="segmented" role="group" aria-label="Place source">
                  <button
                    type="button"
                    aria-pressed={placeMode === 'brinely'}
                    onClick={() => setPlaceMode('brinely')}
                  >
                    Brinely location
                  </button>
                  <button
                    type="button"
                    aria-pressed={placeMode === 'other'}
                    onClick={() => setPlaceMode('other')}
                  >
                    Other place
                  </button>
                </div>

                {placeMode === 'brinely' ? (
                  <div className="space-y-2">
                    {bookableVenues.length === 0 ? (
                      <p className="notice notice-warn text-body">
                        No active Brinely locations are available right now. Choose <strong>Other place</strong>.
                      </p>
                    ) : (
                      <>
                        <label className="label" htmlFor="host-op-venue">Brinely location</label>
                        <select
                          id="host-op-venue"
                          className="input min-h-12"
                          value={hostedVenueId}
                          onChange={(e) => setHostedVenueId(e.target.value)}
                        >
                          {bookableVenues.map((v) => (
                            <option key={v.venue_id} value={v.venue_id}>
                              {v.venue_name} · {v.club_name} ({v.has_booking ? 'Booked — instant publish' : 'Needs club approval'})
                            </option>
                          ))}
                        </select>
                        {chosenVenue?.has_booking ? (
                          <p className="notice notice-ok text-body">
                            Confirmed booking found — publishes right away. Does not create a new court reservation.
                          </p>
                        ) : chosenVenue ? (
                          <p className="notice notice-warn text-body">
                            No confirmed Brinely booking covers this time. Your event will be sent to{' '}
                            <strong>{chosenVenue.club_name}</strong> for approval before players can see or join it.
                          </p>
                        ) : null}
                      </>
                    )}
                    <p className="text-caption text-muted">
                      Community hosted · Does not reserve a court · Not an official club event.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <label className="label" htmlFor="host-place-name">Place name</label>
                      <input
                        id="host-place-name"
                        className="input min-h-12"
                        value={customPlaceName}
                        onChange={(e) => setCustomPlaceName(e.target.value)}
                        placeholder="e.g. Barangay Covered Court"
                        maxLength={120}
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="label" htmlFor="host-place-address">Address (optional)</label>
                        <input
                          id="host-place-address"
                          className="input min-h-12"
                          value={customPlaceAddress}
                          onChange={(e) => setCustomPlaceAddress(e.target.value)}
                          placeholder="Street, barangay, city"
                          maxLength={240}
                        />
                      </div>
                      <div>
                        <label className="label" htmlFor="host-place-city">City (optional)</label>
                        <input
                          id="host-place-city"
                          className="input min-h-12"
                          value={customPlaceCity}
                          onChange={(e) => setCustomPlaceCity(e.target.value)}
                          placeholder="e.g. General Santos City"
                          maxLength={80}
                        />
                      </div>
                    </div>
                    <InteractiveMapPinPicker
                      id="host-place-pin"
                      pin={mapPin}
                      onChange={setMapPin}
                      onPlacePicked={(picked) => {
                        if (picked.address && !customPlaceAddress.trim()) setCustomPlaceAddress(picked.address)
                        if (picked.city && !customPlaceCity.trim()) setCustomPlaceCity(picked.city)
                      }}
                    />
                    {testDirUrl ? (
                      <a
                        href={testDirUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-link inline-flex min-h-12 items-center gap-1.5 text-body font-semibold"
                      >
                        <MapPin size={16} aria-hidden /> Test directions in Google Maps
                      </a>
                    ) : null}
                  </div>
                )}
              </section>

              {/* Payment methods */}
              <section className="card p-4 space-y-3" aria-labelledby="host-pay-heading">
                <h2 id="host-pay-heading" className="text-subtitle font-bold text-ink">Payment methods</h2>
                <label className="flex min-h-12 cursor-pointer items-center gap-2 text-body font-medium text-ink">
                  <input
                    type="checkbox"
                    checked={acceptsCash}
                    onChange={(e) => setAcceptsCash(e.target.checked)}
                    className="h-5 w-5 accent-brand-700"
                  />
                  Cash at the court
                </label>

                {savedMethods.length > 0 ? (
                  <div className="space-y-2">
                    <p className="text-caption font-semibold text-muted">Your saved QR codes</p>
                    {savedMethods.map((pm) => {
                      const checked = selectedMethodIds.includes(pm.id)
                      return (
                        <div key={pm.id} className="flex items-center justify-between gap-2 rounded-xl border border-line p-2.5">
                          <label className="flex min-h-12 flex-1 cursor-pointer items-center gap-2 text-body">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedMethodIds((curr) => (checked ? curr.filter((id) => id !== pm.id) : [...curr, pm.id]))
                              }
                              className="h-5 w-5 accent-brand-700"
                            />
                            <span className="min-w-0">
                              <strong className="text-ink">{pm.label}</strong>
                              <span className="block text-caption text-muted">
                                {pm.account_name} · {pm.account_number}
                              </span>
                            </span>
                          </label>
                          <button
                            type="button"
                            aria-label={`Remove ${pm.label}`}
                            onClick={() => void handleDeleteQr(pm.id)}
                            className="btn-secondary min-h-12 min-w-12 px-3!"
                          >
                            <Trash2 size={16} aria-hidden />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                ) : null}

                {showAddQr ? (
                  <div className="space-y-3 rounded-xl border border-line bg-slate-50/70 p-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="label" htmlFor="host-qr-label">Label</label>
                        <input id="host-qr-label" className="input min-h-12" value={qrLabel} onChange={(e) => setQrLabel(e.target.value)} />
                      </div>
                      <div>
                        <label className="label" htmlFor="host-qr-provider">App</label>
                        <select
                          id="host-qr-provider"
                          className="input min-h-12"
                          value={qrProvider}
                          onChange={(e) => setQrProvider(e.target.value as PlayerPaymentProvider)}
                        >
                          <option value="gcash">GCash</option>
                          <option value="maya">Maya</option>
                          <option value="bank">Bank transfer</option>
                          <option value="other">Other</option>
                        </select>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="label" htmlFor="host-qr-name">Account name</label>
                        <input id="host-qr-name" className="input min-h-12" value={qrAcctName} onChange={(e) => setQrAcctName(e.target.value)} />
                      </div>
                      <div>
                        <label className="label" htmlFor="host-qr-number">Account number</label>
                        <input id="host-qr-number" className="input min-h-12" value={qrAcctNum} onChange={(e) => setQrAcctNum(e.target.value)} placeholder="09XX XXX XXXX" />
                      </div>
                    </div>
                    <div>
                      <label className="label" htmlFor="host-qr-file">QR image (optional PNG/JPG/WebP)</label>
                      <input id="host-qr-file" type="file" accept="image/png,image/jpeg,image/webp" className="input min-h-12 py-2" onChange={handleQrFile} />
                      {qrDataUrl ? <img src={qrDataUrl} alt="QR preview" className="mt-2 h-32 w-32 rounded-lg border border-line object-contain bg-white" /> : null}
                    </div>
                    <div>
                      <label className="label" htmlFor="host-qr-instr">Note (optional)</label>
                      <input id="host-qr-instr" className="input min-h-12" value={qrInstructions} onChange={(e) => setQrInstructions(e.target.value)} />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={savingQr} onClick={() => void handleSaveQr()} className="btn-primary min-h-12">
                        <QrCode size={16} aria-hidden /> {savingQr ? 'Saving…' : 'Save payment QR'}
                      </button>
                      <button type="button" onClick={() => setShowAddQr(false)} className="btn-secondary min-h-12">
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Add payment method">
                    <button
                      type="button"
                      onClick={() => openQuickAddPayment('gcash', 'GCash')}
                      className="btn-secondary min-h-12"
                    >
                      <Plus size={16} aria-hidden /> GCash
                    </button>
                    <button
                      type="button"
                      onClick={() => openQuickAddPayment('maya', 'Maya')}
                      className="btn-secondary min-h-12"
                    >
                      <Plus size={16} aria-hidden /> Maya
                    </button>
                    <button
                      type="button"
                      onClick={() => openQuickAddPayment('other', 'Bank / Custom')}
                      className="btn-secondary min-h-12"
                    >
                      <Plus size={16} aria-hidden /> Custom
                    </button>
                  </div>
                )}
              </section>
            </div>

            {summaryCard}
          </form>
        )}
      </main>
    </AppShell>
  )
}
