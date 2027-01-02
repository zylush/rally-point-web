import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Eye, EyeOff } from 'lucide-react'
import { LoadingBlock } from '../components/Shell'
import { OpenPlayManage } from './OpenPlay'
import { api } from '../lib/api'
import { DEFAULT_CLUB_SLUG } from '../lib/tenant'
import type { OpenPlaySession, PlatformClub } from '../types'
import { fmtDateTimeRange } from '../types'

/**
 * The Brinely superadmin manages any club's Open Play sessions and moderates
 * player-hosted community Open Plays (hide / unhide with reason).
 */
export function SuperadminOpenPlay() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [tab, setTab] = useState<'clubs' | 'hosted'>('clubs')
  const [clubs, setClubs] = useState<PlatformClub[] | null>(null)
  const [hosted, setHosted] = useState<OpenPlaySession[] | null>(null)
  const [hideTarget, setHideTarget] = useState<string | null>(null)
  const [hideReason, setHideReason] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const requestedClubId = searchParams.get('club') ?? ''

  useEffect(() => {
    let active = true
    api.platformClubs()
      .then((rows) => {
        if (!active) return
        setClubs(rows)
      })
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Could not load clubs.'))
    return () => { active = false }
  }, [])

  const loadHosted = useCallback(async () => {
    try {
      const rows = await api.platformListPlayerHostedOpenPlays()
      setHosted(rows)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load player-hosted sessions.')
    }
  }, [])

  useEffect(() => {
    if (tab === 'hosted') void loadHosted()
  }, [tab, loadHosted])

  async function setHidden(openPlayId: string, hidden: boolean, reason?: string) {
    setBusyId(openPlayId)
    setError(null)
    try {
      await api.platformSetOpenPlayHidden(openPlayId, hidden, reason)
      setHideTarget(null)
      setHideReason('')
      await loadHosted()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update moderation status.')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-3">
      <div className="segmented" role="tablist" aria-label="Open Play moderation scope">
        <button type="button" role="tab" aria-selected={tab === 'clubs'} aria-pressed={tab === 'clubs'} onClick={() => setTab('clubs')}>
          Club sessions
        </button>
        <button type="button" role="tab" aria-selected={tab === 'hosted'} aria-pressed={tab === 'hosted'} onClick={() => setTab('hosted')}>
          Player-hosted
        </button>
      </div>

      {error ? <p role="alert" className="notice notice-error text-body font-semibold">{error}</p> : null}

      {tab === 'hosted' ? (
        !hosted ? (
          <LoadingBlock label="Loading player-hosted events…" />
        ) : hosted.length === 0 ? (
          <p className="card p-4 text-body text-muted">No player-hosted Open Play sessions yet.</p>
        ) : (
          <div className="space-y-3">
            {hosted.map((op) => (
              <section key={op.id} className="card p-4 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-subtitle font-bold text-ink">{op.title}</h3>
                      <span className="pill pill-brand">Community hosted</span>
                      {op.hidden_by_platform ? <span className="pill pill-warn">Hidden</span> : null}
                    </div>
                    <p className="text-body text-ink">{fmtDateTimeRange(op.start_at, op.end_at)} (PH)</p>
                    <p className="text-caption text-muted">
                      Host: {op.host_display_name ?? 'Player'} · {op.custom_place_name || op.venue_name || 'Location'}
                    </p>
                    {op.hidden_by_platform && op.hidden_reason ? (
                      <p className="text-caption font-semibold text-danger">Reason: {op.hidden_reason}</p>
                    ) : null}
                  </div>
                  {op.hidden_by_platform ? (
                    <button
                      type="button"
                      disabled={busyId === op.id}
                      onClick={() => void setHidden(op.id, false)}
                      className="btn-secondary min-h-12"
                    >
                      <Eye size={16} aria-hidden /> Unhide
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyId === op.id}
                      onClick={() => {
                        setHideTarget(op.id)
                        setHideReason('')
                      }}
                      className="btn-secondary min-h-12"
                    >
                      <EyeOff size={16} aria-hidden /> Hide
                    </button>
                  )}
                </div>

                {hideTarget === op.id ? (
                  <div className="space-y-2 rounded-xl border border-line bg-slate-50/70 p-3">
                    <label className="label" htmlFor={`hide-reason-${op.id}`}>Moderation reason</label>
                    <input
                      id={`hide-reason-${op.id}`}
                      className="input min-h-12"
                      value={hideReason}
                      onChange={(e) => setHideReason(e.target.value)}
                      placeholder="e.g. Spam or duplicate listing"
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyId === op.id}
                        onClick={() => void setHidden(op.id, true, hideReason || 'Hidden by Brinely moderation')}
                        className="btn-primary min-h-12"
                      >
                        Confirm hide
                      </button>
                      <button type="button" onClick={() => setHideTarget(null)} className="btn-secondary min-h-12">
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>
            ))}
          </div>
        )
      ) : !clubs ? (
        <LoadingBlock label="Loading clubs…" />
      ) : clubs.length === 0 ? (
        <p className="card p-4 text-sm text-slate-600">No clubs yet.</p>
      ) : (() => {
        const defaultClub = clubs.find((c) => c.slug === DEFAULT_CLUB_SLUG) ?? clubs[0]
        const clubId = clubs.some((c) => c.club_id === requestedClubId) ? requestedClubId : defaultClub.club_id
        return (
          <>
            <section className="card p-3">
              <label className="label" htmlFor="superadmin-open-play-club">Club</label>
              <select
                id="superadmin-open-play-club"
                className="input sm:max-w-[400px]"
                value={clubId}
                onChange={(e) => {
                  const next = new URLSearchParams(searchParams)
                  next.set('club', e.target.value)
                  setSearchParams(next, { replace: true })
                }}
              >
                {clubs.map((club) => <option key={club.club_id} value={club.club_id}>{club.name}</option>)}
              </select>
            </section>
            {clubId ? (
              <OpenPlayManage
                key={clubId}
                role="admin"
                platformClubId={clubId}
                platformClubSlug={clubs.find((c) => c.club_id === clubId)?.slug}
                embedded
              />
            ) : null}
          </>
        )
      })()}
    </div>
  )
}
