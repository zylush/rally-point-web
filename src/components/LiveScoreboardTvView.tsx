import { useState } from 'react'
import { MapPin, Radio, Star, Trophy } from 'lucide-react'
import {
  BigScreenCourtWall,
  type BigScreenCourtMatch,
  type BigScreenUpNextItem,
  type BigScreenWinnerAnnouncement,
} from './BigScreenCourtWall'
import type {
  LeaderboardPlayerSummary,
  MatchSide,
  PublicClub,
  PublicClubLiveScoreboard,
  PublicLiveScoreboardMatch,
} from '../types'

function playerLabel(player: Pick<LeaderboardPlayerSummary, 'full_name' | 'nickname'>) {
  return player.nickname?.trim() ? player.nickname.trim() : player.full_name
}

function teamDisplay(players: LeaderboardPlayerSummary[], fallbackName?: string | null) {
  if (players.length > 0) return players.map(playerLabel).join(' / ')
  return fallbackName?.trim() || 'Team'
}

function renderServerBadge(match: PublicLiveScoreboardMatch, side: MatchSide, large = false) {
  if (match.live_serving_side !== side) return null
  const isSideOutDoubles = match.live_scoring_mode === 'side_out' && match.team_size === 2
  if (isSideOutDoubles) {
    const serverNum = match.live_server_number === 2 ? 2 : 1
    return (
      <span
        className={`inline-flex items-center justify-center rounded-full bg-emerald-400 font-black tabular-nums text-emerald-950 ${
          large ? 'min-h-9 min-w-9 px-3 text-title' : 'min-h-7 min-w-7 px-2 text-body'
        }`}
        aria-label={`Serving · ${serverNum === 2 ? '2nd server' : '1st server'}`}
      >
        {serverNum}
      </span>
    )
  }
  return (
    <span className="pill bg-emerald-500 text-emerald-950 font-bold">
      Serving
    </span>
  )
}

function scoringRuleLabel(match: PublicLiveScoreboardMatch): string {
  const mode = match.live_scoring_mode === 'side_out' ? 'Side-out' : 'Rally'
  return `${mode} to ${match.live_target_points}`
}

function stageEyebrow(stage?: PublicLiveScoreboardMatch['stage']): string | null {
  if (
    stage === 'main'
    || stage === 'winners'
    || stage === 'losers'
    || stage === 'grand_finals'
    || stage === 'grand_finals_reset'
    || stage === 'third_place'
  ) {
    return 'Knockout games'
  }
  if (stage === 'pool') return 'Pool play'
  if (stage === 'swiss') return 'Swiss rounds'
  if (stage === 'round_robin') return 'Round robin'
  if (stage === 'kotc') return 'King of the Court'
  if (stage === 'queue') return 'Live matches'
  return null
}

function eventKeyOf(match: PublicLiveScoreboardMatch): string {
  return match.event_id ? `event:${match.event_id}` : `tournament:${match.tournament_id}`
}

function eventLabelOf(match: PublicLiveScoreboardMatch): string {
  return match.event_title?.trim() || match.tournament_title
}

function divisionKeyOf(match: PublicLiveScoreboardMatch): string {
  return match.tournament_id
}

function divisionShortLabelOf(match: PublicLiveScoreboardMatch): string {
  return match.division_label?.trim() || match.tournament_title
}

function cardDivisionLabel(match: PublicLiveScoreboardMatch, showEventPrefix: boolean): string {
  const shortLabel = divisionShortLabelOf(match)
  const eventTitle = match.event_title?.trim()
  if (showEventPrefix && eventTitle && eventTitle !== shortLabel) {
    return `${eventTitle} · ${shortLabel}`
  }
  return shortLabel
}

