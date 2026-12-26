import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ChevronLeft, Radio, Trophy } from 'lucide-react'
import { PublicFrame } from '../components/PublicFrame'
import { LoadingBlock } from '../components/Shell'
import { api } from '../lib/api'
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
  const [snap, setSnap] = useState<RallySnapshot | null | undefined>(undefined)
  const [dark, setDark] = useState(false)
  const [error, setError] = useState<string | null>(null)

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

  return (
    <PublicFrame
      title={snap?.open_play_title ?? 'Live Rally board'}
      subtitle={snap?.club?.name ?? 'Courts and standings'}
      back={back}
    >
      <div className="flex justify-end">
        <button type="button" className="btn-secondary min-h-12" onClick={() => setDark((d) => !d)}>
          {dark ? 'Light view' : 'TV dark view'}
        </button>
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
                {playing.map((m) => (
                  <article key={m.id} className={`rounded-2xl border p-4 space-y-2 ${dark ? 'border-emerald-500/40 bg-slate-900 text-white' : 'border-line bg-white text-ink'}`}>
                    <div className="flex items-center justify-between">
                      <span className="pill pill-ok">{m.court_name}</span>
                      <span className={`text-body ${dark ? 'text-slate-300' : 'text-muted'}`}>Round {m.round_number}</span>
                    </div>
                    <p className="text-subtitle font-bold">{teamLabel(m.team_a_player_ids, playerMap)}</p>
                    <p className={`text-body font-semibold ${dark ? 'text-slate-400' : 'text-muted'}`}>vs</p>
                    <p className="text-subtitle font-bold">{teamLabel(m.team_b_player_ids, playerMap)}</p>
                  </article>
                ))}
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

          <section className={`rounded-2xl border p-4 space-y-2 ${dark ? 'border-slate-800 bg-slate-900' : 'border-line bg-white'}`} aria-labelledby="watch-standings-heading">
            <h2 id="watch-standings-heading" className="flex items-center gap-2 text-subtitle font-bold">
              <Trophy size={18} className="text-amber-500" aria-hidden /> Standings
            </h2>
            <ul className={`divide-y ${dark ? 'divide-slate-800' : 'divide-line'}`}>
              {snap.players.map((p, idx) => (
                <li key={p.id} className="flex items-center justify-between gap-2 py-2 text-body">
                  <span className="font-semibold">
                    <span className="mr-2 tabular-nums">#{idx + 1}</span>
                    {p.public_display_name}
                  </span>
                  <span className="tabular-nums font-bold">
                    {p.wins}W–{p.losses}L · {p.score_diff > 0 ? `+${p.score_diff}` : p.score_diff}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </PublicFrame>
  )
}
