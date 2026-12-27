import { Radio, Star, Trophy } from 'lucide-react'
import type {
  LeaderboardPlayerSummary,
  MatchSide,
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

function LiveCourtCard({ match }: { match: PublicLiveScoreboardMatch }) {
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
}: {
  board: PublicClubLiveScoreboard | null
  loading?: boolean
  error?: string | null
  onRetry?: () => void
}) {
  if (loading && !board) {
    return (
      <section
        className="rounded-2xl border border-slate-800 bg-slate-900 p-6 text-slate-200 space-y-3"
        aria-label="Loading live scoreboard"
      >
        <div className="h-6 w-48 rounded bg-slate-800" />
        <div className="h-24 w-full rounded-xl bg-slate-800" />
      </section>
    )
  }

  if (error && !board) {
    return (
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
    )
  }

  const featured = board?.featured_match ?? null
  const liveMatches = board?.live_matches ?? []
  const secondaryLive = featured
    ? liveMatches.filter((m) => m.id !== featured.id)
    : liveMatches
  const upNext = board?.up_next ?? []
  const recentResults = board?.recent_results ?? []

  return (
    <div className="space-y-6" aria-label="Live scoreboard TV grid">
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
            <LiveCourtCard key={m.id} match={m} />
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