function toBigScreenMatch(
  match: PublicLiveScoreboardMatch,
  featured: boolean,
  showEventPrefix = false,
  locationLabel?: string | null,
): BigScreenCourtMatch {
  const isSideOutDoubles = match.live_scoring_mode === 'side_out' && match.team_size === 2
  const serverNum: 1 | 2 = match.live_server_number === 2 ? 2 : 1
  return {
    id: match.id,
    courtName: match.court_name?.trim() || 'Court TBD',
    locationLabel: locationLabel ?? null,
    roundLabel: match.round_label,
    divisionLabel: cardDivisionLabel(match, showEventPrefix),
    ruleLabel: scoringRuleLabel(match),
    setLabel: match.match_format === 'best_of_3' ? `Set ${match.live_set_number}` : null,
    featured,
    liveActive: true,
    teamAName: teamDisplay(match.team_a_players, match.team_a_name),
    teamBName: teamDisplay(match.team_b_players, match.team_b_name),
    teamAPlayers: match.team_a_players.map((p) => ({
      id: p.member_id,
      name: playerLabel(p),
      photoUrl: p.photo_url ?? null,
    })),
    teamBPlayers: match.team_b_players.map((p) => ({
      id: p.member_id,
      name: playerLabel(p),
      photoUrl: p.photo_url ?? null,
    })),
    scoreA: match.live_score_a,
    scoreB: match.live_score_b,
    servingSide: match.live_serving_side,
    serverNumber: serverNum,
    showServerNumber: isSideOutDoubles,
    completedSets: match.live_completed_sets,
    setsA: match.live_sets_a,
    setsB: match.live_sets_b,
  }
}

function isChampionMatch(match: PublicLiveScoreboardMatch): boolean {
  if (match.stage === 'grand_finals_reset') return true
  if (match.stage === 'grand_finals') return match.winner_side === 'a'
  if (
    match.stage === 'winners'
    || match.stage === 'losers'
    || match.stage === 'third_place'
    || match.stage === 'pool'
    || match.stage === 'round_robin'
    || match.stage === 'swiss'
    || match.stage === 'queue'
    || match.stage === 'kotc'
  ) {
    return false
  }
  return /^finals?$/i.test((match.round_label ?? '').trim())
}

function toBigScreenWinner(
  match: PublicLiveScoreboardMatch,
  showEventPrefix = false,
  locationLabel?: string | null,
): BigScreenWinnerAnnouncement | null {
  if (match.status !== 'completed' || (match.winner_side !== 'a' && match.winner_side !== 'b')) {
    return null
  }
  const aWon = match.winner_side === 'a'
  const winnerTeamName = aWon
    ? teamDisplay(match.team_a_players, match.team_a_name)
    : teamDisplay(match.team_b_players, match.team_b_name)
  const opponentTeamName = aWon
    ? teamDisplay(match.team_b_players, match.team_b_name)
    : teamDisplay(match.team_a_players, match.team_a_name)
  const winnerRawPlayers = aWon ? match.team_a_players : match.team_b_players
  const champion = isChampionMatch(match)
  const setScores = match.set_scores && match.set_scores.length > 0
    ? match.set_scores.map((s) => ({
        winner: aWon ? s.a : s.b,
        opponent: aWon ? s.b : s.a,
      }))
    : undefined

  return {
    id: match.id,
    headline: champion ? 'Tournament champion' : 'Match winner',
    courtName: match.court_name?.trim() || null,
    locationLabel: locationLabel ?? null,
    roundLabel: match.round_label,
    divisionLabel: cardDivisionLabel(match, showEventPrefix),
    winnerTeamName,
    winnerPlayers: winnerRawPlayers.map((p) => ({
      id: p.member_id,
      name: playerLabel(p),
      photoUrl: p.photo_url ?? null,
    })),
    opponentTeamName,
    winnerScore: aWon ? (match.score_a ?? null) : (match.score_b ?? null),
    opponentScore: aWon ? (match.score_b ?? null) : (match.score_a ?? null),
    setScores,
    isChampion: champion,
    isWalkover: Boolean(match.is_walkover),
    completedAt: match.completed_at ?? null,
  }
}

