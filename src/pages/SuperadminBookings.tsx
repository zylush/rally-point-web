import { useEffect, useState } from 'react'
import { ManageBookings } from '../components/ManageBookings'
import { LoadingBlock } from '../components/Shell'
import { api } from '../lib/api'
import type { PlatformClub } from '../types'

/**
 * The Brinely superadmin manages any club's bookings: pick the club, then the same screen club
 * admins use. The database checks the platform role and audits every call.
 */
export function SuperadminBookings() {
  const [clubs, setClubs] = useState<PlatformClub[] | null>(null)
  const [clubId, setClubId] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    api.platformClubs()
      .then((rows) => {
        if (!active) return
        setClubs(rows)
        setClubId(rows[0]?.club_id ?? '')
      })
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Could not load clubs.'))
    return () => { active = false }
  }, [])

  if (error) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>
  if (!clubs) return <LoadingBlock label="Loading clubs…" />
  if (clubs.length === 0) return <p className="card p-4 text-sm text-slate-600">No clubs yet.</p>
  return (
    <div className="space-y-3">
      <section className="card p-3">
        <label className="label" htmlFor="superadmin-bookings-club">Club</label>
        <select id="superadmin-bookings-club" className="input sm:max-w-[400px]" value={clubId} onChange={(e) => setClubId(e.target.value)}>
          {clubs.map((club) => <option key={club.club_id} value={club.club_id}>{club.name}</option>)}
        </select>
      </section>
      {clubId ? <ManageBookings key={clubId} clubId={clubId} mode="platform" /> : null}
    </div>
  )
}
