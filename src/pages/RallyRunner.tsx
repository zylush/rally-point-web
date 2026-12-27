import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useParams } from 'react-router-dom'
import { QRCodeSVG } from 'qrcode.react'
import { Check, Copy, Download, Play, QrCode, Radio, RefreshCw, Shuffle, StopCircle, Trash2, X } from 'lucide-react'
import { BackButton } from '../components/BackButton'
import { RallyLiveScorekeeperModal } from '../components/RallyLiveScorekeeperModal'
import { AppHeader, AppShell, LoadingBlock } from '../components/Shell'
import { StandingsTable } from '../components/StandingsTable'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { downloadCsv, slugPart, toCsv } from '../lib/csv'
import { generateNextRallyMatches } from '../lib/rallyMatchmaker'
import { useModalDialog } from '../lib/useModalDialog'
import type { RallyMatch, RallyMode, RallyPlayer, RallyScoringTarget, RallySnapshot } from '../types'
import { formatPointRatio } from '../types'

function teamLabel(ids: string[], map: Map<string, RallyPlayer>): string {
  return ids.map((id) => map.get(id)?.display_name ?? 'Player').join(' / ')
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
  const [target, setTarget] = useState<RallyScoringTarget>(11)
  const [kotcCap, setKotcCap] = useState(3)
  const [skillBalanced, setSkillBalanced] = useState(false)
  const [countsForRating, setCountsForRating] = useState(true)
  const [selectedCourtIds, setSelectedCourtIds] = useState<string[]>([])

  // Score inputs per match
  const [scores, setScores] = useState<Record<string, { a: string; b: string }>>({})
  const [liveMatchId, setLiveMatchId] = useState<string | null>(null)
  const [qrOpen, setQrOpen] = useState(false)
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
      setMode(next.session.mode)
      setTeamSize(next.session.team_size)
      setTarget(next.session.scoring_target)
      setKotcCap(next.session.kotc_streak_cap)
      setSkillBalanced(next.session.skill_balanced)
      setCountsForRating(next.session.counts_for_rating)
      setSelectedCourtIds(next.session.court_ids)
    } else if (next.available_courts.length > 0) {
      setSelectedCourtIds((curr) => (curr.length > 0 ? curr : next.available_courts.map((c) => c.id)))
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
  const activeCourts = useMemo(() => {
    if (!snap) return []
    if (selectedCourtIds.length === 0) return snap.available_courts
    return snap.available_courts.filter((c) => selectedCourtIds.includes(c.id))
  }, [snap, selectedCourtIds])

  const watchUrl = useMemo(() => {
    if (!snap) return ''
    const base = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : ''
    return `${base}#/clubs/${snap.club.slug}/open-play/${snap.open_play_id}/watch`
  }, [snap])

  async function saveConfig() {
    if (!openPlayId || busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await api.startOrUpdateRally(openPlayId, {
        mode,
        team_size: teamSize,
        scoring_target: target,
        kotc_streak_cap: kotcCap,
        skill_balanced: skillBalanced,
        counts_for_rating: countsForRating,
        court_ids: selectedCourtIds,
      })
      applySnap(next)
      setNotice(snap?.session ? 'Rally settings updated.' : 'Rally started and roster loaded!')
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

  async function togglePlayer(player: RallyPlayer) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await api.toggleRallyPlayer(player.id, !player.is_active)
      applySnap(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update player status.')
    } finally {
      setBusy(false)
    }
  }

  async function autoMakeGames() {
    if (!snap?.session || busy) return
    setError(null)
    const drafts = generateNextRallyMatches({
      mode: snap.session.mode,
      teamSize: snap.session.team_size,
      courts: activeCourts.length > 0 ? activeCourts : [{ id: '', name: 'Court 1', status: 'available' }],
      players: snap.players,
      matches: snap.matches,
      skillBalanced: snap.session.skill_balanced,
      kotcStreakCap: snap.session.kotc_streak_cap,
    }).map((d) => ({ ...d, court_id: d.court_id || null }))
    if (drafts.length === 0) {
      setNotice('Need more active waiting players or an open court to generate games.')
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

  async function recordScore(matchId: string) {
    if (busy) return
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
      setError('Enter both final scores (0–99, no ties).')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const next = await api.recordRallyScore(matchId, sa, sb)
      applySnap(next)
      setNotice('Score recorded and standings updated.')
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

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="label" htmlFor="rally-mode">Format</label>
                  <select id="rally-mode" className="input" value={mode} onChange={(e) => setMode(e.target.value as RallyMode)}>
                    <option value="fair_rotation">Fair rotation</option>
                    <option value="king_of_the_court">King of the Court</option>
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="rally-team-size">Play type</label>
                  <select id="rally-team-size" className="input" value={teamSize} onChange={(e) => setTeamSize(Number(e.target.value) as 1 | 2)}>
                    <option value={2}>Doubles</option>
                    <option value={1}>Singles</option>
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="rally-target">Points to win</label>
                  <select id="rally-target" className="input" value={target} onChange={(e) => setTarget(Number(e.target.value) as RallyScoringTarget)}>
                    <option value={11}>11 points</option>
                    <option value={15}>15 points</option>
                    <option value={21}>21 points</option>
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
                      className="input"
                      value={kotcCap}
                      onChange={(e) => setKotcCap(Number(e.target.value))}
                    />
                  </div>
                ) : null}
              </div>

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

              {snap.available_courts.length > 0 ? (
                <div className="space-y-1.5">
                  <p className="label">Courts in use</p>
                  <div className="flex flex-wrap gap-2">
                    {snap.available_courts.map((c) => {
                      const checked = selectedCourtIds.includes(c.id)
                      return (
                        <button
                          key={c.id}
                          type="button"
                          aria-pressed={checked}
                          onClick={() => setSelectedCourtIds((curr) => checked ? curr.filter((id) => id !== c.id) : [...curr, c.id])}
                          className={`control-feedback min-h-12 rounded-xl border px-3 text-body font-semibold ${checked ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700' : 'border-field bg-white text-ink'}`}
                        >
                          {c.name}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ) : null}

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
                        const liveMode = m.live_scoring_mode ?? 'side_out'
                        const showServerNum = liveMode === 'side_out' && snap.session!.team_size === 2
                        const serverNum = m.live_server_number ?? 2
                        const serveSide = m.live_serving_side ?? 'a'
                        return (
                          <article key={m.id} className="card p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="pill pill-ok">{m.court_name}</span>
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
                                    onChange={(e) => setScores((curr) => ({ ...curr, [m.id]: { ...s, a: e.target.value } }))}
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
                                    onChange={(e) => setScores((curr) => ({ ...curr, [m.id]: { ...s, b: e.target.value } }))}
                                  />
                                </div>
                              </div>
                            )}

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
                              <button type="button" disabled={busy} aria-label={`Void ${m.court_name} game`} onClick={() => void voidMatch(m.id)} className="btn-secondary min-h-12 min-w-12 px-3!">
                                <Trash2 size={16} aria-hidden />
                              </button>
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </section>

                {/* Live standings */}
                <section className="card overflow-hidden" aria-labelledby="rally-standings-heading">
                  <div className="border-b border-line px-4 py-3 space-y-0.5">
                    <h2 id="rally-standings-heading" className="text-subtitle font-bold text-ink">
                      Live standings ({snap.players.length} players)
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
                    rows={snap.players.map((p, idx) => ({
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
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void togglePlayer(p)}
                              className={`min-h-12 rounded-xl border px-3 text-body font-semibold ${p.is_active ? 'border-brand-700 bg-brand-50 text-brand-900' : 'border-field bg-slate-100 text-muted'}`}
                            >
                              {p.is_active ? 'Active' : 'Resting'}
                            </button>
                          </td>
                        </>
                      ),
                    }))}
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
                          <div className="min-w-0">
                            <span className="font-semibold text-ink">{m.court_name}:</span>{' '}
                            {teamLabel(m.team_a_player_ids, playerMap)} vs {teamLabel(m.team_b_player_ids, playerMap)}
                          </div>
                          <span className="font-bold tabular-nums text-ink">{m.score_a}–{m.score_b}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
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
