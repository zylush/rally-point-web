import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowDown,
  ArrowUp,
  Check,
  Lock,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Shuffle,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react'
import { api } from '../lib/api'
import { isQueueLikeFormat, isStructuredTeamFormat } from '../lib/tournamentFormats'
import type {
  EventEligibility,
  Member,
  TournamentDetail,
  TournamentEntry,
  TournamentFeeMode,
  TournamentTeam,
} from '../types'
import { DEFAULT_WAITLIST_OFFER_MINUTES } from '../types'

const OFFER_WINDOW_OPTIONS = [
  { minutes: 30, label: '30 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
  { minutes: 240, label: '4 hours' },
  { minutes: 720, label: '12 hours' },
  { minutes: 1440, label: '24 hours' },
]

function isoToManilaInput(iso?: string | null): string {
  if (!iso) return ''
  const ms = new Date(iso).getTime()
  if (Number.isNaN(ms)) return ''
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 16)
}

function manilaInputToIso(raw: string): string | null {
  const clean = raw.trim()
  if (!clean) return null
  const parsed = new Date(`${clean}:00+08:00`)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message : fallback
}

export function TournamentAdminControls({
  detail,
  roster,
  clubSlug,
  onDetailChange,
  onToast,
}: {
  detail: TournamentDetail
  roster: Member[]
  clubSlug: string
  onDetailChange: (updated: TournamentDetail) => void
  onToast: (message: string) => void
}) {
  const { tournament } = detail
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const [editingRoster, setEditingRoster] = useState(false)
  const [rosterSearch, setRosterSearch] = useState('')
  const [editedPlayerIds, setEditedPlayerIds] = useState<string[]>([])
  const [guestName, setGuestName] = useState('')
  const [manageEntriesOpen, setManageEntriesOpen] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [resetReason, setResetReason] = useState('')

  const [teamEntry1Id, setTeamEntry1Id] = useState('')
  const [teamEntry2Id, setTeamEntry2Id] = useState('')
  const [customTeamName, setCustomTeamName] = useState('')

  const [latePlayerId, setLatePlayerId] = useState('')
  const [pauseListOpen, setPauseListOpen] = useState(false)

  const [liveAdjOpen, setLiveAdjOpen] = useState(false)
  const [subTeamId, setSubTeamId] = useState('')
  const [subOldEntryId, setSubOldEntryId] = useState('')
  const [subType, setSubType] = useState<'member' | 'guest'>('member')
  const [subNewMemberId, setSubNewMemberId] = useState('')
  const [subNewGuestName, setSubNewGuestName] = useState('')
  const [swapTeam1Id, setSwapTeam1Id] = useState('')
  const [swapTeam2Id, setSwapTeam2Id] = useState('')
  const [walkoverTeamId, setWalkoverTeamId] = useState('')

  const [regSettingsOpen, setRegSettingsOpen] = useState(false)
  const [regOpen, setRegOpen] = useState(Boolean(tournament.registration_open))
  const [regMaxEntries, setRegMaxEntries] = useState(
    tournament.max_entries != null ? String(tournament.max_entries) : '',
  )
  const [regFeeMode, setRegFeeMode] = useState<TournamentFeeMode>(tournament.fee_mode ?? 'free')
  const [regEntryFee, setRegEntryFee] = useState(
    tournament.entry_fee_php != null ? String(tournament.entry_fee_php) : '0',
  )
  const [regOpensAt, setRegOpensAt] = useState(() => isoToManilaInput(tournament.registration_opens_at))
  const [regClosesAt, setRegClosesAt] = useState(() => isoToManilaInput(tournament.registration_closes_at))
  const [regWaitlist, setRegWaitlist] = useState(tournament.waitlist_enabled ?? true)
  const [regFreeAgents, setRegFreeAgents] = useState(tournament.allow_free_agents ?? true)
  const [regPublished, setRegPublished] = useState(tournament.is_published ?? true)
  const [regEligibility, setRegEligibility] = useState<EventEligibility>(tournament.eligibility ?? 'everyone')
  const [regPlatformFee, setRegPlatformFee] = useState(String(tournament.platform_fee_php ?? 0))
  const [regOfferMinutes, setRegOfferMinutes] = useState(tournament.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES)

  useEffect(() => {
    setActionError(null)
    setConfirmCancel(false)
    setEditingRoster(false)
  }, [tournament.id, tournament.status])

  useEffect(() => {
    setRegOpen(Boolean(tournament.registration_open))
    setRegMaxEntries(tournament.max_entries != null ? String(tournament.max_entries) : '')
    setRegFeeMode(tournament.fee_mode ?? 'free')
    setRegEntryFee(tournament.entry_fee_php != null ? String(tournament.entry_fee_php) : '0')
    setRegOpensAt(isoToManilaInput(tournament.registration_opens_at))
    setRegClosesAt(isoToManilaInput(tournament.registration_closes_at))
    setRegWaitlist(tournament.waitlist_enabled ?? true)
    setRegFreeAgents(tournament.allow_free_agents ?? true)
    setRegPublished(tournament.is_published ?? true)
    setRegEligibility(tournament.eligibility ?? 'everyone')
    setRegPlatformFee(String(tournament.platform_fee_php ?? 0))
    setRegOfferMinutes(tournament.waitlist_offer_minutes ?? DEFAULT_WAITLIST_OFFER_MINUTES)
  }, [
    tournament.id,
    tournament.registration_open,
    tournament.max_entries,
    tournament.fee_mode,
    tournament.entry_fee_php,
    tournament.registration_opens_at,
    tournament.registration_closes_at,
    tournament.waitlist_enabled,
    tournament.allow_free_agents,
    tournament.is_published,
    tournament.eligibility,
    tournament.platform_fee_php,
    tournament.waitlist_offer_minutes,
  ])

  const entriesList: TournamentEntry[] = useMemo(() => {
    if (detail.entries && detail.entries.length > 0) return detail.entries
    return detail.players.map((p) => ({
      entry_id: p.entry_id ?? p.member_id,
      member_id: p.member_id,
      guest_name: p.is_guest ? p.full_name : null,
      is_guest: Boolean(p.is_guest),
      is_active: true,
      full_name: p.full_name,
      nickname: p.nickname ?? null,
      photo_path: p.photo_path ?? null,
      photo_url: p.photo_url ?? null,
    }))
  }, [detail.entries, detail.players])

  const filteredRoster = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase()
    if (!q) return roster
    return roster.filter(
      (m) => m.full_name.toLowerCase().includes(q) || m.member_code.toLowerCase().includes(q),
    )
  }, [roster, rosterSearch])

  const availableLatePlayers = useMemo(() => {
    const current = new Set(entriesList.map((e) => e.member_id).filter((id): id is string => Boolean(id)))
    return roster.filter((m) => !current.has(m.id))
  }, [roster, entriesList])

  const assignedEntryIds = useMemo(() => {
    const used = new Set<string>()
    for (const team of detail.teams) {
      for (const id of team.entry_ids ?? []) used.add(id)
      for (const p of team.players) {
        if (p.entry_id) used.add(p.entry_id)
        else if (p.member_id) {
          const match = entriesList.find((e) => e.member_id === p.member_id)
          if (match) used.add(match.entry_id)
        }
      }
    }
    return used
  }, [detail.teams, entriesList])

  const unassignedEntries = useMemo(
    () => entriesList.filter((e) => !assignedEntryIds.has(e.entry_id)),
    [entriesList, assignedEntryIds],
  )

  const sortedTeams = useMemo(
    () => detail.teams.slice().sort((a, b) => a.seed - b.seed),
    [detail.teams],
  )

  const selectedSubTeam: TournamentTeam | undefined = useMemo(
    () => detail.teams.find((t) => t.id === subTeamId) ?? detail.teams[0],
    [detail.teams, subTeamId],
  )

  const selectedSubTeamEntries = useMemo(() => {
    if (!selectedSubTeam) return [] as { entryId: string; label: string }[]
    if (selectedSubTeam.players.length > 0) {
      return selectedSubTeam.players.map((p) => {
        const matched = p.entry_id
          ? entriesList.find((e) => e.entry_id === p.entry_id)
          : entriesList.find((e) => e.member_id === p.member_id)
        return {
          entryId: p.entry_id ?? matched?.entry_id ?? p.member_id,
          label: p.full_name,
        }
      })
    }
    return (selectedSubTeam.entry_ids ?? []).map((id) => {
      const e = entriesList.find((row) => row.entry_id === id)
      return { entryId: id, label: e?.full_name ?? id }
    })
  }, [selectedSubTeam, entriesList])

  const canAdvancePools = useMemo(() => {
    if (tournament.format !== 'pools_knockout') return false
    const poolMatches = detail.matches.filter((m) => (m.stage ?? 'main') === 'pool' && m.status !== 'voided')
    const knockoutMatches = detail.matches.filter((m) => (m.stage ?? 'main') === 'main' && m.status !== 'voided')
    if (poolMatches.length === 0 || knockoutMatches.length > 0) return false
    return poolMatches.every((m) => m.status === 'completed' || m.status === 'bye')
  }, [tournament.format, detail.matches])

  const swissProgress = useMemo(() => {
    if (tournament.format !== 'swiss') return { canDrawNext: false, canFinish: false }
    const swissMatches = detail.matches.filter((m) => m.status !== 'voided')
    if (swissMatches.length === 0) return { canDrawNext: false, canFinish: false }
    const maxRound = swissMatches.reduce((max, m) => Math.max(max, m.round_number), 0)
    const currentRoundMatches = swissMatches.filter((m) => m.round_number === maxRound)
    const roundDone = currentRoundMatches.every((m) => m.status === 'completed' || m.status === 'bye')
    const maxAllowed = tournament.swiss_rounds ?? Math.max(1, Math.ceil(Math.log2(Math.max(detail.teams.length, 2))))
    const noActive = !swissMatches.some((m) => m.status === 'ready' || m.status === 'playing')
    return {
      canDrawNext: roundDone && maxRound < maxAllowed,
      canFinish: roundDone && noActive,
    }
  }, [tournament.format, tournament.swiss_rounds, detail.matches, detail.teams.length])

  async function runAdminAction(key: string, fn: () => Promise<TournamentDetail>, successToast: string) {
    if (actionBusy) return
    setActionBusy(key)
    setActionError(null)
    try {
      const updated = await fn()
      onDetailChange(updated)
      onToast(successToast)
    } catch (cause) {
      setActionError(errorMessage(cause, 'Action could not be completed.'))
    } finally {
      setActionBusy(null)
    }
  }

  function startEditingRoster() {
    setEditedPlayerIds(
      entriesList.map((e) => e.member_id).filter((id): id is string => Boolean(id)),
    )
    setRosterSearch('')
    setActionError(null)
    setEditingRoster(true)
  }

  async function saveRoster() {
    if (actionBusy) return
    await runAdminAction(
      'roster',
      () => api.setTournamentPlayers(tournament.id, editedPlayerIds, clubSlug),
      'Player roster updated.',
    )
    setEditingRoster(false)
  }

  async function addGuest() {
    const clean = guestName.trim()
    if (!clean || actionBusy || typeof api.addTournamentGuest !== 'function') return
    await runAdminAction(
      'guest',
      () => api.addTournamentGuest(tournament.id, clean, clubSlug),
      `${clean} added.`,
    )
    setGuestName('')
  }

  async function addLatePlayer() {
    if (!latePlayerId || actionBusy) return
    const nextIds = [
      ...entriesList.map((e) => e.member_id).filter((id): id is string => Boolean(id)),
      latePlayerId,
    ]
    await runAdminAction(
      'late-player',
      () => api.setTournamentPlayers(tournament.id, nextIds, clubSlug),
      'Player added to queue.',
    )
    setLatePlayerId('')
  }

  async function handleCreateTeam() {
    if (actionBusy || typeof api.upsertTournamentTeam !== 'function') return
    if (!teamEntry1Id) {
      setActionError('Select Player 1 for the team.')
      return
    }
    if (tournament.team_size === 2 && (!teamEntry2Id || teamEntry1Id === teamEntry2Id)) {
      setActionError('Select two different players for a doubles team.')
      return
    }
    await runAdminAction(
      'team-add',
      () => api.upsertTournamentTeam({
        tournament_id: tournament.id,
        entry_1_id: teamEntry1Id,
        entry_2_id: tournament.team_size === 2 ? teamEntry2Id : null,
        team_name: customTeamName.trim() || null,
      }, clubSlug),
      'Team added.',
    )
    setTeamEntry1Id('')
    setTeamEntry2Id('')
    setCustomTeamName('')
  }

  async function handleAutoPairRemaining() {
    if (actionBusy || typeof api.upsertTournamentTeam !== 'function') return
    const teamSize = tournament.team_size
    if (unassignedEntries.length < teamSize) return
    const remainingSlots = Math.max(0, 32 - detail.teams.length)
    if (remainingSlots === 0) {
      setActionError('Tournaments support up to 32 teams.')
      return
    }
    const shuffled = unassignedEntries.slice()
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
    }
    const pairCount = Math.min(Math.floor(shuffled.length / teamSize), remainingSlots)
    if (pairCount <= 0) return

    setActionBusy('team-auto-pair')
    setActionError(null)
    let lastDetail: TournamentDetail | null = null
    let createdCount = 0
    try {
      for (let i = 0; i < pairCount; i += 1) {
        const e1 = shuffled[i * teamSize]
        const e2 = teamSize === 2 ? shuffled[i * 2 + 1] : null
        lastDetail = await api.upsertTournamentTeam(
          {
            tournament_id: tournament.id,
            entry_1_id: e1.entry_id,
            entry_2_id: e2 ? e2.entry_id : null,
            team_name: null,
          },
          clubSlug,
        )
        createdCount += 1
      }
      if (lastDetail) onDetailChange(lastDetail)
      setTeamEntry1Id('')
      setTeamEntry2Id('')
      setCustomTeamName('')
      const leftover = shuffled.length - createdCount * teamSize
      const unit = createdCount === 1 ? 'team' : 'teams'
      const leftoverText = leftover > 0
        ? ` (${leftover} ${leftover === 1 ? 'player' : 'players'} left unassigned)`
        : ''
      if (teamSize === 2) {
        onToast(
          leftover > 0
            ? `Paired ${createdCount} ${unit}${leftoverText}.`
            : `Auto-paired ${createdCount} ${unit}.`,
        )
      } else {
        onToast(`Added ${createdCount} ${unit}${leftoverText}.`)
      }
    } catch (cause) {
      if (lastDetail) onDetailChange(lastDetail)
      setActionError(errorMessage(cause, 'Could not auto-pair remaining players.'))
    } finally {
      setActionBusy(null)
    }
  }

  async function moveSeed(index: number, direction: -1 | 1) {
    if (actionBusy || typeof api.reorderTournamentSeeds !== 'function') return
    const targetIndex = index + direction
    if (targetIndex < 0 || targetIndex >= sortedTeams.length) return
    const nextOrder = sortedTeams.map((t) => t.id)
    ;[nextOrder[index], nextOrder[targetIndex]] = [nextOrder[targetIndex], nextOrder[index]]
    await runAdminAction(
      `seed-${sortedTeams[index].id}`,
      () => api.reorderTournamentSeeds(tournament.id, nextOrder, clubSlug),
      'Seed order updated.',
    )
  }

  async function handleSubstitute() {
    if (actionBusy || typeof api.substituteTournamentPlayer !== 'function') return
    const teamId = selectedSubTeam?.id
    const oldEntryId = subOldEntryId || selectedSubTeamEntries[0]?.entryId
    if (!teamId || !oldEntryId) {
      setActionError('Choose the team and player to replace.')
      return
    }
    if (subType === 'member' && !subNewMemberId) {
      setActionError('Choose a club member to substitute in.')
      return
    }
    if (subType === 'guest' && !subNewGuestName.trim()) {
      setActionError('Enter the replacement guest name.')
      return
    }
    await runAdminAction(
      'substitute',
      () => api.substituteTournamentPlayer({
        tournament_id: tournament.id,
        team_id: teamId,
        old_entry_id: oldEntryId,
        new_member_id: subType === 'member' ? subNewMemberId : null,
        new_guest_name: subType === 'guest' ? subNewGuestName.trim() : null,
      }, clubSlug),
      'Player substituted.',
    )
    setSubNewMemberId('')
    setSubNewGuestName('')
  }

  async function handleSwapTeams() {
    if (actionBusy || typeof api.swapUnplayedMatchTeams !== 'function') return
    if (!swapTeam1Id || !swapTeam2Id || swapTeam1Id === swapTeam2Id) {
      setActionError('Select two different teams to swap.')
      return
    }
    await runAdminAction(
      'swap',
      () => api.swapUnplayedMatchTeams(tournament.id, swapTeam1Id, swapTeam2Id, clubSlug),
      'Unplayed teams swapped.',
    )
    setSwapTeam1Id('')
    setSwapTeam2Id('')
  }

  async function saveRegistrationSettings() {
    if (actionBusy || typeof api.updateTournamentRegistrationSettings !== 'function') return
    let maxEntries: number | null = null
    if (regMaxEntries.trim()) {
      const parsedMax = Number(regMaxEntries.trim())
      if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 256) {
        setActionError('Max entries must be a whole number between 1 and 256.')
        return
      }
      maxEntries = parsedMax
    }
    let feePhp = 0
    if (regFeeMode !== 'free') {
      const parsedFee = Number(regEntryFee.trim() || '0')
      if (Number.isNaN(parsedFee) || parsedFee < 0) {
        setActionError('Entry fee must be 0 or higher.')
        return
      }
      feePhp = parsedFee
    }
    const platformFeePhp = Number(regPlatformFee.trim() || '0')
    if (Number.isNaN(platformFeePhp) || platformFeePhp < 0 || platformFeePhp > 10000) {
      setActionError('Platform fee must be between 0 and 10,000 PHP.')
      return
    }
    await runAdminAction(
      'reg-settings',
      async () => {
        const updated = await api.updateTournamentRegistrationSettings({
          tournament_id: tournament.id,
          registration_open: regOpen,
          registration_opens_at: manilaInputToIso(regOpensAt),
          registration_closes_at: manilaInputToIso(regClosesAt),
          max_entries: maxEntries,
          fee_mode: regFeeMode,
          entry_fee_php: regFeeMode === 'free' ? 0 : feePhp,
          waitlist_enabled: regWaitlist,
          allow_free_agents: regFreeAgents,
        }, clubSlug)
        if (typeof api.updateTournamentShareSettings === 'function') {
          return api.updateTournamentShareSettings({
            tournament_id: tournament.id,
            is_published: regPublished,
            eligibility: regEligibility,
            platform_fee_php: platformFeePhp,
            waitlist_offer_minutes: regOfferMinutes,
          }, clubSlug)
        }
        return updated
      },
      'Registration settings saved.',
    )
    setRegSettingsOpen(false)
  }

  async function handleWalkover() {
    if (actionBusy || typeof api.setTeamWalkover !== 'function') return
    const activeTeams = detail.teams.filter((t) => !t.is_withdrawn)
    const targetId = walkoverTeamId || activeTeams[0]?.id
    if (!targetId) {
      setActionError('Select an active team to withdraw.')
      return
    }
    await runAdminAction(
      'walkover',
      () => api.setTeamWalkover(tournament.id, targetId, clubSlug),
      'Team withdrawn by walkover.',
    )
    setWalkoverTeamId('')
  }

  const playerCount = entriesList.length
  const isLegacySingleElimRandom = tournament.format === 'single_elimination' && (tournament.team_mode ?? 'random_pairs') === 'random_pairs'
  const rosterHint = tournament.status === 'setup'
    ? isLegacySingleElimRandom && tournament.team_size === 2
      ? (playerCount < 4 || playerCount % 2 !== 0
          ? 'Doubles brackets need an even number of players (at least 4).'
          : `${playerCount / 2} randomized teams will enter the bracket.`)
      : isLegacySingleElimRandom && tournament.team_size === 1
        ? (playerCount < 2
            ? 'Singles brackets need at least 2 players.'
            : `${playerCount} players ready for randomized seeding.`)
        : isStructuredTeamFormat(tournament.format)
          ? (tournament.team_mode === 'fixed'
              ? `${detail.teams.length} fixed ${detail.teams.length === 1 ? 'team' : 'teams'} configured (${playerCount} players added).`
              : `${playerCount} players ready for draw.`)
          : playerCount < tournament.team_size * 2
            ? `Add at least ${tournament.team_size * 2} players before starting the queue.`
            : `${playerCount} players ready to rotate.`
    : null

  if (tournament.status === 'setup') {
    const structured = isStructuredTeamFormat(tournament.format)
    const drawButtonLabel = isLegacySingleElimRandom
      ? 'Randomize teams & bracket'
      : (tournament.team_mode ?? 'random_pairs') === 'random_pairs'
        ? 'Randomize teams & draw'
        : 'Generate draw'

    return (
      <section className="card p-4 space-y-3" aria-label="Tournament setup controls">
        <div className="space-y-1">
          <p className="text-subtitle font-bold text-ink">Setup controls</p>
          {rosterHint ? <p className="text-body text-muted">{rosterHint}</p> : null}
        </div>

        {actionError ? (
          <p role="alert" className="text-body font-semibold text-red-700">{actionError}</p>
        ) : null}

        {editingRoster ? (
          <div className="space-y-3 rounded-2xl border border-line p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-body font-semibold text-ink">Select players ({editedPlayerIds.length})</p>
              <button
                type="button"
                onClick={() => setEditingRoster(false)}
                className="control-feedback play-quiet"
              >
                Close
              </button>
            </div>
            <div className="relative">
              <Search size={18} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
              <input
                type="search"
                aria-label="Filter club players"
                placeholder="Search players…"
                className="input input-with-icon"
                value={rosterSearch}
                onChange={(e) => setRosterSearch(e.target.value)}
              />
            </div>
            <div className="max-h-48 overflow-y-auto divide-y divide-line rounded-xl border border-line">
              {filteredRoster.map((m) => {
                const checked = editedPlayerIds.includes(m.id)
                return (
                  <label key={m.id} className="flex items-center gap-3 px-3 py-2 min-h-12 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setEditedPlayerIds((prev) =>
                          prev.includes(m.id) ? prev.filter((id) => id !== m.id) : [...prev, m.id],
                        )
                      }
                      className="h-5 w-5 rounded border-field accent-brand-700"
                    />
                    <span className="text-subtitle font-medium text-ink">{m.full_name}</span>
                  </label>
                )
              })}
            </div>
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              aria-busy={actionBusy === 'roster'}
              onClick={() => void saveRoster()}
              className="btn-primary max-sm:w-full"
            >
              <Check size={18} aria-hidden />
              Save roster
            </button>
          </div>
        ) : null}

        <div className="action-row">
          {!editingRoster ? (
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              onClick={startEditingRoster}
              className="btn-secondary"
            >
              <UserPlus size={18} aria-hidden />
              Edit players
            </button>
          ) : null}
          {structured ? (
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              aria-busy={actionBusy === 'draw'}
              onClick={() =>
                void runAdminAction(
                  'draw',
                  () => api.generateTournamentDraw(tournament.id, clubSlug),
                  'Draw generated.',
                )
              }
              className="btn-secondary"
            >
              <Shuffle size={18} aria-hidden />
              {drawButtonLabel}
            </button>
          ) : null}
        </div>

        {typeof api.addTournamentGuest === 'function' ? (
          <div className="flex gap-2 items-center pt-1">
            <input
              type="text"
              aria-label="Walk-in guest name"
              placeholder="Walk-in guest name"
              maxLength={80}
              className="input min-w-0 flex-1 sm:max-w-[320px]"
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
            />
            <button
              type="button"
              disabled={!guestName.trim() || Boolean(actionBusy)}
              aria-busy={actionBusy === 'guest'}
              onClick={() => void addGuest()}
              className="btn-secondary shrink-0"
            >
              <UserPlus size={16} aria-hidden />
              Add guest
            </button>
          </div>
        ) : null}

        {entriesList.length > 0 && typeof api.removeTournamentEntry === 'function' ? (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setManageEntriesOpen((v) => !v)}
              className="btn-compact"
            >
              <Users size={16} aria-hidden />
              {manageEntriesOpen ? 'Hide entries' : `Manage entries (${entriesList.length})`}
            </button>
            {manageEntriesOpen ? (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {entriesList.map((entry) => (
                  <li key={entry.entry_id} className="flex items-center justify-between gap-2 px-3 py-2 min-h-12">
                    <span className="min-w-0 flex-1 text-body font-medium text-ink truncate">
                      {entry.full_name}
                      {entry.is_guest ? (
                        <span className="ml-2 pill bg-slate-100 text-slate-700">Guest</span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      onClick={() =>
                        void runAdminAction(
                          `remove-entry-${entry.entry_id}`,
                          () => api.removeTournamentEntry(tournament.id, entry.entry_id, clubSlug),
                          'Player removed.',
                        )
                      }
                      aria-label={`Remove ${entry.full_name}`}
                      className="btn-compact btn-compact-danger shrink-0"
                    >
                      <Trash2 size={14} aria-hidden />
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {typeof api.updateTournamentRegistrationSettings === 'function' ? (
          <div className="space-y-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={() => setRegSettingsOpen((v) => !v)}
              aria-expanded={regSettingsOpen}
              className="btn-secondary"
            >
              <SlidersHorizontal size={16} aria-hidden />
              Registration &amp; fees · {tournament.registration_open ? 'Open' : 'Closed'}
            </button>
            {regSettingsOpen ? (
              <div className="rounded-xl border border-line bg-slate-50/60 p-3 space-y-3" aria-label="Registration and fee settings">
                <label className="flex items-center gap-3 min-h-12 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={regPublished}
                    onChange={(e) => setRegPublished(e.target.checked)}
                    className="h-5 w-5 rounded border-field accent-brand-700"
                  />
                  <span className="text-subtitle font-medium text-ink">
                    Publish shareable link
                  </span>
                </label>

                <label className="flex items-center gap-3 min-h-12 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={regOpen}
                    onChange={(e) => setRegOpen(e.target.checked)}
                    className="h-5 w-5 rounded border-field accent-brand-700"
                  />
                  <span className="text-subtitle font-medium text-ink">
                    Open player self-registration
                  </span>
                </label>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor={`reg-eligibility-${tournament.id}`}>Who may join</label>
                    <select
                      id={`reg-eligibility-${tournament.id}`}
                      className="input"
                      value={regEligibility}
                      onChange={(e) => setRegEligibility(e.target.value as EventEligibility)}
                    >
                      <option value="everyone">Anyone (non-members welcome)</option>
                      <option value="members_only">Club members only</option>
                    </select>
                  </div>
                  <div>
                    <label className="label" htmlFor={`reg-offer-mins-${tournament.id}`}>Waitlist offer time</label>
                    <select
                      id={`reg-offer-mins-${tournament.id}`}
                      className="input"
                      value={regOfferMinutes}
                      onChange={(e) => setRegOfferMinutes(Number(e.target.value))}
                    >
                      {OFFER_WINDOW_OPTIONS.map((opt) => (
                        <option key={opt.minutes} value={opt.minutes}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="label" htmlFor={`reg-platform-fee-${tournament.id}`}>Platform fee (PHP)</label>
                  <input
                    id={`reg-platform-fee-${tournament.id}`}
                    type="number"
                    min={0}
                    max={10000}
                    step="1"
                    className="input"
                    value={regPlatformFee}
                    onChange={(e) => setRegPlatformFee(e.target.value)}
                  />
                  <p className="text-body text-muted">
                    Added on top of the entry fee and shown in the fee breakdown (default Php 0.00).
                  </p>
                </div>

                <div>
                  <label className="label" htmlFor={`reg-max-entries-${tournament.id}`}>Max entries (blank = unlimited)</label>
                  <input
                    id={`reg-max-entries-${tournament.id}`}
                    type="number"
                    min={1}
                    max={256}
                    placeholder="Unlimited"
                    className="input"
                    value={regMaxEntries}
                    onChange={(e) => setRegMaxEntries(e.target.value)}
                  />
                </div>

                <div className="space-y-2">
                  <p className="label">Entry fee</p>
                  <div className="segmented" role="group" aria-label="Entry fee mode">
                    <button
                      type="button"
                      aria-pressed={regFeeMode === 'free'}
                      onClick={() => setRegFeeMode('free')}
                    >
                      Free
                    </button>
                    <button
                      type="button"
                      aria-pressed={regFeeMode === 'per_player'}
                      onClick={() => setRegFeeMode('per_player')}
                    >
                      Per player
                    </button>
                    <button
                      type="button"
                      aria-pressed={regFeeMode === 'per_team'}
                      onClick={() => setRegFeeMode('per_team')}
                    >
                      Per team
                    </button>
                  </div>
                  {regFeeMode !== 'free' ? (
                    <div className="space-y-1">
                      <label className="label" htmlFor={`reg-fee-php-${tournament.id}`}>Entry fee (PHP)</label>
                      <input
                        id={`reg-fee-php-${tournament.id}`}
                        type="number"
                        min={0}
                        step="1"
                        className="input"
                        value={regEntryFee}
                        onChange={(e) => setRegEntryFee(e.target.value)}
                      />
                      <p className="text-body text-muted">
                        Players pay your club directly via GCash/Maya. Platform fee is set above (default Php 0.00).
                      </p>
                    </div>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor={`reg-opens-at-${tournament.id}`}>Registration opens (optional)</label>
                    <input
                      id={`reg-opens-at-${tournament.id}`}
                      type="datetime-local"
                      className="input"
                      value={regOpensAt}
                      onChange={(e) => setRegOpensAt(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor={`reg-closes-at-${tournament.id}`}>Registration closes (optional)</label>
                    <input
                      id={`reg-closes-at-${tournament.id}`}
                      type="datetime-local"
                      className="input"
                      value={regClosesAt}
                      onChange={(e) => setRegClosesAt(e.target.value)}
                    />
                  </div>
                </div>

                <label className="flex items-center gap-3 min-h-12 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={regWaitlist}
                    onChange={(e) => setRegWaitlist(e.target.checked)}
                    className="h-5 w-5 rounded border-field accent-brand-700"
                  />
                  <span className="text-body font-medium text-ink">
                    Enable waitlist when full
                  </span>
                </label>

                {structured && tournament.team_size === 2 && tournament.team_mode === 'fixed' ? (
                  <label className="flex items-center gap-3 min-h-12 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={regFreeAgents}
                      onChange={(e) => setRegFreeAgents(e.target.checked)}
                      className="h-5 w-5 rounded border-field accent-brand-700"
                    />
                    <span className="text-body font-medium text-ink">
                      Allow free-agent signups
                    </span>
                  </label>
                ) : null}

                <button
                  type="button"
                  disabled={Boolean(actionBusy)}
                  aria-busy={actionBusy === 'reg-settings'}
                  onClick={() => void saveRegistrationSettings()}
                  className="btn-primary"
                >
                  <Check size={16} aria-hidden />
                  Save registration settings
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {structured && typeof api.upsertTournamentTeam === 'function' ? (
          <div className="space-y-3 border-t border-line pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-subtitle font-semibold text-ink">Teams & seed order</p>
              {unassignedEntries.length >= tournament.team_size ? (
                <button
                  type="button"
                  disabled={Boolean(actionBusy)}
                  aria-busy={actionBusy === 'team-auto-pair'}
                  onClick={() => void handleAutoPairRemaining()}
                  className="btn-secondary shrink-0"
                >
                  <Shuffle size={16} aria-hidden />
                  {actionBusy === 'team-auto-pair'
                    ? (tournament.team_size === 2 ? 'Auto-pairing…' : 'Adding teams…')
                    : (tournament.team_size === 2 ? 'Auto-pair remaining' : 'Auto-add remaining')}
                </button>
              ) : null}
            </div>

            {unassignedEntries.length >= tournament.team_size ? (
              <div className="space-y-2 rounded-xl border border-line p-3 bg-slate-50/50">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor={`team-p1-${tournament.id}`}>Player 1</label>
                    <select
                      id={`team-p1-${tournament.id}`}
                      aria-label="Team player 1"
                      className="input"
                      value={teamEntry1Id}
                      onChange={(e) => setTeamEntry1Id(e.target.value)}
                    >
                      <option value="">Select player 1…</option>
                      {unassignedEntries.map((e) => (
                        <option key={e.entry_id} value={e.entry_id}>
                          {e.full_name}{e.is_guest ? ' (Guest)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  {tournament.team_size === 2 ? (
                    <div>
                      <label className="label" htmlFor={`team-p2-${tournament.id}`}>Player 2</label>
                      <select
                        id={`team-p2-${tournament.id}`}
                        aria-label="Team player 2"
                        className="input"
                        value={teamEntry2Id}
                        onChange={(e) => setTeamEntry2Id(e.target.value)}
                      >
                        <option value="">Select player 2…</option>
                        {unassignedEntries
                          .filter((e) => e.entry_id !== teamEntry1Id)
                          .map((e) => (
                            <option key={e.entry_id} value={e.entry_id}>
                              {e.full_name}{e.is_guest ? ' (Guest)' : ''}
                            </option>
                          ))}
                      </select>
                    </div>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2 items-center">
                  <input
                    type="text"
                    aria-label="Team name (optional)"
                    placeholder="Team name (optional)"
                    maxLength={80}
                    className="input min-w-0 flex-1"
                    value={customTeamName}
                    onChange={(e) => setCustomTeamName(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={Boolean(actionBusy)}
                    aria-busy={actionBusy === 'team-add'}
                    onClick={() => void handleCreateTeam()}
                    className="btn-secondary shrink-0"
                  >
                    Add team
                  </button>
                </div>
              </div>
            ) : null}

            {sortedTeams.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-body font-semibold text-muted">
                    Seeds ({sortedTeams.length})
                  </p>
                  {sortedTeams.length >= 2 && typeof api.shuffleTournamentSeeds === 'function' ? (
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      onClick={() =>
                        void runAdminAction(
                          'shuffle-seeds',
                          () => api.shuffleTournamentSeeds(tournament.id, clubSlug),
                          'Seeds shuffled.',
                        )
                      }
                      className="btn-compact"
                    >
                      <Shuffle size={14} aria-hidden />
                      Shuffle seeds
                    </button>
                  ) : null}
                </div>
                <ol className="divide-y divide-line rounded-xl border border-line">
                  {sortedTeams.map((team, idx) => (
                    <li key={team.id} className="flex flex-wrap items-center gap-2 px-3 py-2 min-h-12">
                      <span className="text-body font-bold tabular-nums text-muted min-w-14">
                        Seed #{team.seed}
                      </span>
                      <span className="min-w-0 flex-1 text-body font-medium text-ink truncate">
                        {team.name}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {typeof api.reorderTournamentSeeds === 'function' ? (
                          <>
                            <button
                              type="button"
                              disabled={idx === 0 || Boolean(actionBusy)}
                              onClick={() => void moveSeed(idx, -1)}
                              aria-label={`Move ${team.name} up`}
                              className="btn-compact"
                            >
                              <ArrowUp size={14} aria-hidden />
                            </button>
                            <button
                              type="button"
                              disabled={idx === sortedTeams.length - 1 || Boolean(actionBusy)}
                              onClick={() => void moveSeed(idx, 1)}
                              aria-label={`Move ${team.name} down`}
                              className="btn-compact"
                            >
                              <ArrowDown size={14} aria-hidden />
                            </button>
                          </>
                        ) : null}
                        {typeof api.removeTournamentTeam === 'function' ? (
                          <button
                            type="button"
                            disabled={Boolean(actionBusy)}
                            onClick={() =>
                              void runAdminAction(
                                `remove-team-${team.id}`,
                                () => api.removeTournamentTeam(tournament.id, team.id, clubSlug),
                                'Team removed.',
                              )
                            }
                            aria-label={`Remove team ${team.name}`}
                            className="btn-compact btn-compact-danger"
                          >
                            <Trash2 size={14} aria-hidden />
                          </button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
          </div>
        ) : null}

        <button
          type="button"
          disabled={Boolean(actionBusy)}
          aria-busy={actionBusy === 'start'}
          onClick={() =>
            void runAdminAction(
              'start',
              () => api.startTournament(tournament.id, clubSlug),
              'Tournament is live!',
            )
          }
          className="btn-primary"
        >
          <Play size={18} aria-hidden />
          Start tournament
        </button>

        <div className="pt-1 flex justify-end">
          {confirmCancel ? (
            <div className="action-row">
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={() =>
                  void runAdminAction(
                    'cancel',
                    () => api.cancelTournament(tournament.id, clubSlug),
                    'Tournament cancelled.',
                  )
                }
                className="btn-primary btn-primary-danger"
              >
                Confirm cancel
              </button>
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={() => setConfirmCancel(false)}
                className="btn-secondary"
              >
                Keep
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              onClick={() => setConfirmCancel(true)}
              className="btn-compact btn-compact-danger"
            >
              Cancel tournament
            </button>
          )}
        </div>
      </section>
    )
  }

  if (tournament.status === 'live') {
    const queueLike = isQueueLikeFormat(tournament.format)
    const structured = isStructuredTeamFormat(tournament.format)
    const activeTeams = detail.teams.filter((t) => !t.is_withdrawn)

    return (
      <section className="card p-4 space-y-3" aria-label="Live tournament admin controls">
        {actionError ? (
          <p role="alert" className="text-body font-semibold text-red-700">{actionError}</p>
        ) : null}

        <div className="action-row">
          <Link
            to={`/board/tv/${clubSlug}?view=tournament&tournament=${tournament.id}`}
            target="_blank"
            className="btn-secondary"
          >
            <Maximize2 size={16} aria-hidden />
            TV view
          </Link>
          <Link
            to={`/board/tv/${clubSlug}?view=live`}
            target="_blank"
            className="btn-secondary"
          >
            <Maximize2 size={16} aria-hidden />
            Live scores TV
          </Link>

          {canAdvancePools && (typeof api.advanceTournamentStage === 'function' || typeof api.advancePoolsToKnockout === 'function') ? (
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              aria-busy={actionBusy === 'advance-pools'}
              onClick={() =>
                void runAdminAction(
                  'advance-pools',
                  () =>
                    typeof api.advanceTournamentStage === 'function'
                      ? api.advanceTournamentStage(tournament.id, clubSlug)
                      : api.advancePoolsToKnockout(tournament.id, clubSlug),
                  'Knockout bracket generated!',
                )
              }
              className="btn-primary"
            >
              <Play size={16} aria-hidden />
              Advance to knockout
            </button>
          ) : null}

          {swissProgress.canDrawNext && (typeof api.advanceTournamentStage === 'function' || typeof api.generateNextSwissRound === 'function') ? (
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              aria-busy={actionBusy === 'swiss-next'}
              onClick={() =>
                void runAdminAction(
                  'swiss-next',
                  () =>
                    typeof api.advanceTournamentStage === 'function'
                      ? api.advanceTournamentStage(tournament.id, clubSlug)
                      : api.generateNextSwissRound(tournament.id, clubSlug),
                  'Next Swiss round ready.',
                )
              }
              className="btn-primary"
            >
              <Shuffle size={16} aria-hidden />
              Draw next Swiss round
            </button>
          ) : null}

          {(queueLike || swissProgress.canFinish) ? (
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              aria-busy={actionBusy === 'complete'}
              onClick={() =>
                void runAdminAction(
                  'complete',
                  () => api.completeTournament(tournament.id, clubSlug),
                  'Tournament finished!',
                )
              }
              className="btn-secondary"
            >
              <Check size={16} aria-hidden />
              Finish tournament
            </button>
          ) : null}
        </div>


        {(tournament.status === 'live' || tournament.status === 'completed') && typeof api.resetTournamentBracket === 'function' ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-body font-semibold text-amber-950">
                <Lock size={15} aria-hidden />
                <span>Bracket structure is locked while matches are active or scored</span>
              </div>
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={() => {
                  setResetOpen((prev) => !prev)
                  setResetReason('')
                  setActionError(null)
                }}
                className="btn-secondary min-h-10 px-3 py-1.5 text-caption"
              >
                <RefreshCw size={14} aria-hidden />
                {resetOpen ? 'Close reset' : 'Reset bracket (audited)'}
              </button>
            </div>
            {resetOpen ? (
              <div className="space-y-2 pt-1">
                <p className="text-caption text-amber-900">
                  Resetting clears all matches and returns this division to Setup so you can adjust the format or pools.
                  All players, teams, seeds, and registrations are preserved. An audit entry is recorded with your reason.
                </p>
                <div>
                  <label className="label" htmlFor="bracket-reset-reason">Reset reason (required for audit log)</label>
                  <input
                    id="bracket-reset-reason"
                    type="text"
                    className="input"
                    maxLength={300}
                    placeholder="e.g. Wrong pool count selected before play began"
                    value={resetReason}
                    onChange={(e) => setResetReason(e.target.value)}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={Boolean(actionBusy) || resetReason.trim().length < 3}
                    aria-busy={actionBusy === 'reset-bracket'}
                    onClick={() => {
                      const cleanReason = resetReason.trim()
                      if (cleanReason.length < 3) {
                        setActionError('Enter a reset reason (at least 3 characters).')
                        return
                      }
                      void runAdminAction(
                        'reset-bracket',
                        async () => {
                          const updated = await api.resetTournamentBracket(
                            { tournament_id: tournament.id, reason: cleanReason },
                            clubSlug,
                          )
                          setResetOpen(false)
                          setResetReason('')
                          return updated
                        },
                        'Bracket reset to setup (audited). Players and teams were preserved.',
                      )
                    }}
                    className="btn-primary"
                  >
                    Confirm audited bracket reset
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(actionBusy)}
                    onClick={() => {
                      setResetOpen(false)
                      setResetReason('')
                    }}
                    className="btn-secondary"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {queueLike && availableLatePlayers.length > 0 ? (
          <div className="flex gap-2 items-center pt-1">
            <label className="sr-only" htmlFor="add-late-player">Add player to queue</label>
            <select
              id="add-late-player"
              className="input min-w-0 flex-1 sm:max-w-[320px]"
              value={latePlayerId}
              onChange={(e) => setLatePlayerId(e.target.value)}
            >
              <option value="">Add late player…</option>
              {availableLatePlayers.map((m) => (
                <option key={m.id} value={m.id}>{m.full_name}</option>
              ))}
            </select>
            <button
              type="button"
              disabled={!latePlayerId || Boolean(actionBusy)}
              onClick={() => void addLatePlayer()}
              className="btn-secondary shrink-0"
            >
              <UserPlus size={16} aria-hidden />
              Add
            </button>
          </div>
        ) : null}

        {queueLike && typeof api.addTournamentGuest === 'function' ? (
          <div className="flex gap-2 items-center">
            <input
              type="text"
              aria-label="Walk-in guest name"
              placeholder="Add walk-in guest to queue"
              maxLength={80}
              className="input min-w-0 flex-1 sm:max-w-[320px]"
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
            />
            <button
              type="button"
              disabled={!guestName.trim() || Boolean(actionBusy)}
              onClick={() => void addGuest()}
              className="btn-secondary shrink-0"
            >
              <UserPlus size={16} aria-hidden />
              Add guest
            </button>
          </div>
        ) : null}

        {queueLike && entriesList.length > 0 && typeof api.toggleQueuePlayerActive === 'function' ? (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setPauseListOpen((v) => !v)}
              className="btn-compact"
            >
              <Pause size={14} aria-hidden />
              {pauseListOpen ? 'Hide player status' : 'Pause or resume players'}
            </button>
            {pauseListOpen ? (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {entriesList.map((entry) => {
                  const active = entry.is_active !== false
                  return (
                    <li key={entry.entry_id} className="flex items-center justify-between gap-2 px-3 py-2 min-h-12">
                      <span className="min-w-0 flex-1 text-body font-medium text-ink truncate">
                        {entry.full_name}
                        {!active ? <span className="ml-2 pill pill-warn">Paused</span> : null}
                      </span>
                      <button
                        type="button"
                        disabled={Boolean(actionBusy)}
                        onClick={() =>
                          void runAdminAction(
                            `toggle-active-${entry.entry_id}`,
                            () => api.toggleQueuePlayerActive(tournament.id, entry.entry_id, !active, clubSlug),
                            active ? `${entry.full_name} paused.` : `${entry.full_name} resumed.`,
                          )
                        }
                        className="btn-compact shrink-0"
                      >
                        {active ? 'Pause' : 'Resume'}
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : null}
          </div>
        ) : null}

        {structured && detail.teams.length > 0 ? (
          <div className="space-y-3 border-t border-line pt-3">
            <button
              type="button"
              onClick={() => setLiveAdjOpen((v) => !v)}
              className="btn-compact"
            >
              <SlidersHorizontal size={16} aria-hidden />
              {liveAdjOpen ? 'Hide live adjustments' : 'Live adjustments'}
            </button>

            {liveAdjOpen ? (
              <div className="space-y-4 rounded-xl border border-line p-3 bg-slate-50/60">
                {typeof api.substituteTournamentPlayer === 'function' ? (
                  <div className="space-y-2">
                    <p className="text-body font-bold text-ink">Substitute player</p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="label" htmlFor={`sub-team-${tournament.id}`}>Team</label>
                        <select
                          id={`sub-team-${tournament.id}`}
                          aria-label="Team to edit"
                          className="input"
                          value={selectedSubTeam?.id ?? ''}
                          onChange={(e) => {
                            setSubTeamId(e.target.value)
                            setSubOldEntryId('')
                          }}
                        >
                          {detail.teams.map((t) => (
                            <option key={t.id} value={t.id}>{t.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="label" htmlFor={`sub-old-${tournament.id}`}>Player to replace</label>
                        <select
                          id={`sub-old-${tournament.id}`}
                          aria-label="Player to replace"
                          className="input"
                          value={subOldEntryId || selectedSubTeamEntries[0]?.entryId || ''}
                          onChange={(e) => setSubOldEntryId(e.target.value)}
                        >
                          {selectedSubTeamEntries.map((item) => (
                            <option key={item.entryId} value={item.entryId}>{item.label}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="segmented" role="group" aria-label="Replacement type">
                      <button
                        type="button"
                        aria-pressed={subType === 'member'}
                        onClick={() => setSubType('member')}
                      >
                        Club member
                      </button>
                      <button
                        type="button"
                        aria-pressed={subType === 'guest'}
                        onClick={() => setSubType('guest')}
                      >
                        Walk-in guest
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-2 items-center">
                      {subType === 'member' ? (
                        <select
                          aria-label="Replacement club member"
                          className="input min-w-0 flex-1"
                          value={subNewMemberId}
                          onChange={(e) => setSubNewMemberId(e.target.value)}
                        >
                          <option value="">Select replacement member…</option>
                          {roster.map((m) => (
                            <option key={m.id} value={m.id}>{m.full_name}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          aria-label="Replacement guest name"
                          placeholder="Replacement guest name"
                          maxLength={80}
                          className="input min-w-0 flex-1"
                          value={subNewGuestName}
                          onChange={(e) => setSubNewGuestName(e.target.value)}
                        />
                      )}
                      <button
                        type="button"
                        disabled={Boolean(actionBusy)}
                        aria-busy={actionBusy === 'substitute'}
                        onClick={() => void handleSubstitute()}
                        className="btn-secondary shrink-0"
                      >
                        Substitute player
                      </button>
                    </div>
                  </div>
                ) : null}

                {detail.teams.length >= 2 && typeof api.swapUnplayedMatchTeams === 'function' ? (
                  <div className="space-y-2 border-t border-line pt-3">
                    <p className="text-body font-bold text-ink">Swap unplayed teams</p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <select
                        aria-label="First team to swap"
                        className="input"
                        value={swapTeam1Id}
                        onChange={(e) => setSwapTeam1Id(e.target.value)}
                      >
                        <option value="">Select team 1…</option>
                        {detail.teams.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}</option>
                        ))}
                      </select>
                      <select
                        aria-label="Second team to swap"
                        className="input"
                        value={swapTeam2Id}
                        onChange={(e) => setSwapTeam2Id(e.target.value)}
                      >
                        <option value="">Select team 2…</option>
                        {detail.teams
                          .filter((t) => t.id !== swapTeam1Id)
                          .map((t) => (
                            <option key={t.id} value={t.id}>{t.name}</option>
                          ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      aria-busy={actionBusy === 'swap'}
                      onClick={() => void handleSwapTeams()}
                      className="btn-secondary"
                    >
                      <RefreshCw size={16} aria-hidden />
                      Swap teams
                    </button>
                  </div>
                ) : null}

                {activeTeams.length > 0 && typeof api.setTeamWalkover === 'function' ? (
                  <div className="space-y-2 border-t border-line pt-3">
                    <p className="text-body font-bold text-ink">Withdraw team (walkover)</p>
                    <div className="flex flex-wrap gap-2 items-center">
                      <select
                        aria-label="Team to withdraw"
                        className="input min-w-0 flex-1"
                        value={walkoverTeamId || activeTeams[0]?.id || ''}
                        onChange={(e) => setWalkoverTeamId(e.target.value)}
                      >
                        {activeTeams.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={Boolean(actionBusy)}
                        aria-busy={actionBusy === 'walkover'}
                        onClick={() => void handleWalkover()}
                        className="btn-compact btn-compact-danger shrink-0"
                      >
                        Withdraw team (walkover)
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    )
  }

  return null
}
