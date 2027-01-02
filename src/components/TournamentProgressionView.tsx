import { useMemo } from 'react'
import { ArrowRight, CheckCircle2, Clock, Flame, Trophy } from 'lucide-react'
import type { LeaderboardPlayerSummary, TournamentDetail, TournamentMatch } from '../types'

function displaySide(players: LeaderboardPlayerSummary[], teamName?: string | null): string {
  if (teamName && teamName.trim()) return teamName.trim()
  if (players.length > 0) {
    return players.map((p) => p.nickname?.trim() || p.full_name).join(' & ')
  }
  return 'TBD'
}

function stageOrder(stage?: string): number {
  switch (stage) {
    case 'pool': return 1
    case 'round_robin': return 1
    case 'swiss': return 1
    case 'winners': return 1
    case 'losers': return 2
    case 'main': return 2
    case 'third_place': return 3
    case 'grand_finals': return 3
    case 'grand_finals_reset': return 4
    case 'queue': return 1
    case 'kotc': return 1
    default: return 5
  }
}

function stageDisplayName(stage?: string): string {
  switch (stage) {
    case 'pool': return 'Pool play'
    case 'winners': return 'Winners bracket'
    case 'losers': return 'Losers bracket'
    case 'main': return 'Knockout bracket'
    case 'third_place': return '3rd-place Bronze'
    case 'grand_finals': return 'Grand Finals'
    case 'grand_finals_reset': return 'Grand Finals Reset'
    case 'round_robin': return 'Round robin'
    case 'swiss': return 'Swiss rounds'
    case 'queue': return 'Queue mixer'
    case 'kotc': return 'King of the Court'
    default: return 'Bracket'
  }
}

function matchScoreSummary(m: TournamentMatch): string | null {
  if (m.status === 'bye') return 'BYE'
  if (m.is_walkover) return 'Walkover'
  if (m.set_scores && m.set_scores.length > 0) {
    return m.set_scores.map((s) => `${s.a}–${s.b}`).join(', ')
  }
  if (m.score_a != null && m.score_b != null) {
    return `${m.score_a}–${m.score_b}`
  }
  return null
}

interface ProgressionRoundGroup {
  key: string
  stage: string
  stageName: string
  roundNumber: number
  label: string
  matches: TournamentMatch[]
  completedCount: number
  totalCount: number
  advancers: { id: string; name: string; score: string | null; isBye: boolean }[]
}