function LiveCourtCard({
  match,
  locationLabel,
}: {
  match: PublicLiveScoreboardMatch
  locationLabel?: string | null
}) {
  const teamA = teamDisplay(match.team_a_players, match.team_a_name)
  const teamB = teamDisplay(match.team_b_players, match.team_b_name)
  const serveBadgeA = renderServerBadge(match, 'a')
  const serveBadgeB = renderServerBadge(match, 'b')

  return (
    <article className="rounded-2xl border border-emerald-500/40 bg-slate-900 p-4 space-y-3 text-white">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="pill bg-emerald-500 text-emerald-950 font-bold">
            <Radio size={12} className="mr-1 inline" aria-hidden />
            LIVE
          </span>
          {match.court_name ? (
            <span className="pill bg-slate-800 text-white font-semibold">{match.court_name}</span>
          ) : null}
          {locationLabel ? (
            <span className="pill bg-slate-800/80 text-sky-200 font-semibold inline-flex items-center gap-1">
              <MapPin size={12} aria-hidden />
              {locationLabel}
            </span>
          ) : null}
        </div>
        <span className="text-caption font-semibold text-slate-300">
          {scoringRuleLabel(match)}
        </span>
      </div>

      <p className="text-body text-slate-300">
        {match.division_label ?? match.tournament_title} · {match.round_label}
        {match.match_format === 'best_of_3' ? ` · Set ${match.live_set_number}` : ''}
      </p>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-950/70 px-3 py-2.5">
          <p className="min-w-0 flex-1 text-subtitle font-bold text-white truncate">{teamA}</p>
          <div className="flex shrink-0 flex-col items-center gap-1 min-w-12">
            <span className="text-3xl sm:text-4xl font-black tabular-nums leading-none text-white">
              {match.live_score_a}
            </span>
            {serveBadgeA}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-950/70 px-3 py-2.5">
          <p className="min-w-0 flex-1 text-subtitle font-bold text-white truncate">{teamB}</p>
          <div className="flex shrink-0 flex-col items-center gap-1 min-w-12">
            <span className="text-3xl sm:text-4xl font-black tabular-nums leading-none text-white">
              {match.live_score_b}
            </span>
            {serveBadgeB}
          </div>
        </div>
      </div>

      {match.match_format === 'best_of_3' || match.live_completed_sets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-caption text-slate-300 tabular-nums">
          <span>Sets: {match.live_sets_a}–{match.live_sets_b}</span>
          {match.live_completed_sets.map((s, idx) => (
            <span key={idx} className="rounded bg-slate-800 px-2 py-0.5">
              S{idx + 1}: {s.a}–{s.b}
            </span>
          ))}
        </div>
      ) : null}
    </article>
  )
}

