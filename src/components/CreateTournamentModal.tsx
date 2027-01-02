import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Crown, GitBranch, Grid, Layers, ListOrdered, Plus, Search, Shuffle, Trash2, Trophy, X } from 'lucide-react'
import { api } from '../lib/api'
import { useModalDialog } from '../lib/useModalDialog'
import { isQueueLikeFormat, isStructuredTeamFormat, TOURNAMENT_FORMAT_LABEL } from '../lib/tournamentFormats'
import type {
  CreateTournamentEventDivisionInput,
  CreateTournamentEventInput,
  CreateTournamentInput,
  EventEligibility,
  Member,
  TournamentFeeMode,
  TournamentFormat,
  TournamentMatchFormat,
  TournamentTeamMode,
  Venue,
} from '../types'
import { DEFAULT_WAITLIST_OFFER_MINUTES } from '../types'

interface CreateTournamentModalProps {
  open: boolean
  onClose: () => void
  onCreate: (input: CreateTournamentInput) => Promise<void>
  onCreateEvent?: (input: CreateTournamentEventInput) => Promise<void>
  platformClubId?: string
}

const CATEGORY_PRESETS = [
  "Men's Doubles",
  "Women's Doubles",
  'Mixed Doubles',
  "Men's Singles",
  "Women's Singles",
  'Open',
]

interface DivisionDraft {
  key: string
  category_name: string
  division_label: string
  format: TournamentFormat
  team_size: 1 | 2
  team_mode: TournamentTeamMode
  match_format: TournamentMatchFormat
  counts_for_leaderboard: boolean
  pool_count: string
  qualifiers_per_pool: string
  has_third_place: boolean
  swiss_rounds: string
  kotc_win_streak_cap: string
  registration_open: boolean
  max_entries: string
  fee_mode: TournamentFeeMode
  entry_fee_php: string
  waitlist_enabled: boolean
  allow_free_agents: boolean
  is_published: boolean
  eligibility: EventEligibility
  platform_fee_php: string
  waitlist_offer_minutes: number
}

const FORMAT_OPTIONS: {
  value: TournamentFormat
  label: string
  desc: string
  icon: typeof Trophy
}[] = [
  {
    value: 'single_elimination',
    label: 'Single-elimination bracket',
    desc: 'Knockout tree until champion',
    icon: Trophy,
  },
  {
    value: 'double_elimination',
    label: 'Double elimination',
    desc: 'Winners & losers brackets + reset',
    icon: GitBranch,
  },
  {
    value: 'round_robin',
    label: 'Round robin',
    desc: 'Everyone plays everyone once',
    icon: ListOrdered,
  },
  {
    value: 'pools_knockout',
    label: 'Pools → Knockout',
    desc: 'Group pools then top advance',
    icon: Layers,
  },
  {
    value: 'swiss',
    label: 'Swiss',
    desc: 'Paired by record each round',
    icon: Grid,
  },
  {
    value: 'random_queue',
    label: 'Random queue mixer',
    desc: 'Random court rotation each game',
    icon: Shuffle,
  },
  {
    value: 'king_of_the_court',
    label: 'King of the Court',
    desc: 'Winners stay on court vs next up',
    icon: Crown,
  },
]

function makeDefaultDivisions(): DivisionDraft[] {
  return [
    {
      key: 'div-1',
      category_name: "Men's Doubles",
      division_label: "Men's Doubles",
      format: 'single_elimination',
      team_size: 2,
      team_mode: 'fixed',
      match_format: 'single_game',
      counts_for_leaderboard: true,
      pool_count: '2',
      qualifiers_per_pool: '2',
      has_third_place: false,
      swiss_rounds: '',
      kotc_win_streak_cap: '',
      registration_open: false,
      max_entries: '',
      fee_mode: 'free',
      entry_fee_php: '0',
      waitlist_enabled: true,
      allow_free_agents: true,
      is_published: true,
      eligibility: 'everyone',
      platform_fee_php: '0',
      waitlist_offer_minutes: DEFAULT_WAITLIST_OFFER_MINUTES,
    },
    {
      key: 'div-2',
      category_name: 'Mixed Doubles',
      division_label: 'Mixed Doubles',
      format: 'single_elimination',
      team_size: 2,
      team_mode: 'fixed',
      match_format: 'single_game',
      counts_for_leaderboard: true,
      pool_count: '2',
      qualifiers_per_pool: '2',
      has_third_place: false,
      swiss_rounds: '',
      kotc_win_streak_cap: '',
      registration_open: false,
      max_entries: '',
      fee_mode: 'free',
      entry_fee_php: '0',
      waitlist_enabled: true,
      allow_free_agents: true,
      is_published: true,
      eligibility: 'everyone',
      platform_fee_php: '0',
      waitlist_offer_minutes: DEFAULT_WAITLIST_OFFER_MINUTES,
    },
  ]
}

