import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { LoadingBlock } from '../components/Shell'
import { OpenPlayManage } from './OpenPlay'
import { api } from '../lib/api'
import { DEFAULT_CLUB_SLUG } from '../lib/tenant'
import type { PlatformClub } from '../types'

/**
 * The Brinely superadmin manages any club's Open Play sessions: pick the club, then use the
 * same Open Play management screen as club admins. Live writes audit to platform_audit_log.
 */
export function SuperadminOpenPlay() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [clubs, setClubs] = useState<PlatformClub[] | null>(null)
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

  if (error) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>
  if (!clubs) return <LoadingBlock label="Loading clubs…" />
  if (clubs.length === 0) return <p className="card p-4 text-sm text-slate-600">No clubs yet.</p>

  const defaultClub = clubs.find((c) => c.slug === DEFAULT_CLUB_SLUG) ?? clubs[0]
  const clubId = clubs.some((c) => c.club_id === requestedClubId) ? requestedClubId : defaultClub.club_id

  return (
    <div className="space-y-3">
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
    </div>
  )
}