export function TournamentProgressionView({
  detail,
  dark = false,
}: {
  detail: TournamentDetail
  dark?: boolean
}) {
  const { tournament } = detail

  const visibleMatches = useMemo(
    () => detail.matches.filter((m) => m.status !== 'voided'),
    [detail.matches],
  )

  const playingMatches = useMemo(
    () => visibleMatches.filter((m) => m.status === 'playing'),
    [visibleMatches],
  )

  const nextMatches = useMemo(
    () =>
      visibleMatches
        .filter((m) => m.status === 'ready')
        .slice()
        .sort((a, b) => stageOrder(a.stage) - stageOrder(b.stage) || a.round_number - b.round_number || a.match_order - b.match_order),
    [visibleMatches],
  )

  const roundGroups = useMemo<ProgressionRoundGroup[]>(() => {
    const map = new Map<string, TournamentMatch[]>()
    for (const m of visibleMatches) {
      const st = m.stage ?? 'main'
      const key = `${st}:${m.round_number}`
      const list = map.get(key) ?? []
      list.push(m)
      map.set(key, list)
    }

    return [...map.entries()]
      .map(([key, list]) => {
        const sorted = list.slice().sort((a, b) => a.match_order - b.match_order)
        const stage = sorted[0]?.stage ?? 'main'
        const roundNumber = sorted[0]?.round_number ?? 1
        const label = sorted[0]?.round_label ?? `Round ${roundNumber}`
        const completedCount = sorted.filter((m) => m.status === 'completed' || m.status === 'bye').length
        const advancers = sorted
          .filter((m) => m.status === 'completed' || m.status === 'bye')
          .map((m) => {
            const isBye = m.status === 'bye'
            const winnerName = isBye
              ? displaySide(m.team_a_players, m.team_a_name)
              : m.winner_side === 'b'
                ? displaySide(m.team_b_players, m.team_b_name)
                : displaySide(m.team_a_players, m.team_a_name)
            return {
              id: m.id,
              name: winnerName,
              score: matchScoreSummary(m),
              isBye,
            }
          })

        return {
          key,
          stage,
          stageName: stageDisplayName(stage),
          roundNumber,
          label,
          matches: sorted,
          completedCount,
          totalCount: sorted.length,
          advancers,
        }
      })
      .sort((a, b) => stageOrder(a.stage) - stageOrder(b.stage) || a.roundNumber - b.roundNumber)
  }, [visibleMatches])

  const pipelineSteps = useMemo(() => {
    const poolMatches = visibleMatches.filter((m) => m.stage === 'pool')
    const knockoutMatches = visibleMatches.filter((m) => m.stage === 'main' || m.stage === 'third_place')
    const poolDone = poolMatches.length > 0 && poolMatches.every((m) => m.status === 'completed' || m.status === 'bye')
    const koDone = knockoutMatches.length > 0 && knockoutMatches.every((m) => m.status === 'completed' || m.status === 'bye')

    if (tournament.format === 'pools_knockout') {
      return [
        {
          label: 'Setup',
          state: tournament.status === 'setup' ? 'active' : 'done',
          meta: `${tournament.team_count || tournament.player_count} seeded`,
        },
        {
          label: 'Pool play',
          state: tournament.status === 'setup' ? 'upcoming' : poolDone ? 'done' : 'active',
          meta: poolMatches.length > 0
            ? `${poolMatches.filter((m) => m.status === 'completed').length}/${poolMatches.length}`
            : 'Pending',
        },
        {
          label: 'Knockout',
          state: knockoutMatches.length === 0 ? 'upcoming' : koDone || tournament.status === 'completed' ? 'done' : 'active',
          meta: knockoutMatches.length > 0
            ? `${knockoutMatches.filter((m) => m.status === 'completed').length}/${knockoutMatches.filter((m) => m.status !== 'bye').length}`
            : poolDone ? 'Ready to advance' : 'After pools',
        },
        {
          label: 'Champion',
          state: tournament.status === 'completed' ? 'done' : 'upcoming',
          meta: tournament.champion_label ?? 'TBD',
        },
      ]
    }

    return [
      {
        label: 'Setup',
        state: tournament.status === 'setup' ? 'active' : 'done',
        meta: `${tournament.team_count || tournament.player_count} entered`,
      },
      {
        label: 'Live rounds',
        state: tournament.status === 'setup' ? 'upcoming' : tournament.status === 'completed' ? 'done' : 'active',
        meta: `${tournament.completed_matches}/${tournament.total_matches} matches`,
      },
      {
        label: 'Champion',
        state: tournament.status === 'completed' ? 'done' : 'upcoming',
        meta: tournament.champion_label ?? 'TBD',
      },
    ]
  }, [tournament, visibleMatches])

  const cardClass = dark
    ? 'rounded-2xl border border-slate-800 bg-slate-900 text-white p-4'
    : 'card p-4'
  const mutedClass = dark ? 'text-slate-400' : 'text-muted'

  return (
    <div className="space-y-4" aria-label="Tournament progression">
      {/* Stage pipeline */}
      <section className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
          <h2 className="text-subtitle font-bold">Stage progression</h2>
          {tournament.category_name ? (
            <span className="pill bg-brand-50 text-brand-800">
              {tournament.category_name}
              {tournament.division_label ? ` · ${tournament.division_label}` : ''}
            </span>
          ) : null}
        </div>
        <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-4">
          {pipelineSteps.map((step, idx) => (
            <li
              key={step.label}
              className={`rounded-xl border p-3 flex items-start gap-2.5 ${
                step.state === 'done'
                  ? dark
                    ? 'border-emerald-700/60 bg-emerald-950/40'
                    : 'border-emerald-200 bg-emerald-50/70'
                  : step.state === 'active'
                    ? dark
                      ? 'border-brand-500 bg-brand-950/40'
                      : 'border-brand-500 bg-brand-50/70'
                    : dark
                      ? 'border-slate-800 bg-slate-950/40'
                      : 'border-line bg-slate-50/70'
              }`}
            >
              <span
                className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-caption font-bold ${
                  step.state === 'done'
                    ? 'bg-emerald-600 text-white'
                    : step.state === 'active'
                      ? 'bg-brand-700 text-white'
                      : dark
                        ? 'bg-slate-800 text-slate-400'
                        : 'bg-slate-200 text-slate-600'
                }`}
              >
                {step.state === 'done' ? <CheckCircle2 size={14} aria-hidden /> : idx + 1}
              </span>
              <div className="min-w-0">
                <p className="text-body font-semibold">{step.label}</p>
                <p className={`text-caption truncate ${mutedClass}`}>{step.meta}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* Champion spotlight */}
      {tournament.status === 'completed' && tournament.champion_label ? (
        <section
          aria-label="Division champion"
          className="rounded-2xl border border-amber-300 bg-amber-50 text-amber-950 p-4 flex items-center gap-3"
        >
          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-200 text-amber-900">
            <Trophy size={22} aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="text-caption font-semibold uppercase tracking-wide text-amber-800">Champion</p>
            <p className="text-title font-bold truncate">{tournament.champion_label}</p>
          </div>
        </section>
      ) : null}

      {/* Current & Next matches */}
      {(playingMatches.length > 0 || nextMatches.length > 0) ? (
        <section className={`${cardClass} space-y-3`}>
          <h2 className="text-subtitle font-bold">Current &amp; next matches</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="space-y-2">
              <p className="flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wide text-emerald-700">
                <Flame size={14} aria-hidden />
                On court now ({playingMatches.length})
              </p>
              {playingMatches.length === 0 ? (
                <p className={`text-body ${mutedClass}`}>No match currently on court.</p>
              ) : (
                playingMatches.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-xl border p-2.5 ${dark ? 'border-emerald-700/50 bg-slate-950' : 'border-emerald-200 bg-emerald-50/50'}`}
                  >
                    <p className={`text-caption font-semibold ${mutedClass}`}>
                      {m.round_label}
                      {m.pool_label ? ` · Pool ${m.pool_label}` : ''}
                      {m.court_name ? ` · ${m.court_name}` : ''}
                    </p>
                    <p className="text-body font-semibold">
                      {displaySide(m.team_a_players, m.team_a_name)} vs {displaySide(m.team_b_players, m.team_b_name)}
                    </p>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2">
              <p className="flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wide text-brand-700">
                <Clock size={14} aria-hidden />
                Up next ({nextMatches.length})
              </p>
              {nextMatches.length === 0 ? (
                <p className={`text-body ${mutedClass}`}>No ready matches waiting.</p>
              ) : (
                nextMatches.slice(0, 4).map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-xl border p-2.5 ${dark ? 'border-slate-800 bg-slate-950' : 'border-line bg-slate-50/60'}`}
                  >
                    <p className={`text-caption font-semibold ${mutedClass}`}>
                      {m.round_label}
                      {m.pool_label ? ` · Pool ${m.pool_label}` : ''}
                      {m.court_name ? ` · ${m.court_name}` : ''}
                    </p>
                    <p className="text-body font-semibold">
                      {displaySide(m.team_a_players, m.team_a_name)} vs {displaySide(m.team_b_players, m.team_b_name)}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      ) : null}

      {/* Round-by-round progression */}
      <section className="space-y-2.5">
        <h2 className={`text-subtitle font-bold px-1 ${dark ? 'text-white' : 'text-ink'}`}>
          Round-by-round progression
        </h2>
        {roundGroups.length === 0 ? (
          <div className={cardClass}>
            <p className={`text-body ${mutedClass}`}>
              {tournament.status === 'setup'
                ? 'Progression will appear once the bracket draw starts.'
                : 'No rounds recorded yet.'}
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {roundGroups.map((group) => {
              const allDone = group.completedCount === group.totalCount && group.totalCount > 0
              const inProgress = group.matches.some((m) => m.status === 'playing' || m.status === 'ready')
                || (group.completedCount > 0 && !allDone)
              const statusLabel = allDone ? 'Completed' : inProgress ? 'In progress' : 'Upcoming'
              const statusClass = allDone ? 'pill-ok' : inProgress ? 'pill-brand' : 'bg-slate-200 text-slate-700'

              return (
                <article key={group.key} className={`${cardClass} space-y-2.5`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className={`text-caption font-semibold uppercase tracking-wide ${mutedClass}`}>
                        {group.stageName}
                      </p>
                      <h3 className="text-subtitle font-bold">{group.label}</h3>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`text-caption ${mutedClass}`}>
                        {group.completedCount}/{group.totalCount} decided
                      </span>
                      <span className={`pill ${statusClass}`}>{statusLabel}</span>
                    </div>
                  </div>

                  {group.advancers.length > 0 ? (
                    <div className="space-y-1.5">
                      <p className={`text-caption font-semibold ${mutedClass}`}>Advanced / winners</p>
                      <div className="flex flex-wrap gap-1.5">
                        {group.advancers.map((adv) => (
                          <span
                            key={adv.id}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-caption font-semibold ${
                              dark
                                ? 'border-emerald-700/60 bg-emerald-950/50 text-emerald-200'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-900'
                            }`}
                          >
                            <ArrowRight size={12} aria-hidden />
                            {adv.name}
                            {adv.score ? <span className="font-normal opacity-80">({adv.score})</span> : null}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className={`text-caption ${mutedClass}`}>Waiting for matches in this round to finish.</p>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