function toManilaIso(localDatetime: string): string | null {
  const clean = localDatetime.trim()
  if (!clean) return null
  const parsed = new Date(`${clean}:00+08:00`)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

function parseOptionalInt(raw: string, min: number, max: number, label: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const n = Number(trimmed)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${label} must be a whole number between ${min} and ${max}.`)
  }
  return n
}

export function CreateTournamentModal({
  open,
  onClose,
  onCreate,
  onCreateEvent,
  platformClubId,
}: CreateTournamentModalProps) {
  const [roster, setRoster] = useState<Member[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [loadingLists, setLoadingLists] = useState(false)
  const [mode, setMode] = useState<'single' | 'event'>('single')

  const [title, setTitle] = useState('')
  const [format, setFormat] = useState<TournamentFormat>('single_elimination')
  const [teamSize, setTeamSize] = useState<1 | 2>(2)
  const [teamMode, setTeamMode] = useState<TournamentTeamMode>('random_pairs')
  const [matchFormat, setMatchFormat] = useState<TournamentMatchFormat>('single_game')
  const [poolCount, setPoolCount] = useState('2')
  const [qualifiersPerPool, setQualifiersPerPool] = useState('2')
  const [hasThirdPlace, setHasThirdPlace] = useState(false)
  const [swissRounds, setSwissRounds] = useState('')
  const [kotcCap, setKotcCap] = useState('')
  const [scheduledAt, setScheduledAt] = useState('')
  const [venueId, setVenueId] = useState('')
  const [countsForLeaderboard, setCountsForLeaderboard] = useState(true)
  const [notes, setNotes] = useState('')
  const [search, setSearch] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  const [eventTitle, setEventTitle] = useState('')
  const [divisions, setDivisions] = useState<DivisionDraft[]>(makeDefaultDivisions)

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    let active = true
    setMode('single')
    setTitle('')
    setFormat('single_elimination')
    setTeamSize(2)
    setTeamMode('random_pairs')
    setMatchFormat('single_game')
    setPoolCount('2')
    setQualifiersPerPool('2')
    setHasThirdPlace(false)
    setSwissRounds('')
    setKotcCap('')
    setScheduledAt('')
    setVenueId('')
    setCountsForLeaderboard(true)
    setNotes('')
    setSearch('')
    setSelectedIds([])
    setEventTitle('')
    setDivisions(makeDefaultDivisions())
    setSaving(false)
    setError(null)
    setLoadingLists(true)

    void (platformClubId
      ? Promise.all([
          typeof api.platformTournamentRoster === 'function'
            ? api.platformTournamentRoster(platformClubId)
            : Promise.resolve([] as Member[]),
          typeof api.platformOpenPlayOptions === 'function'
            ? api.platformOpenPlayOptions(platformClubId).then((r) => r.venues)
            : Promise.resolve([] as Venue[]),
        ])
      : Promise.all([
          api.memberRoster(),
          typeof api.listVenues === 'function' ? api.listVenues(undefined, 'admin') : Promise.resolve([] as Venue[]),
        ]))
      .then(([members, venueList]) => {
        if (!active) return
        setRoster(members)
        setVenues(venueList)
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not load club roster.')
      })
      .finally(() => {
        if (active) setLoadingLists(false)
      })

    return () => {
      active = false
    }
  }, [open, platformClubId])

  useModalDialog(open, {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: () => {
      if (!saving) onClose()
    },
    lockScroll: true,
  })

  const filteredRoster = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return roster
    return roster.filter(
      (m) => m.full_name.toLowerCase().includes(q) || m.member_code.toLowerCase().includes(q),
    )
  }, [roster, search])

  if (!open) return null

  const selectedSet = new Set(selectedIds)
  const isEventMode = Boolean(onCreateEvent) && mode === 'event'

  function selectSingleFormat(nextFormat: TournamentFormat) {
    setFormat(nextFormat)
    if (nextFormat === 'single_elimination' || isQueueLikeFormat(nextFormat)) {
      setTeamMode('random_pairs')
    } else {
      setTeamMode('fixed')
    }
  }

  function toggleMember(memberId: string) {
    setSelectedIds((prev) => (prev.includes(memberId) ? prev.filter((id) => id !== memberId) : [...prev, memberId]))
  }

  function pickFirst(count: number) {
    setSelectedIds(roster.slice(0, count).map((m) => m.id))
  }

  function updateDivision(key: string, patch: Partial<DivisionDraft>) {
    setDivisions((prev) => prev.map((d) => (d.key === key ? { ...d, ...patch } : d)))
  }

  function addDivisionRow() {
    if (divisions.length >= 30) return
    setDivisions((prev) => [
      ...prev,
      {
        key: `div-${Date.now()}-${prev.length + 1}`,
        category_name: prev[prev.length - 1]?.category_name || 'General',
        division_label: `Division ${prev.length + 1}`,
        format: 'single_elimination',
        team_size: 2,
        team_mode: 'fixed',
        match_format: 'single_game',
        counts_for_leaderboard: true,
        pool_count: '2',
        qualifiers_per_pool: '2',
        has_third_place: false,
        swiss_rounds: '',
        kotc_win_streak_cap: '',
        registration_open: false,
        max_entries: '',
        fee_mode: 'free',
        entry_fee_php: '0',
        waitlist_enabled: true,
        allow_free_agents: true,
        is_published: true,
        eligibility: 'everyone',
        platform_fee_php: '0',
        waitlist_offer_minutes: DEFAULT_WAITLIST_OFFER_MINUTES,
      },
    ])
  }

  function removeDivisionRow(key: string) {
    setDivisions((prev) => (prev.length > 1 ? prev.filter((d) => d.key !== key) : prev))
  }

  async function submitSingle() {
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      setError('Enter a tournament title.')
      return
    }
    const payload: CreateTournamentInput = {
      title: cleanTitle,
      format,
      team_size: teamSize,
      venue_id: venueId || null,
      counts_for_leaderboard: countsForLeaderboard,
      notes: notes.trim() || null,
      player_ids: selectedIds,
    }

    const scheduledIso = toManilaIso(scheduledAt)
    if (scheduledIso) payload.scheduled_at = scheduledIso
    if (isStructuredTeamFormat(format) && teamSize === 2 && teamMode !== 'random_pairs') {
      payload.team_mode = teamMode
    }
    if (matchFormat !== 'single_game') {
      payload.match_format = matchFormat
    }
    if (format === 'pools_knockout') {
      payload.pool_count = parseOptionalInt(poolCount, 2, 8, 'Pool count') ?? 2
      payload.qualifiers_per_pool = parseOptionalInt(qualifiersPerPool, 1, 4, 'Qualifiers per pool') ?? 2
      if (hasThirdPlace) payload.has_third_place = true
    } else if (format === 'single_elimination' && hasThirdPlace) {
      payload.has_third_place = true
    } else if (format === 'swiss') {
      const rounds = parseOptionalInt(swissRounds, 1, 10, 'Swiss rounds')
      if (rounds != null) payload.swiss_rounds = rounds
    } else if (format === 'king_of_the_court') {
      const cap = parseOptionalInt(kotcCap, 1, 20, 'Win streak cap')
      if (cap != null) payload.kotc_win_streak_cap = cap
    }

    setSaving(true)
    setError(null)
    try {
      await onCreate(payload)
      onClose()
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Could not create tournament.')
    } finally {
      setSaving(false)
    }
  }

  async function submitEvent() {
    if (!onCreateEvent) return
    const cleanTitle = eventTitle.trim()
    if (!cleanTitle) {
      setError('Enter an event title.')
      return
    }
    if (divisions.length === 0) {
      setError('Add at least one division.')
      return
    }

    const parsedDivisions: CreateTournamentEventDivisionInput[] = []
    for (const div of divisions) {
      const label = div.division_label.trim()
      if (!label) {
        setError('Enter a name for each division.')
        return
      }
      const entry: CreateTournamentEventDivisionInput = {
        category_name: div.category_name.trim() || 'General',
        division_label: label,
        format: div.format,
        team_size: div.team_size,
        team_mode: isQueueLikeFormat(div.format) || div.team_size === 1 ? 'random_pairs' : div.team_mode,
        match_format: div.match_format,
        counts_for_leaderboard: div.counts_for_leaderboard,
      }
      if (div.format === 'pools_knockout') {
        entry.pool_count = parseOptionalInt(div.pool_count, 2, 8, `${label} pool count`) ?? 2
        entry.qualifiers_per_pool = parseOptionalInt(div.qualifiers_per_pool, 1, 4, `${label} qualifiers`) ?? 2
        entry.has_third_place = div.has_third_place
      } else if (div.format === 'single_elimination') {
        entry.has_third_place = div.has_third_place
      } else if (div.format === 'swiss') {
        entry.swiss_rounds = parseOptionalInt(div.swiss_rounds, 1, 10, `${label} Swiss rounds`)
      } else if (div.format === 'king_of_the_court') {
        entry.kotc_win_streak_cap = parseOptionalInt(div.kotc_win_streak_cap, 1, 20, `${label} win streak cap`)
      }
      if (div.registration_open) {
        entry.registration_open = true
        entry.max_entries = parseOptionalInt(div.max_entries, 1, 256, `${label} max entries`)
        entry.fee_mode = div.fee_mode
        if (div.fee_mode !== 'free') {
          const feeNum = Number(div.entry_fee_php.trim() || '0')
          if (Number.isNaN(feeNum) || feeNum < 0) {
            throw new Error(`${label} entry fee must be 0 or higher.`)
          }
          entry.entry_fee_php = feeNum
        } else {
          entry.entry_fee_php = 0
        }
        entry.waitlist_enabled = div.waitlist_enabled
        entry.allow_free_agents = div.allow_free_agents
        entry.is_published = div.is_published
        entry.eligibility = div.eligibility
        const platNum = Number(div.platform_fee_php.trim() || '0')
        if (Number.isNaN(platNum) || platNum < 0 || platNum > 10000) {
          throw new Error(`${label} platform fee must be between 0 and 10,000 PHP.`)
        }
        entry.platform_fee_php = platNum
        entry.waitlist_offer_minutes = div.waitlist_offer_minutes
      }
      parsedDivisions.push(entry)
    }

    setSaving(true)
    setError(null)
    try {
      await onCreateEvent({
        title: cleanTitle,
        venue_id: venueId || null,
        scheduled_at: toManilaIso(scheduledAt),
        notes: notes.trim() || null,
        divisions: parsedDivisions,
      })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Could not create event.')
    } finally {
      setSaving(false)
    }
  }

  async function submit() {
    if (saving) return
    try {
      if (isEventMode) {
        await submitEvent()
      } else {
        await submitSingle()
      }
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Check your tournament settings.')
      setSaving(false)
    }
  }

  const modeBtn = (active: boolean) =>
    `control-feedback rounded-[10px] border px-3 py-2 text-left min-h-14 ${
      active
        ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700'
        : 'border-field bg-white text-ink'
    }`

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
        aria-labelledby="create-tournament-title"
        tabIndex={-1}
        className="play-dialog rounded-t-3xl sm:rounded-2xl"
      >
        <div className="play-dialog-head">
          <div>
            <h2 id="create-tournament-title" className="text-title font-bold text-ink">
              {isEventMode ? 'New tournament event' : 'New tournament'}
            </h2>
            <p className="text-body text-muted">
              {isEventMode
                ? 'Group multiple divisions under one tournament day.'
                : 'Set the format, pick participating players, then build your draw.'}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Close new tournament form"
            className="control-feedback inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink"
          >
            <X size={20} aria-hidden />
          </button>
        </div>

        <div className="play-dialog-body space-y-3">
          {onCreateEvent ? (
            <div className="segmented" role="group" aria-label="Creation mode">
              <button
                type="button"
                aria-pressed={mode === 'single'}
                onClick={() => { setMode('single'); setError(null) }}
              >
                Quick tournament
              </button>
              <button
                type="button"
                aria-pressed={mode === 'event'}
                onClick={() => { setMode('event'); setError(null) }}
              >
                Multi-division event
              </button>
            </div>
          ) : null}

          {!isEventMode ? (
            <>
              <div>
                <label className="label" htmlFor="tournament-title-input">Tournament title</label>
                <input
                  id="tournament-title-input"
                  className="input"
                  placeholder="Saturday Doubles Smash"
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>

              <div>
                <p id="tournament-format-label" className="label">Format</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-labelledby="tournament-format-label">
                  {FORMAT_OPTIONS.map((opt) => {
                    const Icon = opt.icon
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={format === opt.value}
                        onClick={() => selectSingleFormat(opt.value)}
                        className={modeBtn(format === opt.value)}
                      >
                        <span className="flex items-center gap-1.5 text-subtitle font-semibold">
                          <Icon size={16} aria-hidden /> {opt.label}
                        </span>
                        <span className="block text-body text-muted">
                          {opt.desc}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div>
                <p id="tournament-team-size-label" className="label">Team size</p>
                <div className="segmented" role="group" aria-labelledby="tournament-team-size-label">
                  <button
                    type="button"
                    aria-pressed={teamSize === 2}
                    onClick={() => setTeamSize(2)}
                  >
                    Doubles (2v2)
                  </button>
                  <button
                    type="button"
                    aria-pressed={teamSize === 1}
                    onClick={() => setTeamSize(1)}
                  >
                    Singles (1v1)
                  </button>
                </div>
              </div>

              {isStructuredTeamFormat(format) && teamSize === 2 ? (
                <div>
                  <p id="tournament-team-mode-label" className="label">Team pairing</p>
                  <div className="segmented" role="group" aria-labelledby="tournament-team-mode-label">
                    <button
                      type="button"
                      aria-pressed={teamMode === 'fixed'}
                      onClick={() => setTeamMode('fixed')}
                    >
                      Fixed teams
                    </button>
                    <button
                      type="button"
                      aria-pressed={teamMode === 'random_pairs'}
                      onClick={() => setTeamMode('random_pairs')}
                    >
                      Random pairs
                    </button>
                  </div>
                </div>
              ) : null}

              <div>
                <p id="tournament-match-format-label" className="label">Match scoring</p>
                <div className="segmented" role="group" aria-labelledby="tournament-match-format-label">
                  <button
                    type="button"
                    aria-pressed={matchFormat === 'single_game'}
                    onClick={() => setMatchFormat('single_game')}
                  >
                    1 game
                  </button>
                  <button
                    type="button"
                    aria-pressed={matchFormat === 'best_of_3'}
                    onClick={() => setMatchFormat('best_of_3')}
                  >
                    Best of 3
                  </button>
                </div>
              </div>

              {format === 'pools_knockout' ? (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="label" htmlFor="tournament-pool-count">Pools (2–8)</label>
                    <input
                      id="tournament-pool-count"
                      type="number"
                      min={2}
                      max={8}
                      className="input"
                      value={poolCount}
                      onChange={(e) => setPoolCount(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="tournament-qualifiers">Advance per pool (1–4)</label>
                    <input
                      id="tournament-qualifiers"
                      type="number"
                      min={1}
                      max={4}
                      className="input"
                      value={qualifiersPerPool}
                      onChange={(e) => setQualifiersPerPool(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}

              {(format === 'single_elimination' || format === 'pools_knockout') ? (
                <label className="flex items-center gap-3 min-h-12 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hasThirdPlace}
                    onChange={(e) => setHasThirdPlace(e.target.checked)}
                    className="h-5 w-5 rounded border-field accent-brand-700"
                  />
                  <span className="text-subtitle font-medium text-ink">
                    Include 3rd-place Bronze match
                  </span>
                </label>
              ) : null}

              {format === 'swiss' ? (
                <div>
                  <label className="label" htmlFor="tournament-swiss-rounds">Swiss rounds (optional, 1–10)</label>
                  <input
                    id="tournament-swiss-rounds"
                    type="number"
                    min={1}
                    max={10}
                    placeholder="Auto based on team count"
                    className="input"
                    value={swissRounds}
                    onChange={(e) => setSwissRounds(e.target.value)}
                  />
                </div>
              ) : null}

              {format === 'king_of_the_court' ? (
                <div>
                  <label className="label" htmlFor="tournament-kotc-cap">Win streak cap (optional, 1–20)</label>
                  <input
                    id="tournament-kotc-cap"
                    type="number"
                    min={1}
                    max={20}
                    placeholder="Unlimited wins in a row"
                    className="input"
                    value={kotcCap}
                    onChange={(e) => setKotcCap(e.target.value)}
                  />
                </div>
              ) : null}

              <div>
                <label className="label" htmlFor="tournament-scheduled-at">Start date & time (optional)</label>
                <input
                  id="tournament-scheduled-at"
                  type="datetime-local"
                  className="input"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                />
              </div>

              {venues.length > 0 ? (
                <div>
                  <label className="label" htmlFor="tournament-venue-select">Location (optional)</label>
                  <select
                    id="tournament-venue-select"
                    className="input"
                    value={venueId}
                    onChange={(e) => setVenueId(e.target.value)}
                  >
                    <option value="">All club locations</option>
                    {venues.map((v) => (
                      <option key={v.id} value={v.id}>{v.name}</option>
                    ))}
                  </select>
                </div>
              ) : null}

              <label className="flex items-center gap-3 min-h-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={countsForLeaderboard}
                  onChange={(e) => setCountsForLeaderboard(e.target.checked)}
                  className="h-5 w-5 rounded border-field accent-brand-700"
                />
                <span className="text-subtitle font-medium text-ink">
                  Count matches toward the club leaderboard
                </span>
              </label>

              <div className="space-y-2 border-t border-line pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-subtitle font-semibold text-ink">
                    Participating players ({selectedIds.length} selected)
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => pickFirst(4)}
                      className="btn-compact"
                    >
                      Pick 4
                    </button>
                    <button
                      type="button"
                      onClick={() => pickFirst(8)}
                      className="btn-compact"
                    >
                      Pick 8
                    </button>
                    {selectedIds.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => setSelectedIds([])}
                        className="control-feedback play-quiet"
                      >
                        Clear
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="relative">
                  <Search size={18} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
                  <input
                    type="search"
                    aria-label="Search club players"
                    placeholder="Search players by name or code…"
                    className="input input-with-icon"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>

                {loadingLists ? (
                  <p className="text-body text-muted py-2">Loading club players…</p>
                ) : (
                  <div className="max-h-52 overflow-y-auto divide-y divide-line rounded-xl border border-line">
                    {filteredRoster.length === 0 ? (
                      <p className="p-3 text-body text-muted">No players match your search.</p>
                    ) : (
                      filteredRoster.map((member) => {
                        const checked = selectedSet.has(member.id)
                        return (
                          <label
                            key={member.id}
                            className="flex items-center gap-3 px-3 py-1.5 min-h-12 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleMember(member.id)}
                              className="h-5 w-5 rounded border-field accent-brand-700"
                            />
                            <span className="flex-1 min-w-0">
                              <span className="block text-subtitle font-medium text-ink">{member.full_name}</span>
                              <span className="block text-body text-muted">{member.member_code}</span>
                            </span>
                          </label>
                        )
                      })
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="label" htmlFor="event-title-input">Event title</label>
                <input
                  id="event-title-input"
                  className="input"
                  placeholder="Gensan Open 2026"
                  maxLength={120}
                  value={eventTitle}
                  onChange={(e) => setEventTitle(e.target.value)}
                />
              </div>

              <div>
                <label className="label" htmlFor="event-scheduled-at">Start date & time (optional)</label>
                <input
                  id="event-scheduled-at"
                  type="datetime-local"
                  className="input"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                />
              </div>

              {venues.length > 0 ? (
                <div>
                  <label className="label" htmlFor="event-venue-select">Location (optional)</label>
                  <select
                    id="event-venue-select"
                    className="input"
                    value={venueId}
                    onChange={(e) => setVenueId(e.target.value)}
                  >
                    <option value="">All club locations</option>
                    {venues.map((v) => (
                      <option key={v.id} value={v.id}>{v.name}</option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div className="space-y-3 border-t border-line pt-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-subtitle font-semibold text-ink">
                    Divisions ({divisions.length})
                  </p>
                  <button
                    type="button"
                    disabled={divisions.length >= 20}
                    onClick={addDivisionRow}
                    className="btn-compact"
                  >
                    <Plus size={16} aria-hidden />
                    Add division
                  </button>
                </div>

                {divisions.map((div, index) => (
                  <div key={div.key} className="rounded-xl border border-line p-3 space-y-2.5 bg-slate-50/60">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-body font-bold text-ink">Division {index + 1}</span>
                      {divisions.length > 1 ? (
                        <button
                          type="button"
                          onClick={() => removeDivisionRow(div.key)}
                          aria-label={`Remove division ${index + 1}`}
                          className="btn-compact btn-compact-danger"
                        >
                          <Trash2 size={14} aria-hidden />
                          Remove
                        </button>
                      ) : null}
                    </div>

                    <div className="space-y-1.5">
                      <label className="label" htmlFor={`div-cat-${div.key}`}>Category</label>
                      <input
                        id={`div-cat-${div.key}`}
                        type="text"
                        className="input"
                        maxLength={80}
                        placeholder="e.g. Men's Doubles, Women's Doubles, Mixed Doubles"
                        value={div.category_name}
                        onChange={(e) => updateDivision(div.key, { category_name: e.target.value })}
                      />
                      <div className="flex flex-wrap gap-1">
                        {CATEGORY_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => updateDivision(div.key, { category_name: preset })}
                            className={`rounded-lg border px-2 py-0.5 text-caption ${
                              div.category_name.trim().toLowerCase() === preset.toLowerCase()
                                ? 'border-brand-700 bg-brand-50 font-semibold text-brand-900'
                                : 'border-line bg-white text-muted hover:text-ink'
                            }`}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="label" htmlFor={`div-name-${div.key}`}>Division name (skill / age)</label>
                      <input
                        id={`div-name-${div.key}`}
                        className="input"
                        maxLength={80}
                        value={div.division_label}
                        onChange={(e) => updateDivision(div.key, { division_label: e.target.value })}
                      />
                    </div>

                    <div>
                      <label className="label" htmlFor={`div-format-${div.key}`}>Format</label>
                      <select
                        id={`div-format-${div.key}`}
                        className="input"
                        value={div.format}
                        onChange={(e) => {
                          const nextFmt = e.target.value as TournamentFormat
                          updateDivision(div.key, {
                            format: nextFmt,
                            team_mode: isQueueLikeFormat(nextFmt) ? 'random_pairs' : div.team_mode,
                          })
                        }}
                      >
                        {(Object.keys(TOURNAMENT_FORMAT_LABEL) as TournamentFormat[]).map((fmt) => (
                          <option key={fmt} value={fmt}>{TOURNAMENT_FORMAT_LABEL[fmt]}</option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <p className="label">Team size</p>
                        <div className="segmented">
                          <button
                            type="button"
                            aria-pressed={div.team_size === 2}
                            onClick={() => updateDivision(div.key, { team_size: 2 })}
                          >
                            Doubles (2v2)
                          </button>
                          <button
                            type="button"
                            aria-pressed={div.team_size === 1}
                            onClick={() => updateDivision(div.key, { team_size: 1 })}
                          >
                            Singles (1v1)
                          </button>
                        </div>
                      </div>
                      <div>
                        <p className="label">Scoring</p>
                        <div className="segmented">
                          <button
                            type="button"
                            aria-pressed={div.match_format === 'single_game'}
                            onClick={() => updateDivision(div.key, { match_format: 'single_game' })}
                          >
                            1 game
                          </button>
                          <button
                            type="button"
                            aria-pressed={div.match_format === 'best_of_3'}
                            onClick={() => updateDivision(div.key, { match_format: 'best_of_3' })}
                          >
                            Best of 3
                          </button>
                        </div>
                      </div>
                    </div>

                    {isStructuredTeamFormat(div.format) && div.team_size === 2 ? (
                      <div>
                        <p className="label">Pairing</p>
                        <div className="segmented">
                          <button
                            type="button"
                            aria-pressed={div.team_mode === 'fixed'}
                            onClick={() => updateDivision(div.key, { team_mode: 'fixed' })}
                          >
                            Fixed teams
                          </button>
                          <button
                            type="button"
                            aria-pressed={div.team_mode === 'random_pairs'}
                            onClick={() => updateDivision(div.key, { team_mode: 'random_pairs' })}
                          >
                            Random pairs
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {div.format === 'pools_knockout' ? (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="label" htmlFor={`div-pools-${div.key}`}>Pools (2–8)</label>
                          <input
                            id={`div-pools-${div.key}`}
                            type="number"
                            min={2}
                            max={8}
                            className="input"
                            value={div.pool_count}
                            onChange={(e) => updateDivision(div.key, { pool_count: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="label" htmlFor={`div-qual-${div.key}`}>Advance / pool</label>
                          <input
                            id={`div-qual-${div.key}`}
                            type="number"
                            min={1}
                            max={4}
                            className="input"
                            value={div.qualifiers_per_pool}
                            onChange={(e) => updateDivision(div.key, { qualifiers_per_pool: e.target.value })}
                          />
                        </div>
                      </div>
                    ) : null}

                    {(div.format === 'single_elimination' || div.format === 'pools_knockout') ? (
                      <label className="flex items-center gap-2.5 min-h-12 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={div.has_third_place}
                          onChange={(e) => updateDivision(div.key, { has_third_place: e.target.checked })}
                          className="h-5 w-5 rounded border-field accent-brand-700"
                        />
                        <span className="text-body font-medium text-ink">3rd-place Bronze match</span>
                      </label>
                    ) : null}

                    {div.format === 'swiss' ? (
                      <div>
                        <label className="label" htmlFor={`div-swiss-${div.key}`}>Swiss rounds (optional)</label>
                        <input
                          id={`div-swiss-${div.key}`}
                          type="number"
                          min={1}
                          max={10}
                          className="input"
                          value={div.swiss_rounds}
                          onChange={(e) => updateDivision(div.key, { swiss_rounds: e.target.value })}
                        />
                      </div>
                    ) : null}

                    {div.format === 'king_of_the_court' ? (
                      <div>
                        <label className="label" htmlFor={`div-kotc-${div.key}`}>Win streak cap (optional)</label>
                        <input
                          id={`div-kotc-${div.key}`}
                          type="number"
                          min={1}
                          max={20}
                          className="input"
                          value={div.kotc_win_streak_cap}
                          onChange={(e) => updateDivision(div.key, { kotc_win_streak_cap: e.target.value })}
                        />
                      </div>
                    ) : null}

                    <label className="flex items-center gap-2.5 min-h-12 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={div.counts_for_leaderboard}
                        onChange={(e) => updateDivision(div.key, { counts_for_leaderboard: e.target.checked })}
                        className="h-5 w-5 rounded border-field accent-brand-700"
                      />
                      <span className="text-body font-medium text-ink">Count for club leaderboard</span>
                    </label>

                    <div className="space-y-2 border-t border-line/70 pt-2">
                      <label className="flex items-center gap-2.5 min-h-12 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={div.registration_open}
                          onChange={(e) => updateDivision(div.key, { registration_open: e.target.checked })}
                          className="h-5 w-5 rounded border-field accent-brand-700"
                        />
                        <span className="text-body font-medium text-ink">Open self-registration</span>
                      </label>

                      {div.registration_open ? (
                        <div className="space-y-2 rounded-xl border border-line bg-white p-2.5">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div>
                              <label className="label" htmlFor={`div-max-${div.key}`}>Max entries</label>
                              <input
                                id={`div-max-${div.key}`}
                                type="number"
                                min={1}
                                max={256}
                                placeholder="Unlimited"
                                className="input"
                                value={div.max_entries}
                                onChange={(e) => updateDivision(div.key, { max_entries: e.target.value })}
                              />
                            </div>
                            <div>
                              <label className="label" htmlFor={`div-fee-mode-${div.key}`}>Entry fee</label>
                              <select
                                id={`div-fee-mode-${div.key}`}
                                className="input"
                                value={div.fee_mode}
                                onChange={(e) => updateDivision(div.key, { fee_mode: e.target.value as TournamentFeeMode })}
                              >
                                <option value="free">Free</option>
                                <option value="per_player">Per player</option>
                                <option value="per_team">Per team</option>
                              </select>
                            </div>
                          </div>
                          {div.fee_mode !== 'free' ? (
                            <div>
                              <label className="label" htmlFor={`div-fee-php-${div.key}`}>Fee amount (PHP)</label>
                              <input
                                id={`div-fee-php-${div.key}`}
                                type="number"
                                min={0}
                                step="1"
                                className="input"
                                value={div.entry_fee_php}
                                onChange={(e) => updateDivision(div.key, { entry_fee_php: e.target.value })}
                              />
                            </div>
                          ) : null}
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div>
                              <label className="label" htmlFor={`div-eligibility-${div.key}`}>Who may join</label>
                              <select
                                id={`div-eligibility-${div.key}`}
                                className="input"
                                value={div.eligibility}
                                onChange={(e) => updateDivision(div.key, { eligibility: e.target.value as EventEligibility })}
                              >
                                <option value="everyone">Anyone (non-members welcome)</option>
                                <option value="members_only">Club members only</option>
                              </select>
                            </div>
                            <div>
                              <label className="label" htmlFor={`div-offer-mins-${div.key}`}>Waitlist offer time</label>
                              <select
                                id={`div-offer-mins-${div.key}`}
                                className="input"
                                value={div.waitlist_offer_minutes}
                                onChange={(e) => updateDivision(div.key, { waitlist_offer_minutes: Number(e.target.value) })}
                              >
                                <option value={30}>30 minutes</option>
                                <option value={60}>1 hour</option>
                                <option value={120}>2 hours</option>
                                <option value={240}>4 hours</option>
                                <option value={720}>12 hours</option>
                                <option value={1440}>24 hours</option>
                              </select>
                            </div>
                          </div>
                          <div>
                            <label className="label" htmlFor={`div-plat-fee-${div.key}`}>Platform fee (PHP)</label>
                            <input
                              id={`div-plat-fee-${div.key}`}
                              type="number"
                              min={0}
                              max={10000}
                              step="1"
                              className="input"
                              value={div.platform_fee_php}
                              onChange={(e) => updateDivision(div.key, { platform_fee_php: e.target.value })}
                            />
                          </div>
                          <div className="flex flex-wrap gap-x-4 gap-y-1">
                            <label className="flex items-center gap-2 min-h-12 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={div.is_published}
                                onChange={(e) => updateDivision(div.key, { is_published: e.target.checked })}
                                className="h-5 w-5 rounded border-field accent-brand-700"
                              />
                              <span className="text-body font-medium text-ink">Publish share link</span>
                            </label>
                            <label className="flex items-center gap-2 min-h-12 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={div.waitlist_enabled}
                                onChange={(e) => updateDivision(div.key, { waitlist_enabled: e.target.checked })}
                                className="h-5 w-5 rounded border-field accent-brand-700"
                              />
                              <span className="text-body font-medium text-ink">Enable waitlist</span>
                            </label>
                            {isStructuredTeamFormat(div.format) && div.team_size === 2 && div.team_mode === 'fixed' ? (
                              <label className="flex items-center gap-2 min-h-12 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={div.allow_free_agents}
                                  onChange={(e) => updateDivision(div.key, { allow_free_agents: e.target.checked })}
                                  className="h-5 w-5 rounded border-field accent-brand-700"
                                />
                                <span className="text-body font-medium text-ink">Allow free agents</span>
                              </label>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          <div>
            <label className="label" htmlFor="tournament-notes-input">Notes (optional)</label>
            <input
              id="tournament-notes-input"
              className="input"
              placeholder="First to 11, rally scoring"
              maxLength={240}
              aria-describedby="tournament-notes-hint"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
            <p id="tournament-notes-hint" className="mt-1 text-body text-muted">
              Everyone can see this on the public tournament page, so leave out anything private.
            </p>
          </div>
        </div>

        <div className="play-dialog-foot space-y-2">
          {error ? (
            <p role="alert" className="text-body font-semibold text-red-700">{error}</p>
          ) : null}
          <button
            type="button"
            disabled={saving}
            aria-busy={saving}
            onClick={() => void submit()}
            className="btn-primary max-sm:w-full"
          >
            <Check size={18} aria-hidden />
            {saving
              ? 'Creating…'
              : isEventMode
                ? 'Create event'
                : 'Create tournament'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
