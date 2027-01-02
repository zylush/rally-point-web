import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useParams } from 'react-router-dom'
import { QRCodeSVG } from 'qrcode.react'
import { ArrowLeftRight, Check, Copy, Download, Pencil, Play, QrCode, Radio, RefreshCw, Shuffle, StopCircle, Trash2, UserMinus, UserPlus, X } from 'lucide-react'
import { BackButton } from '../components/BackButton'
import { CourtSelectionControl } from '../components/CourtSelectionControl'
import { RallyLiveScorekeeperModal } from '../components/RallyLiveScorekeeperModal'
import { AppHeader, AppShell, LoadingBlock } from '../components/Shell'
import { StandingsTable } from '../components/StandingsTable'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { downloadCsv, slugPart, toCsv } from '../lib/csv'
import { generateNextRallyMatches } from '../lib/rallyMatchmaker'
import {
  buildRallyCourtList,
  evaluateRallyScore,
  formatRallyRuleSummary,
  resolveMatchRules,
} from '../lib/rallyRules'
import { useModalDialog } from '../lib/useModalDialog'
import type { DoorPaymentMethod, LiveScoringMode, Member, RallyAttendanceStatus, RallyAuditEntry, RallyMatch, RallyMode, RallyPlayer, RallySnapshot } from '../types'
import {
  RALLY_MAX_COURT_COUNT,
  RALLY_MAX_TARGET_POINTS,
  RALLY_MIN_TARGET_POINTS,
  RALLY_PRESET_TARGETS,
  formatPointRatio,
} from '../types'

type TargetChoice = '11' | '15' | '21' | 'other'

function toTargetChoice(value: number): TargetChoice {
  return (RALLY_PRESET_TARGETS as readonly number[]).includes(value) ? String(value) as TargetChoice : 'other'
}

function teamLabel(ids: string[], map: Map<string, RallyPlayer>): string {
  return ids.map((id) => map.get(id)?.display_name ?? 'Player').join(' / ')
}

function playerAttendanceStatus(p: RallyPlayer): RallyAttendanceStatus {
  return p.attendance_status ?? (p.is_active ? 'checked_in' : 'offline')
}

function formatAuditEntry(entry: RallyAuditEntry): string {
  const d = entry.details ?? {}
  const name = typeof d.display_name === 'string' ? d.display_name : 'Player'
  switch (entry.action) {
    case 'checked_in':
      return `${name} checked in`
    case 'checked_out':
      return d.in_active_match ? `${name} checked out (current game continues)` : `${name} marked Offline`
    case 'player_added':
      return `${name} added to Rally`
    case 'player_edited':
      return `Renamed ${String(d.old_name ?? 'player')} to ${String(d.new_name ?? name)}`
    case 'player_removed':
      return d.had_paid ? `${name} removed (paid — handle refund manually)` : `${name} removed`
    case 'player_swapped':
      return `Swapped ${String(d.out_player_name ?? 'player')} → ${String(d.in_player_name ?? 'player')} on ${String(d.court_name ?? 'court')}`
    default:
      return entry.action
  }
}

