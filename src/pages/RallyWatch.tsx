import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ChevronLeft, Radio, Trophy } from 'lucide-react'
import {
  BigScreenCourtWall,
  type BigScreenCourtMatch,
  type BigScreenWinnerAnnouncement,
} from '../components/BigScreenCourtWall'
import { PublicFrame } from '../components/PublicFrame'
import { LoadingBlock } from '../components/Shell'
import { StandingsTable } from '../components/StandingsTable'
import { api } from '../lib/api'
import { useClubLiveRefresh } from '../lib/livePulse'
import type { RallyPlayer, RallySnapshot } from '../types'

function teamLabel(ids: string[], map: Map<string, RallyPlayer>): string {
  return ids.map((id) => map.get(id)?.public_display_name ?? 'Player').join(' / ')
}

/**
 * Public spectator & waiting-player watch board for a live Rally Open Play night.
 * Accessible without signing in; exposes privacy-safe display names only.
 */
export function RallyWatchPage() {
  const { slug = '', openPlayId = '' } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const isWall = searchParams.get('view') === 'wall'
  const wallTheme: 'night' | 'day' = searchParams.get('theme') === 'day' ? 'day' : 'night'
  const isWallDay = isWall && wallTheme === 'day'
  const [snap, setSnap] = useState<RallySnapshot | null | undefined>(undefined)
  const [dark, setDark] = useState(false)
  const [showWallStandings, setShowWallStandings] = useState(false)
  const [clubVenues, setClubVenues] = useState<{ id: string; name: string; courtIds: string[] }[]>([])
  const [error, setError] = useState<string | null>(null)

  function setWallMode(nextWall: boolean) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      if (nextWall) {
        next.set('view', 'wall')
      } else {
        next.delete('view')
        next.delete('theme')
      }
      return next
    }, { replace: true })
  }

  function setWallTheme(nextTheme: 'night' | 'day') {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      if (nextTheme === 'day') next.set('theme', 'day')
      else next.delete('theme')
      return next
    }, { replace: true })
  }

  const load = useCallback(async () => {
    if (!slug || !openPlayId) return
    try {
      const next = await api.publicRallyWatch(slug, openPlayId)
      setSnap(next)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load live board.')
    }
  }, [slug, openPlayId])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 10000)
    return () => window.clearInterval(timer)
  }, [load])

  useClubLiveRefresh([snap?.club?.id, slug], () => {
    void load()
  }, 15000)

  useEffect(() => {
    let active = true
    if (!slug || typeof api.publicClubDetail !== 'function') return
    void api.publicClubDetail(slug).then((detail) => {
      if (!active) return
      setClubVenues(
        (detail?.venues ?? []).map((venue) => ({
          id: venue.id,
          name: venue.name,
          courtIds: (venue.courts ?? []).map((court) => court.id),
        })),
      )
    }).catch(() => {
      // Keep the live watch board usable even if venue metadata fails to load.
    })
    return () => { active = false }
  }, [slug])

  const courtIdToVenueName = useMemo(() => {
    const map = new Map<string, string>()
    for (const venue of clubVenues) {
      for (const courtId of venue.courtIds) {
        map.set(courtId, venue.name)
      }
    }
    return map
  }, [clubVenues])
  const singleVenueName = clubVenues.length === 1 ? clubVenues[0].name : null
  const locationForMatch = (courtId?: string | null): string | null => {
    if (courtId) {
      const matched = courtIdToVenueName.get(courtId)
      if (matched) return matched
    }
    const availableCourts = snap?.available_courts ?? []
    for (const court of availableCourts) {
      const matched = courtIdToVenueName.get(court.id)
      if (matched) return matched
    }
    return singleVenueName
  }

  const playerMap = useMemo(() => new Map((snap?.players ?? []).map((p) => [p.id, p])), [snap?.players])
  const playing = useMemo(() => (snap?.matches ?? []).filter((m) => m.status === 'playing'), [snap?.matches])
  const busyIds = useMemo(() => {
    const set = new Set<string>()
    for (const m of playing) {
      m.team_a_player_ids.forEach((id) => set.add(id))
      m.team_b_player_ids.forEach((id) => set.add(id))
    }
    return set
  }, [playing])
  const waiting = useMemo(
    () => (snap?.players ?? []).filter((p) => p.is_active && !busyIds.has(p.id)),
    [snap?.players, busyIds],
  )

  const back = (
    <Link to={`/clubs/${slug}/open-play/${openPlayId}`} className="text-link -ml-1 inline-flex min-h-12 items-center gap-1 text-subtitle">
      <ChevronLeft size={18} aria-hidden /> Session details
    </Link>
  )

  const standingsTone: 'dark' | 'light' = isWall ? (isWallDay ? 'light' : 'dark') : (dark ? 'dark' : 'light')

  const standingsTable = snap?.session ? (
    <StandingsTable
      tone={standingsTone}
      entityHeader="Player"
      caption="Open Play live standings"
      emptyMessage="No players ranked yet."
      rows={snap.players.map((p, idx) => ({
        key: p.id,
        rank: idx + 1,
        label: <span className={`text-subtitle font-semibold ${standingsTone === 'dark' ? 'text-white' : 'text-ink'}`}>{p.public_display_name}</span>,
        wins: p.wins,
        losses: p.losses,
        pointsFor: p.points_for,
        pointsAgainst: p.points_against,
        scoreDiff: p.score_diff,
        pointRatio: p.point_ratio,
      }))}
    />
  ) : null

  if (isWall && snap?.session) {
    const wallMatches: BigScreenCourtMatch[] = playing.map((m) => {
      const liveMode = m.live_scoring_mode ?? 'side_out'
      const showServerNum = liveMode === 'side_out' && snap.session!.team_size === 2
      const teamAPlayers = m.team_a_player_ids
        .map((id) => playerMap.get(id))
        .filter((p): p is RallyPlayer => Boolean(p))
        .map((p) => ({ id: p.id, name: p.public_display_name, photoUrl: p.photo_url ?? null }))
      const teamBPlayers = m.team_b_player_ids
        .map((id) => playerMap.get(id))
        .filter((p): p is RallyPlayer => Boolean(p))
        .map((p) => ({ id: p.id, name: p.public_display_name, photoUrl: p.photo_url ?? null }))
      return {
        id: m.id,
        courtName: m.court_name,
        locationLabel: locationForMatch(m.court_id),
        roundLabel: `Round ${m.round_number}`,
        ruleLabel: m.live_started_at
          ? (liveMode === 'side_out' ? `Side-out to ${snap.session!.scoring_target}` : `Rally to ${snap.session!.scoring_target}`)
          : null,
        liveActive: Boolean(m.live_started_at),
        teamAName: teamLabel(m.team_a_player_ids, playerMap),
        teamBName: teamLabel(m.team_b_player_ids, playerMap),
        teamAPlayers,
        teamBPlayers,
        scoreA: Number(m.live_score_a ?? 0),
        scoreB: Number(m.live_score_b ?? 0),
        servingSide: m.live_serving_side ?? 'a',
        serverNumber: (m.live_server_number ?? 2) as 1 | 2,
        showServerNumber: showServerNum,
        serverTestIdPrefix: 'watch-server',
      }
    })

    const wallRecentResults: BigScreenWinnerAnnouncement[] = (snap.matches ?? [])
      .filter((m) => m.status === 'completed' && (m.winner_side === 'a' || m.winner_side === 'b'))
      .sort((a, b) => {
        const aTime = a.completed_at ? Date.parse(a.completed_at) : Number.NaN
        const bTime = b.completed_at ? Date.parse(b.completed_at) : Number.NaN
        if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
          return bTime - aTime
        }
        return b.round_number - a.round_number
      })
      .map((m) => {
        const aWon = m.winner_side === 'a'
        const winnerIds = aWon ? m.team_a_player_ids : m.team_b_player_ids
        const opponentIds = aWon ? m.team_b_player_ids : m.team_a_player_ids
        const winnerPlayers = winnerIds
          .map((id) => playerMap.get(id))
          .filter((p): p is RallyPlayer => Boolean(p))
          .map((p) => ({ id: p.id, name: p.public_display_name, photoUrl: p.photo_url ?? null }))
        return {
          id: m.id,
          headline: 'Match winner',
          courtName: m.court_name,
          locationLabel: locationForMatch(m.court_id),
          roundLabel: `Round ${m.round_number}`,
          divisionLabel: snap.open_play_title,
          winnerTeamName: teamLabel(winnerIds, playerMap),
          winnerPlayers,
          opponentTeamName: teamLabel(opponentIds, playerMap),
          winnerScore: aWon ? (m.score_a ?? null) : (m.score_b ?? null),
          opponentScore: aWon ? (m.score_b ?? null) : (m.score_a ?? null),
          completedAt: m.completed_at ?? null,
        }
      })

    const openPlayLocation = locationForMatch(playing[0]?.court_id)
    const openPlayEyebrow = openPlayLocation && openPlayLocation !== snap.club.name
      ? `${openPlayLocation} · Open play live`
      : 'Open play live'
    return (
      <BigScreenCourtWall
        clubName={snap.club.name}
        clubLogoUrl={snap.club.logo_url ?? null}
        eyebrow={openPlayEyebrow}
        title={snap.open_play_title}
        matches={wallMatches}
        upNextLabel={`Up next (${waiting.length})`}
        upNextItems={waiting.map((p) => ({ id: p.id, label: p.public_display_name }))}
        recentResults={wallRecentResults}
        resultsReady
        emptyTitle="Waiting for next round to start…"
        emptySubtitle="Courts appear here automatically when the host starts a match."
        theme={wallTheme}
        onThemeChange={setWallTheme}
        headerControls={(
          <button
            type="button"
            aria-pressed={showWallStandings}
            onClick={() => setShowWallStandings((v) => !v)}
            className={`control-feedback inline-flex min-h-12 items-center gap-2 rounded-xl border px-3.5 text-body font-semibold ${
              showWallStandings
                ? 'border-emerald-400 bg-emerald-400 text-emerald-950'
                : isWallDay
                  ? 'border-slate-300 bg-white text-[#0b2a5b] hover:bg-slate-100'
                  : 'border-[#334155] bg-[#0f172a] text-white hover:bg-slate-800'
            }`}
          >
            <Trophy size={18} aria-hidden />
            Standings
          </button>
        )}
        extraSection={showWallStandings ? (
          <section
            aria-labelledby="watch-wall-standings-heading"
            className={`rounded-2xl border overflow-hidden ${
              isWallDay ? 'border-slate-300 bg-white text-[#0b2a5b]' : 'border-[#1e3a6d] bg-[#07152c] text-white'
            }`}
          >
            <div className={`border-b px-4 py-3 space-y-0.5 ${isWallDay ? 'border-slate-200' : 'border-[#1e3a6d]'}`}>
              <h2 id="watch-wall-standings-heading" className="flex items-center gap-2 text-subtitle font-bold">
                <Trophy size={18} className="text-amber-500" aria-hidden /> Standings
              </h2>
              <p className={`text-caption ${isWallDay ? 'text-[#475467]' : 'text-slate-300'}`}>
                Ranked by wins, then points difference, then points ratio.
              </p>
            </div>
            {standingsTable}
          </section>
        ) : undefined}
        onExit={() => setWallMode(false)}
      />
    )
  }

  return (
    <PublicFrame
      title={snap?.open_play_title ?? 'Live Rally board'}
      subtitle={snap?.club?.name ?? 'Courts and standings'}
      back={back}
    >
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-secondary min-h-12" onClick={() => setDark((d) => !d)}>
          {dark ? 'Light view' : 'TV dark view'}
        </button>
        {snap?.session ? (
          <button type="button" className="btn-primary min-h-12" onClick={() => setWallMode(true)}>
            Big screen
          </button>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="notice notice-error text-body font-semibold">{error}</p>
      ) : snap === undefined ? (
        <LoadingBlock label="Loading live board…" />
      ) : !snap || !snap.session ? (
        <section className="card p-6 text-center space-y-2">
          <p className="text-title font-bold text-ink">Rally hasn&apos;t started yet</p>
          <p className="text-body text-muted">Check back once the host opens courts for this session.</p>
        </section>
      ) : (
        <div className={`space-y-4 rounded-2xl p-1 ${dark ? 'bg-slate-950 p-4 text-white' : ''}`}>
          <section className="space-y-2" aria-labelledby="watch-courts-heading">
            <h2 id="watch-courts-heading" className={`flex items-center gap-2 text-title font-bold ${dark ? 'text-white' : 'text-ink'}`}>
              <Radio size={18} className="text-emerald-500" aria-hidden /> On court now ({playing.length})
            </h2>
            {playing.length === 0 ? (
              <p className={`rounded-2xl border p-4 text-body ${dark ? 'border-slate-800 bg-slate-900 text-slate-300' : 'border-line bg-white text-muted'}`}>
                Waiting for next round to start…
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {playing.map((m) => {
                  const liveActive = Boolean(m.live_started_at)
                  const liveMode = m.live_scoring_mode ?? 'side_out'
                  const showServerNum = liveMode === 'side_out' && snap.session!.team_size === 2
                  const serveSide = m.live_serving_side ?? 'a'
                  const serverNum = m.live_server_number ?? 2
                  const renderServerBadge = (side: 'a' | 'b') => {
                    if (!liveActive || serveSide !== side) return null
                    if (showServerNum) {
                      return (
                        <span
                          className={`inline-flex min-h-7 min-w-7 items-center justify-center rounded-full px-2 text-body font-black tabular-nums ${
                            dark ? 'bg-emerald-400 text-emerald-950' : 'bg-emerald-600 text-white'
                          }`}
                          aria-label={`Serving · ${serverNum === 2 ? '2nd server' : '1st server'}`}
                          data-testid={`watch-server-${side}`}
                        >
                          {serverNum}
                        </span>
                      )
                    }
                    return (
                      <span
                        className={`pill ${dark ? 'bg-emerald-500 text-emerald-950 font-bold' : 'pill-ok'}`}
                        data-testid={`watch-server-${side}`}
                      >
                        Serving
                      </span>
                    )
                  }
                  return (
                    <article key={m.id} className={`rounded-2xl border p-4 space-y-3 ${dark ? 'border-emerald-500/40 bg-slate-900 text-white' : 'border-line bg-white text-ink'}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="pill pill-ok">{m.court_name}</span>
                          {liveActive ? (
                            <span className={`pill font-semibold ${dark ? 'bg-slate-800 text-slate-200' : 'bg-slate-100 text-ink'}`}>
                              {liveMode === 'side_out' ? `Side-out to ${snap.session!.scoring_target}` : `Rally to ${snap.session!.scoring_target}`}
                            </span>
                          ) : null}
                        </div>
                        <span className={`text-body ${dark ? 'text-slate-300' : 'text-muted'}`}>Round {m.round_number}</span>
                      </div>

                      {liveActive ? (
                        <div className="space-y-2">
                          <div className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 ${dark ? 'bg-slate-950/70' : 'bg-slate-50 border border-line'}`}>
                            <p className="min-w-0 flex-1 text-subtitle font-bold truncate">{teamLabel(m.team_a_player_ids, playerMap)}</p>
                            <div className="flex shrink-0 flex-col items-center gap-1 min-w-12">
                              <span className="text-3xl sm:text-4xl font-black tabular-nums leading-none">{Number(m.live_score_a ?? 0)}</span>
                              {renderServerBadge('a')}
                            </div>
                          </div>
                          <div className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 ${dark ? 'bg-slate-950/70' : 'bg-slate-50 border border-line'}`}>
                            <p className="min-w-0 flex-1 text-subtitle font-bold truncate">{teamLabel(m.team_b_player_ids, playerMap)}</p>
                            <div className="flex shrink-0 flex-col items-center gap-1 min-w-12">
                              <span className="text-3xl sm:text-4xl font-black tabular-nums leading-none">{Number(m.live_score_b ?? 0)}</span>
                              {renderServerBadge('b')}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="text-subtitle font-bold">{teamLabel(m.team_a_player_ids, playerMap)}</p>
                          <p className={`text-body font-semibold ${dark ? 'text-slate-400' : 'text-muted'}`}>vs</p>
                          <p className="text-subtitle font-bold">{teamLabel(m.team_b_player_ids, playerMap)}</p>
                        </>
                      )}
                    </article>
                  )
                })}
              </div>
            )}
          </section>

          <section className={`rounded-2xl border p-4 space-y-2 ${dark ? 'border-slate-800 bg-slate-900' : 'border-line bg-white'}`} aria-labelledby="watch-queue-heading">
            <h2 id="watch-queue-heading" className="text-subtitle font-bold">Up next / waiting ({waiting.length})</h2>
            {waiting.length === 0 ? (
              <p className={`text-body ${dark ? 'text-slate-300' : 'text-muted'}`}>Everyone active is currently on court.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {waiting.map((p) => (
                  <span key={p.id} className={`pill ${dark ? 'bg-slate-800 text-white' : 'bg-slate-100 text-ink'}`}>
                    {p.public_display_name}
                  </span>
                ))}
              </div>
            )}
          </section>

          <section className={`rounded-2xl border overflow-hidden ${dark ? 'border-slate-800 bg-slate-900' : 'border-line bg-white'}`} aria-labelledby="watch-standings-heading">
            <div className={`border-b px-4 py-3 space-y-0.5 ${dark ? 'border-slate-800' : 'border-line'}`}>
              <h2 id="watch-standings-heading" className="flex items-center gap-2 text-subtitle font-bold">
                <Trophy size={18} className="text-amber-500" aria-hidden /> Standings
              </h2>
              <p className={`text-caption ${dark ? 'text-slate-300' : 'text-muted'}`}>
                Ranked by wins, then points difference, then points ratio.
              </p>
            </div>
            {standingsTable}
          </section>
        </div>
      )}
    </PublicFrame>
  )
}
