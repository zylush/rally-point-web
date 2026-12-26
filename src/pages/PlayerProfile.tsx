import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Award, Flame, Trophy } from 'lucide-react'
import { MemberAvatar } from '../components/MemberIdentity'
import { PublicFrame } from '../components/PublicFrame'
import { LoadingBlock } from '../components/Shell'
import { api } from '../lib/api'
import type { PublicPlayerProfile } from '../types'
import { fmtDate } from '../types'

/**
 * Public player profile card respecting all player privacy toggles
 * (display name visibility, season rating visibility, match history visibility).
 */
export function PlayerProfilePage() {
  const { userId = '' } = useParams()
  const [profile, setProfile] = useState<PublicPlayerProfile | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setProfile(undefined)
    setError(null)
    api.getPublicPlayerProfile(userId)
      .then((res) => { if (active) setProfile(res) })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : 'Could not load player profile.') })
    return () => { active = false }
  }, [userId])

  if (profile === undefined && !error) {
    return (
      <PublicFrame title="Player profile">
        <LoadingBlock label="Loading player profile…" />
      </PublicFrame>
    )
  }

  if (error || !profile) {
    return (
      <PublicFrame title="Player not found">
        <p className="card p-4 text-body text-muted">{error ?? 'This player profile is not available.'}</p>
      </PublicFrame>
    )
  }

  const season = profile.stats.current_season

  return (
    <PublicFrame title={profile.display_name} subtitle="Rally Point player profile">
      <section className="card p-4 space-y-3">
        <div className="flex items-center gap-4">
          <MemberAvatar
            name={profile.is_anonymous ? '?' : profile.display_name}
            photoUrl={profile.is_anonymous ? null : profile.photo_url}
            size="lg"
            shape="circle"
          />
          <div className="min-w-0 space-y-1">
            <p className="text-title font-bold text-ink">{profile.display_name}</p>
            <div className="flex flex-wrap gap-1.5">
              {profile.self_skill_level ? (
                <span className="pill bg-slate-100 text-ink capitalize">{profile.self_skill_level}</span>
              ) : null}
              {profile.skill_rating_label ? (
                <span className="pill pill-brand">{profile.skill_rating_label}</span>
              ) : null}
            </div>
            {profile.bio ? <p className="text-body text-muted">{profile.bio}</p> : null}
          </div>
        </div>
      </section>

      {profile.show_rating_publicly && season ? (
        <section className="card p-4 space-y-3" aria-labelledby="public-season-rating-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="public-season-rating-heading" className="flex items-center gap-2 text-subtitle font-bold text-ink">
              <Trophy size={18} className="text-amber-600" aria-hidden />
              Season {season.season_key}
            </h2>
            <span className={`pill ${season.is_rated ? 'pill-ok' : 'pill-warn'}`}>
              {season.is_rated ? `Rated · ${Math.round(season.rating)}` : `Provisional (${season.games_played}/10)`}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-body">
            <div className="rounded-xl border border-line bg-slate-50/70 p-3">
              <p className="text-muted">Record</p>
              <p className="text-title font-bold tabular-nums">{season.wins}W–{season.losses}L</p>
            </div>
            <div className="rounded-xl border border-line bg-slate-50/70 p-3">
              <p className="text-muted">Games</p>
              <p className="text-title font-bold tabular-nums">{season.games_played}</p>
            </div>
            <div className="rounded-xl border border-line bg-slate-50/70 p-3">
              <p className="text-muted flex items-center gap-1"><Flame size={14} aria-hidden /> Win streak</p>
              <p className="text-title font-bold tabular-nums">{season.current_win_streak}</p>
            </div>
            <div className="rounded-xl border border-line bg-slate-50/70 p-3">
              <p className="text-muted">Weekly streak</p>
              <p className="text-title font-bold tabular-nums">{season.weekly_play_streak} wk</p>
            </div>
          </div>
        </section>
      ) : (
        <p className="card p-4 text-body text-muted">This player keeps their season rating private.</p>
      )}

      {profile.stats.badges.length > 0 ? (
        <section className="card p-4 space-y-2" aria-labelledby="public-badges-heading">
          <h2 id="public-badges-heading" className="flex items-center gap-2 text-subtitle font-bold text-ink">
            <Award size={18} className="text-brand-700" aria-hidden /> Badges
          </h2>
          <div className="flex flex-wrap gap-2">
            {profile.stats.badges.map((b) => (
              <span key={b.badge_code} className="pill pill-brand" title={b.description}>
                {b.label}
              </span>
            ))}
          </div>
        </section>
      ) : null}

      {profile.show_match_history_publicly && profile.stats.recent_matches.length > 0 ? (
        <section className="card p-4 space-y-2" aria-labelledby="public-matches-heading">
          <h2 id="public-matches-heading" className="text-subtitle font-bold text-ink">Recent games</h2>
          <ul className="divide-y divide-line">
            {profile.stats.recent_matches.map((m) => (
              <li key={m.match_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-body">
                <div>
                  <p className="font-semibold text-ink">{m.event_title}</p>
                  <p className="text-muted">{m.club_name} · {fmtDate(m.played_at)}</p>
                </div>
                <span className={`pill ${m.won ? 'pill-ok' : 'bg-slate-200 text-slate-800'}`}>
                  {m.won ? 'Win' : 'Loss'} · {m.score_a ?? 0}–{m.score_b ?? 0}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </PublicFrame>
  )
}