export function RallyRunnerPage() {
  const { openPlayId = '' } = useParams()
  const { user } = useAuth()
  const [snap, setSnap] = useState<RallySnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Setup config
  const [mode, setMode] = useState<RallyMode>('fair_rotation')
  const [teamSize, setTeamSize] = useState<1 | 2>(2)
  const [scoringMode, setScoringMode] = useState<LiveScoringMode>('side_out')
  const [targetChoice, setTargetChoice] = useState<TargetChoice>('11')
  const [customTarget, setCustomTarget] = useState('11')
  const [winByTwo, setWinByTwo] = useState(true)
  const [kotcCap, setKotcCap] = useState(3)
  const [skillBalanced, setSkillBalanced] = useState(false)
  const [countsForRating, setCountsForRating] = useState(true)
  const [courtCount, setCourtCount] = useState(1)
  const [selectedCourtIds, setSelectedCourtIds] = useState<string[]>([])
  const [targetError, setTargetError] = useState<string | null>(null)

  // Score inputs per match
  const [scores, setScores] = useState<Record<string, { a: string; b: string }>>({})
  const [earlyConfirm, setEarlyConfirm] = useState<{ matchId: string; scoreA: number; scoreB: number; message: string } | null>(null)
  const [liveMatchId, setLiveMatchId] = useState<string | null>(null)
  const [qrOpen, setQrOpen] = useState(false)

  // Mid-session player management & swap state
  const [addOpen, setAddOpen] = useState(false)
  const [addMode, setAddMode] = useState<'guest' | 'member'>('guest')
  const [addGuestName, setAddGuestName] = useState('')
  const [addMemberId, setAddMemberId] = useState('')
  const [addPaymentMethod, setAddPaymentMethod] = useState<DoorPaymentMethod>('comped')
  const [addAmount, setAddAmount] = useState('')
  const [addCheckedIn, setAddCheckedIn] = useState(true)
  const [addOverCap, setAddOverCap] = useState(false)
  const [clubMembers, setClubMembers] = useState<Member[]>([])
  const [editingPlayerId, setEditingPlayerId] = useState<string | null>(null)
  const [editNameDraft, setEditNameDraft] = useState('')
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const [swapMatchId, setSwapMatchId] = useState<string | null>(null)
  const [swapOutId, setSwapOutId] = useState('')
  const [swapInId, setSwapInId] = useState('')
  const [swapMarkOffline, setSwapMarkOffline] = useState(false)
  const [copied, setCopied] = useState(false)
  const qrDialogRef = useRef<HTMLDivElement>(null)
  const qrCloseRef = useRef<HTMLButtonElement>(null)

  useModalDialog(qrOpen, {
    dialogRef: qrDialogRef,
    initialFocusRef: qrCloseRef,
    onEscape: () => setQrOpen(false),
    lockScroll: true,
  })

  const applySnap = useCallback((next: RallySnapshot) => {
    setSnap(next)
    if (next.session) {
      const nextTarget = next.session.scoring_target
      const choice = toTargetChoice(nextTarget)
      setMode(next.session.mode)
      setTeamSize(next.session.team_size)
      setScoringMode(next.session.scoring_mode ?? 'side_out')
      setTargetChoice(choice)
      setCustomTarget(String(nextTarget))
      setWinByTwo(next.session.win_by_two ?? true)
      setKotcCap(next.session.kotc_streak_cap)
      setSkillBalanced(next.session.skill_balanced)
      setCountsForRating(next.session.counts_for_rating)
      setSelectedCourtIds(next.session.court_ids)
      const fallbackCount = next.session.court_ids.length > 0 ? next.session.court_ids.length : 1
      setCourtCount(Math.max(1, Math.min(next.session.court_count ?? fallbackCount, RALLY_MAX_COURT_COUNT)))
    } else if (next.available_courts.length > 0) {
      const availableSet = new Set(next.available_courts.map((c) => c.id))
      const reserved = (next.open_play_court_ids ?? []).filter((id) => availableSet.has(id))
      if (reserved.length > 0) {
        setSelectedCourtIds((curr) => (curr.length > 0 ? curr : reserved))
        setCourtCount((curr) => (curr > 1 ? curr : reserved.length))
      } else {
        setSelectedCourtIds([])
        setCourtCount((curr) => Math.max(1, curr))
      }
    } else {
      setSelectedCourtIds([])
      setCourtCount((curr) => Math.max(1, curr))
    }
  }, [])

  const load = useCallback(async () => {
    if (!openPlayId) return
    setLoading(true)
    setError(null)
    try {
      const next = await api.getRallyState(openPlayId)
      applySnap(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load Rally runner.')
    } finally {
      setLoading(false)
    }
  }, [openPlayId, applySnap])

  useEffect(() => {
    void load()
  }, [load])

  const playerMap = useMemo(() => new Map((snap?.players ?? []).map((p) => [p.id, p])), [snap?.players])
  const playingMatches = useMemo(() => (snap?.matches ?? []).filter((m) => m.status === 'playing'), [snap?.matches])
  const activeLiveMatch: RallyMatch | null = useMemo(
    () => (liveMatchId ? playingMatches.find((m) => m.id === liveMatchId) ?? null : null),
    [liveMatchId, playingMatches],
  )
  const completedMatches = useMemo(() => (snap?.matches ?? []).filter((m) => m.status === 'completed'), [snap?.matches])
  const busyPlayerIds = useMemo(() => {
    const ids = new Set<string>()
    for (const m of playingMatches) {
      for (const pid of m.team_a_player_ids) ids.add(pid)
      for (const pid of m.team_b_player_ids) ids.add(pid)
    }
    return ids
  }, [playingMatches])
  const rosterPlayers = useMemo(
    () => (snap?.players ?? []).filter((p) => playerAttendanceStatus(p) !== 'removed'),
    [snap?.players],
  )
  const standingsPlayers = useMemo(
    () => (snap?.players ?? []).filter((p) => playerAttendanceStatus(p) !== 'removed' || p.games_played > 0),
    [snap?.players],
  )
  const checkedInPlayers = useMemo(
    () => rosterPlayers.filter((p) => playerAttendanceStatus(p) === 'checked_in'),
    [rosterPlayers],
  )
  const offlinePlayers = useMemo(
    () => rosterPlayers.filter((p) => playerAttendanceStatus(p) === 'offline'),
    [rosterPlayers],
  )
  const removedPlayers = useMemo(
    () => (snap?.players ?? []).filter((p) => playerAttendanceStatus(p) === 'removed'),
    [snap?.players],
  )
  const swapBenchPlayers = useMemo(
    () => checkedInPlayers.filter((p) => !busyPlayerIds.has(p.id)),
    [checkedInPlayers, busyPlayerIds],
  )
  const reservedCourtNames = useMemo(() => {
    if (!snap || !snap.open_play_court_ids || snap.open_play_court_ids.length === 0) return []
    const byId = new Map(snap.available_courts.map((c) => [c.id, c.name]))
    return snap.open_play_court_ids.map((id) => byId.get(id)).filter((name): name is string => Boolean(name))
  }, [snap])

  const watchUrl = useMemo(() => {
    if (!snap) return ''
    const base = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : ''
    return `${base}#/clubs/${snap.club.slug}/open-play/${snap.open_play_id}/watch`
  }, [snap])

  function resolveTargetInput(): number | null {
    if (targetChoice !== 'other') {
      const preset = Number(targetChoice)
      return Number.isInteger(preset) ? preset : 11
    }
    const raw = customTarget.trim()
    const parsed = Number(raw)
    if (
      raw === ''
      || !Number.isInteger(parsed)
      || parsed < RALLY_MIN_TARGET_POINTS
      || parsed > RALLY_MAX_TARGET_POINTS
    ) {
      return null
    }
    return parsed
  }

  async function saveConfig() {
    if (!openPlayId || busy) return
    const resolvedTarget = resolveTargetInput()
    if (resolvedTarget === null) {
      setTargetError(`Enter a whole number from ${RALLY_MIN_TARGET_POINTS} to ${RALLY_MAX_TARGET_POINTS}.`)
      return
    }
    const maxRallyCourts = snap && snap.available_courts.length > 0 ? snap.available_courts.length : RALLY_MAX_COURT_COUNT
    const resolvedCourtCount = selectedCourtIds.length > 0
      ? selectedCourtIds.length
      : Math.max(1, Math.min(courtCount, maxRallyCourts))
    setTargetError(null)
    setBusy(true)
    setError(null)
    try {
      const next = await api.startOrUpdateRally(openPlayId, {
        mode,
        team_size: teamSize,
        scoring_mode: scoringMode,
        scoring_target: resolvedTarget,
        win_by_two: winByTwo,
        kotc_streak_cap: kotcCap,
        skill_balanced: skillBalanced,
        counts_for_rating: countsForRating,
        court_count: resolvedCourtCount,
        court_ids: selectedCourtIds,
      })
      applySnap(next)
      setNotice(snap?.session ? 'Rally settings updated. Running games keep their starting rules.' : 'Rally started and roster loaded!')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start Rally.')
    } finally {
      setBusy(false)
    }
  }

  async function syncRoster() {
    if (!openPlayId || busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await api.syncRallyRoster(openPlayId)
      applySnap(next)
      setNotice('Roster synced with confirmed players & walk-ins.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sync roster.')
    } finally {
      setBusy(false)
    }
  }

  async function setPlayerAttendance(player: RallyPlayer, nextStatus: 'checked_in' | 'offline') {
    if (busy) return
    setBusy(true)
    setError(null)
    const onCourtNow = busyPlayerIds.has(player.id)
    try {
      const next = await api.setRallyPlayerAttendance(player.id, nextStatus)
      applySnap(next)
      if (nextStatus === 'offline' && onCourtNow) {
        setNotice(`${player.display_name} marked Offline — their current game continues, and they are left out of the next draw.`)
      } else if (nextStatus === 'offline') {
        setNotice(`${player.display_name} marked Offline.`)
      } else {
        setNotice(`${player.display_name} checked in for the next draw.`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update player status.')
    } finally {
      setBusy(false)
    }
  }

  async function openAddPlayer() {
    setAddOpen((v) => !v)
    setError(null)
    if (clubMembers.length === 0) {
      try {
        const list = await api.listMembers()
        setClubMembers(list.filter((m) => m.status === 'active'))
      } catch {
        // Non-blocking: guest mode still works even if member list cannot load
      }
    }
  }

  async function submitAddPlayer() {
    if (!openPlayId || busy) return
    if (addMode === 'guest' && !addGuestName.trim()) {
      setError('Enter a guest name.')
      return
    }
    if (addMode === 'member' && !addMemberId) {
      setError('Choose a club member.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const parsedAmount = addPaymentMethod === 'comped' || !addAmount.trim() ? undefined : Number(addAmount)
      const next = await api.addRallyPlayer(openPlayId, {
        member_id: addMode === 'member' ? addMemberId : null,
        guest_name: addMode === 'guest' ? addGuestName.trim() : null,
        payment_method: addPaymentMethod,
        amount: Number.isFinite(parsedAmount) ? parsedAmount : undefined,
        allow_over_capacity: addOverCap,
        checked_in: addCheckedIn,
      })
      applySnap(next)
      setAddGuestName('')
      setAddMemberId('')
      setAddAmount('')
      setAddOpen(false)
      setNotice(addCheckedIn ? 'Player added and checked in.' : 'Player added as Offline.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add player.')
    } finally {
      setBusy(false)
    }
  }

  async function saveEditPlayer(playerId: string) {
    if (busy) return
    const clean = editNameDraft.trim()
    if (!clean) {
      setError('Player name cannot be blank.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const next = await api.editRallyPlayer(playerId, clean)
      applySnap(next)
      setEditingPlayerId(null)
      setEditNameDraft('')
      setNotice('Player name updated.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update player name.')
    } finally {
      setBusy(false)
    }
  }

  async function confirmRemovePlayer(player: RallyPlayer) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await api.removeRallyPlayer(player.id)
      applySnap(next)
      setConfirmRemoveId(null)
      setNotice(
        player.has_paid
          ? `${player.display_name} removed. No automatic refund was issued — handle any refund manually at the desk.`
          : `${player.display_name} removed from future draws.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove player.')
    } finally {
      setBusy(false)
    }
  }

  function openSwapPanel(m: RallyMatch) {
    const matchPlayers = [...m.team_a_player_ids, ...m.team_b_player_ids]
    setSwapMatchId(m.id)
    setSwapOutId(matchPlayers[0] ?? '')
    setSwapInId(swapBenchPlayers[0]?.id ?? '')
    setSwapMarkOffline(false)
    setError(null)
  }

  async function submitSwapPlayer(matchId: string) {
    if (busy || !swapOutId || !swapInId) return
    setBusy(true)
    setError(null)
    try {
      const next = await api.swapRallyMatchPlayer(matchId, swapOutId, swapInId, swapMarkOffline)
      applySnap(next)
      setSwapMatchId(null)
      setSwapOutId('')
      setSwapInId('')
      setSwapMarkOffline(false)
      setNotice('Player swapped in the active game.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not swap player.')
    } finally {
      setBusy(false)
    }
  }

  async function autoMakeGames() {
    if (!snap?.session || busy) return
    setError(null)
    const courtPool = buildRallyCourtList(
      snap.available_courts,
      snap.session.court_ids,
      snap.session.court_count ?? Math.max(1, snap.session.court_ids.length || 1),
    )
    const drafts = generateNextRallyMatches({
      mode: snap.session.mode,
      teamSize: snap.session.team_size,
      courts: courtPool,
      players: snap.players,
      matches: snap.matches,
      skillBalanced: snap.session.skill_balanced,
      kotcStreakCap: snap.session.kotc_streak_cap,
    }).map((d) => ({ ...d, court_id: d.court_id || null }))
    if (drafts.length === 0) {
      setNotice('Need more checked-in waiting players or an open court to generate games.')
      return
    }
    setBusy(true)
    try {
      const next = await api.createRallyMatches(openPlayId, drafts)
      applySnap(next)
      setNotice(`Created ${drafts.length} ${drafts.length === 1 ? 'game' : 'games'}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create games.')
    } finally {
      setBusy(false)
    }
  }

  async function recordScore(matchId: string, forceEndedEarly = false) {
    if (busy) return
    const match = snap?.matches.find((m) => m.id === matchId)
    const entry = scores[matchId]
    const rawA = entry?.a.trim() ?? ''
    const rawB = entry?.b.trim() ?? ''
    const sa = Number(rawA)
    const sb = Number(rawB)
    if (
      rawA === ''
      || rawB === ''
      || !Number.isInteger(sa)
      || !Number.isInteger(sb)
      || sa < 0
      || sb < 0
      || sa > 99
      || sb > 99
      || sa === sb
    ) {
      setEarlyConfirm(null)
      setError('Enter both final scores (0–99, no ties).')
      return
    }
    const rules = match ? resolveMatchRules(match, snap?.session) : resolveMatchRules({}, snap?.session)
    const check = evaluateRallyScore(sa, sb, rules.targetPoints, rules.winByTwo)
    if (check.status === 'invalid' || check.status === 'tie') {
      setEarlyConfirm(null)
      setError(check.message ?? 'Enter valid final scores.')
      return
    }
    if ((check.status === 'below_target' || check.status === 'needs_margin') && !forceEndedEarly) {
      setError(null)
      setEarlyConfirm({
        matchId,
        scoreA: sa,
        scoreB: sb,
        message: check.message ?? 'This game has not reached its winning score yet. Save as Ended early?',
      })
      return
    }
    const isEndedEarly = check.status === 'below_target' || check.status === 'needs_margin'
    setBusy(true)
    setError(null)
    setEarlyConfirm(null)
    try {
      const next = await api.recordRallyScore(matchId, sa, sb, isEndedEarly)
      applySnap(next)
      setNotice(isEndedEarly ? 'Saved as Ended early and standings updated.' : 'Score recorded and standings updated.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record score.')
    } finally {
      setBusy(false)
    }
  }

  async function voidMatch(matchId: string) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await api.voidRallyMatch(matchId)
      applySnap(next)
      setNotice('Match voided and standings recalculated.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not void match.')
    } finally {
      setBusy(false)
    }
  }

  async function endSession() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await api.endRallySession(openPlayId)
      applySnap(next)
      setNotice('Rally night ended.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not end session.')
    } finally {
      setBusy(false)
    }
  }

  function exportCsv() {
    if (!snap) return
    const rows = [
      ['Rank', 'Player', 'Wins', 'Losses', 'Points Scored', 'Points Allowed', 'Points Diff', 'Points Ratio', 'Games', 'Win Streak'],
      ...snap.players.map((p, idx) => [
        idx + 1,
        p.display_name,
        p.wins,
        p.losses,
        p.points_for,
        p.points_against,
        p.score_diff,
        formatPointRatio(p.points_for, p.points_against, p.point_ratio),
        p.games_played,
        p.win_streak,
      ]),
    ]
    downloadCsv(`brinely-${slugPart(snap.club.slug || snap.club.name || 'club')}-rally-${slugPart(snap.open_play_title || 'session')}.csv`, toCsv(rows))
    setNotice('Standings CSV downloaded.')
  }

  async function copyWatchLink() {
    try {
      await navigator.clipboard.writeText(watchUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      setCopied(false)
    }
  }

  const shellRole = user?.role ?? 'member'

  return (
    <AppShell role={shellRole}>
      <AppHeader
        title="Rally runner"
        subtitle={snap?.open_play_title ?? 'Courtside game rotation'}
        left={<BackButton />}
        right={snap?.session ? (
          <button type="button" className="btn-secondary min-h-12 gap-1.5" onClick={() => setQrOpen(true)}>
            <QrCode size={18} aria-hidden /> Watch QR
          </button>
        ) : undefined}
      />
      <main className="safe-bottom px-4 pt-4 space-y-4">
        {loading ? (
          <LoadingBlock label="Loading Rally runner…" />
        ) : error && !snap ? (
          <section role="alert" className="notice notice-error space-y-2">
            <p className="text-body font-semibold">{error}</p>
            <button type="button" className="btn-secondary min-h-12" onClick={() => void load()}>Try again</button>
          </section>
        ) : snap ? (
          <>
            {notice ? <p role="status" className="notice notice-ok text-body font-semibold">{notice}</p> : null}
            {error ? <p role="alert" className="notice notice-error text-body font-semibold">{error}</p> : null}

            {/* Setup / Config card */}
            <section className="card p-4 space-y-3" aria-labelledby="rally-config-heading">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="rally-config-heading" className="text-subtitle font-bold text-ink">
                  {snap.session ? 'Session setup' : 'Start Rally for this night'}
                </h2>
                {snap.session ? (
                  <span className={`pill ${snap.session.status === 'live' ? 'pill-ok' : 'pill-muted'}`}>
                    {snap.session.status === 'live' ? 'Live' : 'Completed'}
                  </span>
                ) : null}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="rally-mode">Format</label>
                  <select id="rally-mode" className="input min-h-12" value={mode} onChange={(e) => setMode(e.target.value as RallyMode)}>
                    <option value="fair_rotation">Random Rotation</option>
                    <option value="king_of_the_court">King of the Court</option>
                  </select>
                </div>
                {mode === 'king_of_the_court' ? (
                  <div>
                    <label className="label" htmlFor="rally-kotc-cap">KOTC streak cap</label>
                    <input
                      id="rally-kotc-cap"
                      type="number"
                      min={1}
                      max={20}
                      className="input min-h-12"
                      value={kotcCap}
                      onChange={(e) => setKotcCap(Number(e.target.value))}
                    />
                  </div>
                ) : null}
              </div>

              <CourtSelectionControl
                mode="rally"
                label="Courts in use"
                countLabel="Number of courts"
                courts={snap.available_courts}
                selectedCourtIds={selectedCourtIds}
                courtCount={courtCount}
                disabled={busy}
                countTestId="rally-court-count-value"
                handoffNote={
                  !snap.session && reservedCourtNames.length > 0
                    ? `Pre-filled from Open Play: ${reservedCourtNames.join(', ')}.`
                    : null
                }
                onChange={({ selectedCourtIds: nextIds, courtCount: nextCount }) => {
                  setSelectedCourtIds(nextIds)
                  setCourtCount(nextCount)
                }}
              />

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="label" htmlFor="rally-team-size">Play type</label>
                  <select id="rally-team-size" className="input min-h-12" value={teamSize} onChange={(e) => setTeamSize(Number(e.target.value) as 1 | 2)}>
                    <option value={2}>Doubles</option>
                    <option value={1}>Singles</option>
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="rally-scoring-mode">Scoring type</label>
                  <select
                    id="rally-scoring-mode"
                    className="input min-h-12"
                    value={scoringMode}
                    onChange={(e) => setScoringMode(e.target.value as LiveScoringMode)}
                  >
                    <option value="side_out">Side-out</option>
                    <option value="rally">Rally</option>
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="rally-target">Points to win</label>
                  <select
                    id="rally-target"
                    className="input min-h-12"
                    value={targetChoice}
                    onChange={(e) => {
                      const next = e.target.value as TargetChoice
                      setTargetChoice(next)
                      setTargetError(null)
                      if (next !== 'other') setCustomTarget(next)
                    }}
                  >
                    <option value="11">11 points</option>
                    <option value="15">15 points</option>
                    <option value="21">21 points</option>
                    <option value="other">Other (custom)</option>
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="rally-win-by">Winning condition</label>
                  <select
                    id="rally-win-by"
                    className="input min-h-12"
                    value={winByTwo ? '2' : '1'}
                    onChange={(e) => setWinByTwo(e.target.value === '2')}
                  >
                    <option value="2">Win by 2</option>
                    <option value="1">Win by 1</option>
                  </select>
                </div>
              </div>

              {targetChoice === 'other' ? (
                <div className="max-w-xs space-y-1">
                  <label className="label" htmlFor="rally-custom-target">
                    Custom points ({RALLY_MIN_TARGET_POINTS}–{RALLY_MAX_TARGET_POINTS})
                  </label>
                  <input
                    id="rally-custom-target"
                    type="number"
                    min={RALLY_MIN_TARGET_POINTS}
                    max={RALLY_MAX_TARGET_POINTS}
                    inputMode="numeric"
                    className="input min-h-12 tabular-nums"
                    value={customTarget}
                    onChange={(e) => {
                      setCustomTarget(e.target.value)
                      setTargetError(null)
                    }}
                  />
                  {targetError ? <p role="alert" className="text-caption font-semibold text-danger">{targetError}</p> : null}
                </div>
              ) : null}

              <div className="flex flex-wrap gap-4">
                <label className="flex min-h-12 cursor-pointer items-center gap-2 text-body font-medium text-ink">
                  <input type="checkbox" checked={skillBalanced} onChange={(e) => setSkillBalanced(e.target.checked)} className="h-5 w-5 accent-brand-700" />
                  Skill-balanced teams
                </label>
                <label className="flex min-h-12 cursor-pointer items-center gap-2 text-body font-medium text-ink">
                  <input type="checkbox" checked={countsForRating} onChange={(e) => setCountsForRating(e.target.checked)} className="h-5 w-5 accent-brand-700" />
                  Count games for season rating
                </label>
              </div>

              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => void saveConfig()} className="btn-primary min-h-12">
                  <Play size={16} aria-hidden /> {snap.session ? 'Update settings' : 'Start Rally'}
                </button>
                {snap.session ? (
                  <>
                    <button type="button" disabled={busy} onClick={() => void syncRoster()} className="btn-secondary min-h-12">
                      <RefreshCw size={16} aria-hidden /> Sync roster
                    </button>
                    <button type="button" disabled={busy || snap.session.status !== 'live'} onClick={() => void autoMakeGames()} className="btn-primary min-h-12">
                      <Shuffle size={16} aria-hidden /> Auto-make next games
                    </button>
                    <button type="button" onClick={exportCsv} className="btn-secondary min-h-12">
                      <Download size={16} aria-hidden /> Export CSV
                    </button>
                    <Link to={`/clubs/${snap.club.slug}/open-play/${snap.open_play_id}/watch`} className="btn-secondary min-h-12">
                      Watch link
                    </Link>
                    {snap.session.status === 'live' ? (
                      <button type="button" disabled={busy} onClick={() => void endSession()} className="btn-compact btn-compact-danger min-h-12">
                        <StopCircle size={16} aria-hidden /> End night
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
            </section>

            {snap.session ? (
              <>
                {/* Active courts */}
                <section className="space-y-2" aria-labelledby="rally-active-heading">
                  <h2 id="rally-active-heading" className="text-subtitle font-bold text-ink px-1">
                    On court now ({playingMatches.length})
                  </h2>
                  {playingMatches.length === 0 ? (
                    <p className="card p-4 text-body text-muted">
                      No games running. Tap &ldquo;Auto-make next games&rdquo; to fill open courts.
                    </p>
                  ) : (
                    <div className="grid gap-3 md:grid-cols-2">
                      {playingMatches.map((m) => {
                        const s = scores[m.id] ?? { a: '', b: '' }
                        const liveActive = Boolean(m.live_started_at)
                        const rules = resolveMatchRules(m, snap.session)
                        const showServerNum = rules.scoringMode === 'side_out' && rules.teamSize === 2
                        const serverNum = m.live_server_number ?? 2
                        const serveSide = m.live_serving_side ?? 'a'
                        const confirmThis = earlyConfirm?.matchId === m.id ? earlyConfirm : null
                        return (
                          <article key={m.id} className="card p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="pill pill-ok">{m.court_name}</span>
                                <span className="pill pill-muted">{formatRallyRuleSummary(rules)}</span>
                                {liveActive ? (
                                  <span className="pill pill-brand inline-flex items-center gap-1">
                                    <Radio size={12} aria-hidden /> Live
                                  </span>
                                ) : null}
                              </div>
                              <span className="text-body text-muted">Round {m.round_number}</span>
                            </div>

                            {liveActive ? (
                              <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-emerald-300 bg-emerald-50/40 p-3 text-center">
                                <div className="space-y-1 min-w-0">
                                  <p className="text-body font-semibold text-ink truncate">{teamLabel(m.team_a_player_ids, playerMap)}</p>
                                  <p className="text-3xl font-black tabular-nums text-ink">{Number(m.live_score_a ?? 0)}</p>
                                  <div className="min-h-7 flex items-center justify-center">
                                    {serveSide === 'a' ? (
                                      <span
                                        className={showServerNum
                                          ? 'inline-flex min-h-7 min-w-7 items-center justify-center rounded-full bg-emerald-600 px-2 text-body font-black tabular-nums text-white'
                                          : 'pill pill-ok text-caption font-bold'}
                                        aria-label={showServerNum ? `Serving · ${serverNum === 2 ? '2nd server' : '1st server'}` : 'Serving'}
                                      >
                                        {showServerNum ? serverNum : 'Serving'}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                                <div className="space-y-1 min-w-0">
                                  <p className="text-body font-semibold text-ink truncate">{teamLabel(m.team_b_player_ids, playerMap)}</p>
                                  <p className="text-3xl font-black tabular-nums text-ink">{Number(m.live_score_b ?? 0)}</p>
                                  <div className="min-h-7 flex items-center justify-center">
                                    {serveSide === 'b' ? (
                                      <span
                                        className={showServerNum
                                          ? 'inline-flex min-h-7 min-w-7 items-center justify-center rounded-full bg-emerald-600 px-2 text-body font-black tabular-nums text-white'
                                          : 'pill pill-ok text-caption font-bold'}
                                        aria-label={showServerNum ? `Serving · ${serverNum === 2 ? '2nd server' : '1st server'}` : 'Serving'}
                                      >
                                        {showServerNum ? serverNum : 'Serving'}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-2">
                                <div className="flex items-center gap-2">
                                  <p className="min-w-0 flex-1 text-subtitle font-semibold text-ink">{teamLabel(m.team_a_player_ids, playerMap)}</p>
                                  <input
                                    aria-label={`${m.court_name} Team A score`}
                                    type="number"
                                    min={0}
                                    max={99}
                                    className="input w-20 text-center font-bold tabular-nums"
                                    value={s.a}
                                    onChange={(e) => {
                                      setScores((curr) => ({ ...curr, [m.id]: { ...s, a: e.target.value } }))
                                      if (confirmThis) setEarlyConfirm(null)
                                    }}
                                  />
                                </div>
                                <div className="flex items-center gap-2">
                                  <p className="min-w-0 flex-1 text-subtitle font-semibold text-ink">{teamLabel(m.team_b_player_ids, playerMap)}</p>
                                  <input
                                    aria-label={`${m.court_name} Team B score`}
                                    type="number"
                                    min={0}
                                    max={99}
                                    className="input w-20 text-center font-bold tabular-nums"
                                    value={s.b}
                                    onChange={(e) => {
                                      setScores((curr) => ({ ...curr, [m.id]: { ...s, b: e.target.value } }))
                                      if (confirmThis) setEarlyConfirm(null)
                                    }}
                                  />
                                </div>
                              </div>
                            )}

                            {confirmThis ? (
                              <div role="alert" className="notice notice-warn space-y-2">
                                <p className="text-body font-semibold text-ink">{confirmThis.message}</p>
                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void recordScore(m.id, true)}
                                    className="btn-primary min-h-12 flex-1"
                                  >
                                    Save as Ended early
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => setEarlyConfirm(null)}
                                    className="btn-secondary min-h-12 flex-1"
                                  >
                                    Keep playing
                                  </button>
                                </div>
                              </div>
                            ) : null}

                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setLiveMatchId(m.id)}
                                className={liveActive ? 'btn-primary flex-1 min-h-12' : 'btn-secondary flex-1 min-h-12'}
                              >
                                {liveActive ? 'Open live scorekeeper' : 'Live score'}
                              </button>
                              {!liveActive ? (
                                <button type="button" disabled={busy} onClick={() => void recordScore(m.id)} className="btn-primary flex-1 min-h-12">
                                  Finish game
                                </button>
                              ) : null}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => (swapMatchId === m.id ? setSwapMatchId(null) : openSwapPanel(m))}
                                className="btn-secondary min-h-12 px-3!"
                              >
                                <ArrowLeftRight size={16} aria-hidden />
                                Swap
                              </button>
                              <button type="button" disabled={busy} aria-label={`Void ${m.court_name} game`} onClick={() => void voidMatch(m.id)} className="btn-secondary min-h-12 min-w-12 px-3!">
                                <Trash2 size={16} aria-hidden />
                              </button>
                            </div>

                            {swapMatchId === m.id ? (
                              <div className="rounded-xl border border-line bg-slate-50 p-3 space-y-3">
                                <p className="text-body font-bold text-ink">Swap a player in {m.court_name}</p>
                                {swapBenchPlayers.length === 0 ? (
                                  <p className="text-caption text-muted">
                                    No checked-in waiting players are available to swap in. Check a player in first.
                                  </p>
                                ) : (
                                  <>
                                    <label className="block space-y-1">
                                      <span className="text-caption font-semibold text-ink">Player going out</span>
                                      <select
                                        aria-label="Player going out"
                                        className="input w-full"
                                        value={swapOutId}
                                        onChange={(e) => setSwapOutId(e.target.value)}
                                      >
                                        {[...m.team_a_player_ids, ...m.team_b_player_ids].map((pid) => (
                                          <option key={pid} value={pid}>
                                            {playerMap.get(pid)?.display_name ?? 'Player'}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                    <label className="block space-y-1">
                                      <span className="text-caption font-semibold text-ink">Replacement (Checked in)</span>
                                      <select
                                        aria-label="Replacement player"
                                        className="input w-full"
                                        value={swapInId}
                                        onChange={(e) => setSwapInId(e.target.value)}
                                      >
                                        {swapBenchPlayers.map((p) => (
                                          <option key={p.id} value={p.id}>
                                            {p.display_name}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                    <label className="flex items-center gap-2 text-body text-ink">
                                      <input
                                        type="checkbox"
                                        checked={swapMarkOffline}
                                        onChange={(e) => setSwapMarkOffline(e.target.checked)}
                                      />
                                      Also mark outgoing player Offline
                                    </label>
                                    <div className="flex flex-wrap gap-2">
                                      <button
                                        type="button"
                                        disabled={busy || !swapOutId || !swapInId}
                                        onClick={() => void submitSwapPlayer(m.id)}
                                        className="btn-primary min-h-12 flex-1"
                                      >
                                        Confirm swap
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setSwapMatchId(null)}
                                        className="btn-secondary min-h-12 flex-1"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </>
                                )}
                              </div>
                            ) : null}
                          </article>
                        )
                      })}
                    </div>
                  )}
                </section>

                {/* Players & Attendance */}
                <section className="card p-4 space-y-3" aria-labelledby="rally-attendance-heading">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 id="rally-attendance-heading" className="text-subtitle font-bold text-ink">
                        Players &amp; attendance
                      </h2>
                      <p className="text-caption text-muted">
                        {checkedInPlayers.length} checked in · {offlinePlayers.length} offline
                        {removedPlayers.length > 0 ? ` · ${removedPlayers.length} removed` : ''}
                        {' '}— Offline players are left out of the next pairings.
                      </p>
                    </div>
                    {snap.session.status !== 'completed' ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void openAddPlayer()}
                        className="btn-secondary min-h-12"
                      >
                        <UserPlus size={16} aria-hidden />
                        {addOpen ? 'Close add form' : 'Add player'}
                      </button>
                    ) : null}
                  </div>

                  {addOpen ? (
                    <div className="rounded-xl border border-line bg-slate-50 p-3 space-y-3">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setAddMode('guest')}
                          className={addMode === 'guest' ? 'btn-primary min-h-12 flex-1' : 'btn-secondary min-h-12 flex-1'}
                        >
                          Walk-in guest
                        </button>
                        <button
                          type="button"
                          onClick={() => setAddMode('member')}
                          className={addMode === 'member' ? 'btn-primary min-h-12 flex-1' : 'btn-secondary min-h-12 flex-1'}
                        >
                          Club member
                        </button>
                      </div>

                      {addMode === 'guest' ? (
                        <label className="block space-y-1">
                          <span className="text-caption font-semibold text-ink">Guest name</span>
                          <input
                            aria-label="Guest name"
                            type="text"
                            maxLength={80}
                            placeholder="e.g. Marco Santos"
                            className="input w-full"
                            value={addGuestName}
                            onChange={(e) => setAddGuestName(e.target.value)}
                          />
                        </label>
                      ) : (
                        <label className="block space-y-1">
                          <span className="text-caption font-semibold text-ink">Club member</span>
                          <select
                            aria-label="Club member"
                            className="input w-full"
                            value={addMemberId}
                            onChange={(e) => setAddMemberId(e.target.value)}
                          >
                            <option value="">Choose a member…</option>
                            {clubMembers.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.full_name} ({m.member_code})
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <label className="block space-y-1">
                          <span className="text-caption font-semibold text-ink">Door payment</span>
                          <select
                            aria-label="Door payment"
                            className="input w-full"
                            value={addPaymentMethod}
                            onChange={(e) => setAddPaymentMethod(e.target.value as DoorPaymentMethod)}
                          >
                            <option value="comped">Comped / free</option>
                            <option value="cash">Cash</option>
                            <option value="gcash">GCash</option>
                            <option value="maya">Maya</option>
                          </select>
                        </label>
                        {addPaymentMethod !== 'comped' ? (
                          <label className="block space-y-1">
                            <span className="text-caption font-semibold text-ink">Amount (PHP)</span>
                            <input
                              aria-label="Amount (PHP)"
                              type="number"
                              min={0}
                              max={100000}
                              placeholder="Session fee"
                              className="input w-full"
                              value={addAmount}
                              onChange={(e) => setAddAmount(e.target.value)}
                            />
                          </label>
                        ) : null}
                      </div>

                      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-4">
                        <label className="flex items-center gap-2 text-body text-ink">
                          <input
                            type="checkbox"
                            checked={addCheckedIn}
                            onChange={(e) => setAddCheckedIn(e.target.checked)}
                          />
                          Check in right away
                        </label>
                        <label className="flex items-center gap-2 text-body text-ink">
                          <input
                            type="checkbox"
                            checked={addOverCap}
                            onChange={(e) => setAddOverCap(e.target.checked)}
                          />
                          Seat past capacity
                        </label>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void submitAddPlayer()}
                          className="btn-primary min-h-12 flex-1"
                        >
                          Save player
                        </button>
                        <button
                          type="button"
                          onClick={() => setAddOpen(false)}
                          className="btn-secondary min-h-12 flex-1"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {rosterPlayers.length === 0 ? (
                    <p className="text-body text-muted">
                      No players in the roster yet. Add a player above or sync from Door &amp; walk-ins.
                    </p>
                  ) : (
                    <ul className="divide-y divide-line">
                      {rosterPlayers.map((p) => {
                        const status = playerAttendanceStatus(p)
                        const isCheckedIn = status === 'checked_in'
                        const onCourt = busyPlayerIds.has(p.id)
                        const isEditing = editingPlayerId === p.id
                        const isConfirmingRemove = confirmRemoveId === p.id
                        return (
                          <li key={p.id} className="py-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0 space-y-1">
                                {isEditing ? (
                                  <div className="flex flex-wrap items-center gap-2">
                                    <input
                                      aria-label={`Edit name for ${p.display_name}`}
                                      type="text"
                                      maxLength={80}
                                      className="input min-w-44"
                                      value={editNameDraft}
                                      onChange={(e) => setEditNameDraft(e.target.value)}
                                    />
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void saveEditPlayer(p.id)}
                                      className="btn-primary min-h-12 px-3!"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingPlayerId(null)}
                                      className="btn-secondary min-h-12 px-3!"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-subtitle font-semibold text-ink">{p.display_name}</span>
                                    <span className={isCheckedIn ? 'pill pill-ok' : 'pill pill-warn'}>
                                      {isCheckedIn ? 'Checked in' : 'Offline'}
                                    </span>
                                    {onCourt ? <span className="pill">On court</span> : null}
                                    {p.is_guest ? <span className="pill">Guest</span> : null}
                                    {p.has_paid ? <span className="pill">Paid ₱{Number(p.fee_amount ?? 0).toLocaleString()}</span> : null}
                                  </div>
                                )}
                              </div>

                              {!isEditing ? (
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void setPlayerAttendance(p, isCheckedIn ? 'offline' : 'checked_in')}
                                    className={`min-h-12 rounded-xl border px-3 text-body font-semibold ${isCheckedIn ? 'border-field bg-slate-100 text-ink' : 'border-brand-700 bg-brand-50 text-brand-900'}`}
                                  >
                                    {isCheckedIn ? 'Check out' : 'Check in'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    aria-label={`Edit ${p.display_name}`}
                                    onClick={() => {
                                      setEditingPlayerId(p.id)
                                      setEditNameDraft(p.display_name)
                                      setConfirmRemoveId(null)
                                    }}
                                    className="btn-secondary min-h-12 min-w-12 px-3!"
                                  >
                                    <Pencil size={16} aria-hidden />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    aria-label={`Remove ${p.display_name}`}
                                    onClick={() => {
                                      setConfirmRemoveId(isConfirmingRemove ? null : p.id)
                                      setEditingPlayerId(null)
                                    }}
                                    className="btn-secondary min-h-12 min-w-12 px-3!"
                                  >
                                    <UserMinus size={16} aria-hidden />
                                  </button>
                                </div>
                              ) : null}
                            </div>

                            {isConfirmingRemove ? (
                              <div role="alert" className="notice notice-warn space-y-2">
                                <p className="text-body font-semibold text-ink">
                                  Remove {p.display_name} from future games?
                                </p>
                                {p.has_paid ? (
                                  <p className="text-body text-ink">
                                    This player paid ₱{Number(p.fee_amount ?? 0).toLocaleString()}. Removing them will not issue an automatic refund — settle any refund manually at the desk.
                                  </p>
                                ) : null}
                                {p.games_played > 0 ? (
                                  <p className="text-caption text-muted">
                                    Finished games and standings stay on the board.
                                  </p>
                                ) : null}
                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void confirmRemovePlayer(p)}
                                    className="btn-primary min-h-12 flex-1"
                                  >
                                    Confirm remove
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmRemoveId(null)}
                                    className="btn-secondary min-h-12 flex-1"
                                  >
                                    Keep player
                                  </button>
                                </div>
                              </div>
                            ) : null}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </section>

                {/* Live standings */}
                <section className="card overflow-hidden" aria-labelledby="rally-standings-heading">
                  <div className="border-b border-line px-4 py-3 space-y-0.5">
                    <h2 id="rally-standings-heading" className="text-subtitle font-bold text-ink">
                      Live standings ({standingsPlayers.length} players)
                    </h2>
                    <p className="text-caption text-muted">
                      Ranked by wins, then points difference, then points ratio.
                    </p>
                  </div>
                  <StandingsTable
                    entityHeader="Player"
                    caption="Open Play live standings"
                    emptyMessage="No players synced yet. Check players in via Door & walk-ins, then tap Sync roster."
                    trailingHeaders={(
                      <>
                        <th scope="col" className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">Streak</th>
                        <th scope="col" className="py-2.5 pl-2 pr-3 text-right font-semibold whitespace-nowrap">Status</th>
                      </>
                    )}
                    rows={standingsPlayers.map((p, idx) => {
                      const status = playerAttendanceStatus(p)
                      return {
                        key: p.id,
                        rank: idx + 1,
                        label: <span className="text-subtitle font-semibold text-ink">{p.display_name}</span>,
                        wins: p.wins,
                        losses: p.losses,
                        pointsFor: p.points_for,
                        pointsAgainst: p.points_against,
                        scoreDiff: p.score_diff,
                        pointRatio: p.point_ratio,
                        trailingCells: (
                          <>
                            <td className="py-2.5 px-2 text-right align-middle tabular-nums whitespace-nowrap text-ink">
                              {p.win_streak >= 2 ? `${p.win_streak}W` : '—'}
                            </td>
                            <td className="py-2.5 pl-2 pr-3 text-right align-middle whitespace-nowrap">
                              {status === 'removed' ? (
                                <span className="pill">Removed</span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void setPlayerAttendance(p, status === 'checked_in' ? 'offline' : 'checked_in')}
                                  className={`min-h-12 rounded-xl border px-3 text-body font-semibold ${status === 'checked_in' ? 'border-brand-700 bg-brand-50 text-brand-900' : 'border-field bg-slate-100 text-muted'}`}
                                >
                                  {status === 'checked_in' ? 'Checked in' : 'Offline'}
                                </button>
                              )}
                            </td>
                          </>
                        ),
                      }
                    })}
                  />
                </section>

                {/* Completed games */}
                {completedMatches.length > 0 ? (
                  <section className="card p-4 space-y-2" aria-labelledby="rally-history-heading">
                    <h2 id="rally-history-heading" className="text-subtitle font-bold text-ink">
                      Completed games ({completedMatches.length})
                    </h2>
                    <ul className="divide-y divide-line">
                      {completedMatches.map((m) => (
                        <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-body">
                          <div className="min-w-0 flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-ink">{m.court_name}:</span>{' '}
                            <span>{teamLabel(m.team_a_player_ids, playerMap)} vs {teamLabel(m.team_b_player_ids, playerMap)}</span>
                            {m.ended_early ? <span className="pill pill-warn">Ended early</span> : null}
                          </div>
                          <span className="font-bold tabular-nums text-ink">{m.score_a}–{m.score_b}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {(snap.audit_log ?? []).length > 0 ? (
                  <details className="card p-4">
                    <summary className="cursor-pointer text-subtitle font-bold text-ink">
                      Attendance &amp; roster activity ({(snap.audit_log ?? []).length})
                    </summary>
                    <ul className="mt-3 divide-y divide-line">
                      {(snap.audit_log ?? []).map((entry) => (
                        <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-body">
                          <span className="text-ink">{formatAuditEntry(entry)}</span>
                          <span className="text-caption text-muted tabular-nums">
                            {new Date(entry.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </>
            ) : null}
          </>
        ) : null}
      </main>

      {snap?.session ? (
        <RallyLiveScorekeeperModal
          open={Boolean(activeLiveMatch)}
          match={activeLiveMatch}
          players={snap.players}
          teamSize={snap.session.team_size}
          targetPoints={snap.session.scoring_target}
          onClose={() => setLiveMatchId(null)}
          onSnapshotChange={applySnap}
          onToast={setNotice}
        />
      ) : null}

      {qrOpen && snap ? createPortal(
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 sm:items-center sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setQrOpen(false)
          }}
        >
          <div
            ref={qrDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="rally-qr-title"
            tabIndex={-1}
            className="play-dialog rounded-t-3xl sm:rounded-2xl max-w-sm text-center"
          >
            <div className="play-dialog-head">
              <h2 id="rally-qr-title" className="text-title font-bold text-ink">Watch live board</h2>
              <button
                ref={qrCloseRef}
                type="button"
                onClick={() => setQrOpen(false)}
                aria-label="Close QR dialog"
                className="control-feedback inline-flex min-h-12 min-w-12 items-center justify-center rounded-[10px] border border-line text-ink"
              >
                <X size={20} aria-hidden />
              </button>
            </div>
            <div className="play-dialog-body flex flex-col items-center gap-4">
              <p className="text-body text-muted">
                Waiting players can scan this QR code to track live courts and standings.
              </p>
              <div className="rounded-2xl border-2 border-line bg-white p-4">
                <QRCodeSVG value={watchUrl} size={200} />
              </div>
              <button type="button" onClick={() => void copyWatchLink()} className="btn-primary w-full min-h-12">
                {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
                {copied ? 'Link copied' : 'Copy watch link'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </AppShell>
  )
}
