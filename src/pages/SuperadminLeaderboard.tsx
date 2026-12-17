import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { LoadingBlock } from '../components/Shell'
import { ClubLeaderboardScreen } from './Leaderboard'
import { api } from '../lib/api'
import { setPlatformScopeClubId } from '../lib/clubContext'
import { DEFAULT_CLUB_SLUG } from '../lib/tenant'
import type { PlatformClub } from '../types'

/**
 * The Brinely superadmin views and manages any club's leaderboard, match records, and designated
 * scorers: pick the club, then use the same leaderboard screen as club admins. Live writes audit
 * to platform_audit_log.
 */
export function SuperadminLeaderboard() {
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

  const defaultClub = clubs && clubs.length > 0
    ? (clubs.find((c) => c.slug === DEFAULT_CLUB_SLUG) ?? clubs[0])
    : null
  const clubId = clubs && clubs.length > 0 && defaultClub
    ? (clubs.some((c) => c.club_id === requestedClubId) ? requestedClubId : defaultClub.club_id)
    : ''
  const selectedClub = clubs?.find((c) => c.club_id === clubId) ?? null

  useEffect(() => {
    setPlatformScopeClubId(clubId || null)
    return () => {
      setPlatformScopeClubId(null)
    }
  }, [clubId])

  if (error) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>
  if (!clubs) return <LoadingBlock label="Loading clubs…" />
  if (clubs.length === 0 || !selectedClub) return <p className="card p-4 text-sm text-slate-600">No clubs yet.</p>

  setPlatformScopeClubId(clubId)

  return (
    <div className="space-y-3">
      <section className="card p-3">
        <label className="label" htmlFor="superadmin-leaderboard-club">Club</label>
        <select
          id="superadmin-leaderboard-club"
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
      <ClubLeaderboardScreen
        key={clubId}
        role="admin"
        platformClubId={clubId}
        platformClubSlug={selectedClub.slug}
        platformClubName={selectedClub.name}
        embedded
      />
    </div>
  )
}