export function LiveScoreboardTvView({
  board,
  loading = false,
  error = null,
  onRetry,
  layout = 'standard',
  onLayoutChange,
  club,
  clockText,
  wallTheme,
  onWallThemeChange,
  wallEvent,
  onWallEventChange,
  wallDivision,
  onWallDivisionChange,
  venues,
  wallVenueId,
  onWallVenueChange,
}: {
  board: PublicClubLiveScoreboard | null
  loading?: boolean
  error?: string | null
  onRetry?: () => void
  layout?: 'standard' | 'wall'
  onLayoutChange?: (next: 'standard' | 'wall') => void
  club?: PublicClub | null
  clockText?: string
  wallTheme?: 'night' | 'day'
  onWallThemeChange?: (next: 'night' | 'day') => void
  wallEvent?: string
  onWallEventChange?: (next: string) => void
  wallDivision?: string
  onWallDivisionChange?: (next: string) => void
  venues?: { id: string; name: string }[]
  wallVenueId?: string
  onWallVenueChange?: (nextVenueId: string) => void
}) {
  const [internalEventFilter, setInternalEventFilter] = useState('')
  const [internalDivisionFilter, setInternalDivisionFilter] = useState('')

  const venueNameById = new Map((venues ?? []).map((v) => [v.id, v.name]))
  const venueNameOf = (match: PublicLiveScoreboardMatch): string | null =>
    match.venue_name?.trim() || (match.venue_id ? venueNameById.get(match.venue_id)?.trim() ?? null : null)

  const activeEventRaw = wallEvent !== undefined ? wallEvent : internalEventFilter
  const activeDivisionRaw = wallDivision !== undefined ? wallDivision : internalDivisionFilter

  function setEventFilter(next: string) {
    if (onWallEventChange) {
      onWallEventChange(next)
    } else {
      setInternalEventFilter(next)
      setInternalDivisionFilter('')
    }
  }

  function setDivisionFilter(next: string) {
    if (onWallDivisionChange) onWallDivisionChange(next)
    else setInternalDivisionFilter(next)
  }

  const layoutToggle = onLayoutChange ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <div className="segmented segmented-dark segmented-fit" role="group" aria-label="Live scores layout">
        <button
          type="button"
          aria-pressed={layout === 'standard'}
          onClick={() => onLayoutChange('standard')}
        >
          Standard
        </button>
        <button
          type="button"
          aria-pressed={layout === 'wall'}
          onClick={() => onLayoutChange('wall')}
        >
          Big screen
        </button>
      </div>
    </div>
  ) : null

  const featured = board?.featured_match ?? null
  const liveMatches = board?.live_matches ?? []
  const secondaryLive = featured
    ? liveMatches.filter((m) => m.id !== featured.id)
    : liveMatches
  const upNext = board?.up_next ?? []
  const recentResults = board?.recent_results ?? []

  if (layout === 'wall') {
    const combinedLive: { match: PublicLiveScoreboardMatch; featured: boolean }[] = []
    const seen = new Set<string>()
    if (featured) {
      combinedLive.push({ match: featured, featured: true })
      seen.add(featured.id)
    }
    for (const m of liveMatches) {
      if (!seen.has(m.id)) {
        combinedLive.push({ match: m, featured: Boolean(m.is_featured_on_tv) })
        seen.add(m.id)
      }
    }

    const allBoardMatches: PublicLiveScoreboardMatch[] = [
      ...combinedLive.map(({ match }) => match),
      ...upNext,
      ...recentResults,
    ]

    const eventMap = new Map<string, string>()
    for (const match of allBoardMatches) {
      const key = eventKeyOf(match)
      if (!eventMap.has(key)) eventMap.set(key, eventLabelOf(match))
    }
    const eventOptions = Array.from(eventMap.entries()).map(([key, label]) => ({ key, label }))
    const activeEvent = activeEventRaw
    if (activeEvent && !eventMap.has(activeEvent)) {
      eventOptions.push({ key: activeEvent, label: 'Selected event' })
    }

    const matchesInEvent = activeEvent
      ? allBoardMatches.filter((match) => eventKeyOf(match) === activeEvent)
      : allBoardMatches

    const divisionEntries = new Map<string, PublicLiveScoreboardMatch>()
    for (const match of matchesInEvent) {
      const key = divisionKeyOf(match)
      if (!divisionEntries.has(key)) divisionEntries.set(key, match)
    }
    const shortLabelCounts = new Map<string, number>()
    if (!activeEvent) {
      for (const match of divisionEntries.values()) {
        const shortLabel = divisionShortLabelOf(match)
        shortLabelCounts.set(shortLabel, (shortLabelCounts.get(shortLabel) ?? 0) + 1)
      }
    }
    const divisionOptions = Array.from(divisionEntries.entries()).map(([key, match]) => {
      const shortLabel = divisionShortLabelOf(match)
      const hasCollision = !activeEvent && (shortLabelCounts.get(shortLabel) ?? 0) > 1
      const eventLabel = eventLabelOf(match)
      return {
        key,
        label: hasCollision && eventLabel !== shortLabel ? `${eventLabel} · ${shortLabel}` : shortLabel,
      }
    })

    const matchedByLabel = activeDivisionRaw && !divisionEntries.has(activeDivisionRaw)
      ? Array.from(divisionEntries.entries()).find(([, match]) => divisionShortLabelOf(match) === activeDivisionRaw)?.[0]
      : undefined
    const activeDivision = matchedByLabel ?? activeDivisionRaw
    if (activeDivision && !divisionEntries.has(activeDivision)) {
      divisionOptions.push({ key: activeDivision, label: 'Selected division' })
    }

    const totalDistinctDivisions = new Set(allBoardMatches.map(divisionKeyOf)).size
    const showEventFilter = Boolean(activeEvent) || (eventOptions.length > 1 && totalDistinctDivisions > eventOptions.length)
    const showDivisionFilter = Boolean(activeDivision) || divisionOptions.length > 1

    const matchesWallFilter = (match: PublicLiveScoreboardMatch) => {
      if (activeEvent && eventKeyOf(match) !== activeEvent) return false
      if (activeDivision && divisionKeyOf(match) !== activeDivision) return false
      return true
    }

    const visibleLive = combinedLive.filter(({ match }) => matchesWallFilter(match))
    const filteredUpNext = upNext.filter(matchesWallFilter)
    const filteredRecentResults = recentResults.filter(matchesWallFilter)

    const selectedEventLabel = activeEvent
      ? eventOptions.find((e) => e.key === activeEvent)?.label ?? null
      : null
    const selectedDivisionLabel = activeDivision
      ? divisionOptions.find((d) => d.key === activeDivision)?.label ?? null
      : null

    const multiEventVisible = !activeEvent && new Set(
      [...visibleLive.map(({ match }) => match), ...filteredUpNext, ...filteredRecentResults].map(eventKeyOf),
    ).size > 1

    const showLocationFilter = Boolean(onWallVenueChange) && ((venues?.length ?? 0) > 1 || Boolean(wallVenueId))
    const selectedVenueLabel = wallVenueId ? (venueNameById.get(wallVenueId) ?? 'Selected location') : null

    const stages = Array.from(new Set(visibleLive.map(({ match }) => stageEyebrow(match.stage)).filter(Boolean)))
    const baseEyebrow = selectedEventLabel && selectedDivisionLabel
      ? selectedEventLabel
      : stages.length === 1
        ? stages[0]
        : visibleLive[0]?.match.event_title ?? 'Live tournament'
    const eyebrow = selectedVenueLabel && selectedVenueLabel !== baseEyebrow && selectedVenueLabel !== (club?.name ?? board?.club?.name)
      ? `${selectedVenueLabel} · ${baseEyebrow}`
      : baseEyebrow
    const wallTitle = selectedDivisionLabel
      || selectedEventLabel
      || (divisionOptions.length === 1 ? divisionOptions[0].label : 'Live courts')

    const wallMatches = visibleLive.map(({ match, featured: isFeatured }) =>
      toBigScreenMatch(match, isFeatured, multiEventVisible, venueNameOf(match)),
    )
    const wallRecentResults = filteredRecentResults
      .map((match) => toBigScreenWinner(match, multiEventVisible, venueNameOf(match)))
      .filter((item): item is BigScreenWinnerAnnouncement => Boolean(item))
    const wallUpNext: BigScreenUpNextItem[] = filteredUpNext.map((m) => ({
      id: m.id,
      meta: [m.court_name, venueNameOf(m), cardDivisionLabel(m, multiEventVisible), m.round_label].filter(Boolean).join(' · '),
      label: `${teamDisplay(m.team_a_players, m.team_a_name)} vs ${teamDisplay(m.team_b_players, m.team_b_name)}`,
    }))

    const filterSelectClass = `min-h-12 rounded-xl border px-3 text-body font-semibold ${
      wallTheme === 'day'
        ? 'border-slate-300 bg-white text-[#0b2a5b]'
        : 'border-[#334155] bg-[#0f172a] text-white'
    }`

    const emptyFilterParts = [selectedDivisionLabel ?? selectedEventLabel, selectedVenueLabel].filter(Boolean)
    const filteredEmptyTitle = visibleLive.length === 0 && emptyFilterParts.length > 0
      ? `No live matches for ${emptyFilterParts.join(' · ')} right now`
      : undefined

    const resolvedClubName = club?.name ?? board?.club?.name ?? 'bRineLy'
    const resolvedClubLogo = club?.logo_url ?? board?.club?.logo_url ?? null

    if (loading && !board) {
      return (
        <BigScreenCourtWall
          clubName={resolvedClubName}
          clubLogoUrl={resolvedClubLogo}
          eyebrow="Live tournament"
          title="Loading live courts…"
          clockText={clockText}
          matches={[]}
          emptyTitle="Loading live scores…"
          emptySubtitle="Getting the latest court scores now."
          theme={wallTheme}
          onThemeChange={onWallThemeChange}
          resultsReady={false}
          onExit={() => onLayoutChange?.('standard')}
        />
      )
    }

    if (error && !board) {
      return (
        <BigScreenCourtWall
          clubName={resolvedClubName}
          clubLogoUrl={resolvedClubLogo}
          eyebrow="Live tournament"
          title="Live courts"
          clockText={clockText}
          matches={[]}
          emptyTitle={error}
          emptySubtitle="Check the connection and try again."
          theme={wallTheme}
          onThemeChange={onWallThemeChange}
          resultsReady={false}
          extraSection={onRetry ? (
            <div className="flex justify-center">
              <button type="button" onClick={onRetry} className="btn-secondary min-h-12">
                Try again
              </button>
            </div>
          ) : undefined}
          onExit={() => onLayoutChange?.('standard')}
        />
      )
    }

    return (
      <BigScreenCourtWall
        clubName={resolvedClubName}
        clubLogoUrl={resolvedClubLogo}
        eyebrow={eyebrow}
        title={wallTitle}
        clockText={clockText}
        matches={wallMatches}
        upNextLabel="Up next"
        upNextItems={wallUpNext}
        recentResults={wallRecentResults}
        resultsReady={Boolean(board)}
        resultsScopeKey={`${wallVenueId ?? ''}|${activeEvent}|${activeDivision}`}
        emptyTitle={filteredEmptyTitle}
        theme={wallTheme}
        onThemeChange={onWallThemeChange}
        headerControls={showLocationFilter || showEventFilter || showDivisionFilter ? (
          <div className="flex flex-wrap items-center gap-2">
            {showLocationFilter ? (
              <div>
                <label className="sr-only" htmlFor="big-screen-location">Location filter</label>
                <select
                  id="big-screen-location"
                  aria-label="Location filter"
                  className={filterSelectClass}
                  value={wallVenueId ?? ''}
                  onChange={(event) => onWallVenueChange?.(event.target.value)}
                >
                  <option value="">All locations</option>
                  {(venues ?? []).map((venue) => (
                    <option key={venue.id} value={venue.id}>{venue.name}</option>
                  ))}
                  {wallVenueId && !venueNameById.has(wallVenueId) ? (
                    <option value={wallVenueId}>Selected location</option>
                  ) : null}
                </select>
              </div>
            ) : null}
            {showEventFilter ? (
              <div>
                <label className="sr-only" htmlFor="big-screen-event">Event filter</label>
                <select
                  id="big-screen-event"
                  aria-label="Event filter"
                  className={filterSelectClass}
                  value={activeEvent}
                  onChange={(event) => setEventFilter(event.target.value)}
                >
                  <option value="">All events</option>
                  {eventOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>{opt.label}</option>
                  ))}
                </select>
              </div>
            ) : null}
            {showDivisionFilter ? (
              <div>
                <label className="sr-only" htmlFor="big-screen-division">Division filter</label>
                <select
                  id="big-screen-division"
                  aria-label="Division filter"
                  className={filterSelectClass}
                  value={activeDivision}
                  onChange={(event) => setDivisionFilter(event.target.value)}
                >
                  <option value="">All divisions</option>
                  {divisionOptions.map((div) => (
                    <option key={div.key} value={div.key}>{div.label}</option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>
        ) : undefined}
        onExit={() => onLayoutChange?.('standard')}
      />
    )
  }

  if (loading && !board) {
    return (
      <div className="space-y-4">
        {layoutToggle}
        <section
          className="rounded-2xl border border-slate-800 bg-slate-900 p-6 text-slate-200 space-y-3"
          aria-label="Loading live scoreboard"
        >
          <div className="h-6 w-48 rounded bg-slate-800" />
          <div className="h-24 w-full rounded-xl bg-slate-800" />
        </section>
      </div>
    )
  }

  if (error && !board) {
    return (
      <div className="space-y-4">
        {layoutToggle}
        <section
          role="alert"
          className="rounded-2xl border border-red-500/40 bg-slate-900 p-6 text-center text-white space-y-3"
        >
          <p className="text-title font-bold">{error}</p>
          {onRetry ? (
            <button type="button" onClick={onRetry} className="btn-secondary">
              Try again
            </button>
          ) : null}
        </section>
      </div>
    )
  }

  return (
    <div className="space-y-6" aria-label="Live scoreboard TV grid">
      {layoutToggle}
      {featured ? (
        <section
          aria-label="Featured live match"
          className="rounded-3xl border-2 border-emerald-400/70 bg-slate-900 p-5 sm:p-6 text-white space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="pill bg-emerald-400 text-emerald-950 font-extrabold inline-flex items-center gap-1">
                <Star size={14} aria-hidden />
                FEATURED LIVE
              </span>
              {featured.court_name ? (
                <span className="pill bg-slate-800 text-white font-bold">{featured.court_name}</span>
              ) : null}
              {venueNameOf(featured) ? (
                <span className="pill bg-slate-800/80 text-sky-200 font-semibold inline-flex items-center gap-1">
                  <MapPin size={12} aria-hidden />
                  {venueNameOf(featured)}
                </span>
              ) : null}
              <span className="text-subtitle font-semibold text-slate-200">
                {featured.division_label ?? featured.tournament_title} · {featured.round_label}
              </span>
            </div>
            <span className="pill bg-slate-800 text-slate-200 font-semibold">
              {scoringRuleLabel(featured)}
              {featured.match_format === 'best_of_3' ? ` · Set ${featured.live_set_number}` : ''}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="flex items-center justify-between gap-4 rounded-2xl bg-slate-950/80 p-4 border border-slate-800">
              <p className="min-w-0 flex-1 text-title sm:text-heading-2 font-extrabold text-white break-words">
                {teamDisplay(featured.team_a_players, featured.team_a_name)}
              </p>
              <div className="flex shrink-0 flex-col items-center gap-1.5 min-w-16">
                <span className="text-5xl sm:text-7xl font-black tabular-nums leading-none text-white">
                  {featured.live_score_a}
                </span>
                {renderServerBadge(featured, 'a', true)}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-2xl bg-slate-950/80 p-4 border border-slate-800">
              <p className="min-w-0 flex-1 text-title sm:text-heading-2 font-extrabold text-white break-words">
                {teamDisplay(featured.team_b_players, featured.team_b_name)}
              </p>
              <div className="flex shrink-0 flex-col items-center gap-1.5 min-w-16">
                <span className="text-5xl sm:text-7xl font-black tabular-nums leading-none text-white">
                  {featured.live_score_b}
                </span>
                {renderServerBadge(featured, 'b', true)}
              </div>
            </div>
          </div>

          {featured.match_format === 'best_of_3' || featured.live_completed_sets.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-subtitle text-slate-200 tabular-nums">
              <span className="font-bold">Sets: {featured.live_sets_a}–{featured.live_sets_b}</span>
              {featured.live_completed_sets.map((s, idx) => (
                <span key={idx} className="rounded-lg bg-slate-800 px-2.5 py-1 text-body font-semibold">
                  Set {idx + 1}: {s.a}–{s.b}
                </span>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {liveMatches.length === 0 ? (
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center text-slate-200 space-y-1.5">
          <p className="text-title font-bold text-white">No live matches on court right now</p>
          <p className="text-body text-slate-300">
            Scores appear here automatically as soon as a scorer starts a match.
          </p>
        </section>
      ) : secondaryLive.length > 0 ? (
        <section aria-label="Live courts" className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {secondaryLive.map((m) => (
            <LiveCourtCard key={m.id} match={m} locationLabel={venueNameOf(m)} />
          ))}
        </section>
      ) : null}

      {upNext.length > 0 || recentResults.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {upNext.length > 0 ? (
            <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3 text-white">
              <h2 className="text-subtitle font-bold text-white">Up next</h2>
              <ul className="divide-y divide-slate-800">
                {upNext.map((m) => (
                  <li key={m.id} className="py-2.5 space-y-0.5">
                    <p className="text-caption font-semibold text-slate-300">
                      {m.division_label ?? m.tournament_title} · {m.round_label}
                      {m.court_name ? ` · ${m.court_name}` : ''}
                    </p>
                    <p className="text-body font-semibold text-white">
                      {teamDisplay(m.team_a_players, m.team_a_name)} vs {teamDisplay(m.team_b_players, m.team_b_name)}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {recentResults.length > 0 ? (
            <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3 text-white">
              <h2 className="text-subtitle font-bold text-white inline-flex items-center gap-2">
                <Trophy size={16} className="text-amber-400" aria-hidden />
                Recent results
              </h2>
              <ul className="divide-y divide-slate-800">
                {recentResults.map((m) => {
                  const scoreLine = m.set_scores && m.set_scores.length > 0
                    ? m.set_scores.map((s) => `${s.a}–${s.b}`).join(', ')
                    : m.score_a != null && m.score_b != null
                      ? `${m.score_a}–${m.score_b}`
                      : m.is_walkover
                        ? 'Walkover'
                        : 'Done'
                  return (
                    <li key={m.id} className="py-2.5 space-y-0.5">
                      <p className="text-caption font-semibold text-slate-300">
                        {m.division_label ?? m.tournament_title} · {m.round_label}
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-body font-semibold text-white">
                          <span className={m.winner_side === 'a' ? 'text-emerald-400' : ''}>
                            {teamDisplay(m.team_a_players, m.team_a_name)}
                          </span>
                          {' vs '}
                          <span className={m.winner_side === 'b' ? 'text-emerald-400' : ''}>
                            {teamDisplay(m.team_b_players, m.team_b_name)}
                          </span>
                        </p>
                        <span className="pill bg-slate-800 text-slate-100 font-bold tabular-nums shrink-0">
                          {scoreLine}
                        </span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
