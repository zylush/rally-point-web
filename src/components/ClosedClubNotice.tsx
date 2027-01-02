import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import type { ClosedClub } from '../types'

/**
 * Tells a signed-in person when a club they belong to was closed by bRineLy,
 * so a missing club is explained instead of just disappearing.
 */
export function ClosedClubNotice() {
  const [closed, setClosed] = useState<ClosedClub[]>([])

  useEffect(() => {
    let cancelled = false
    if (typeof api.myClosedClubs !== 'function') return
    api
      .myClosedClubs()
      .then((rows) => {
        if (!cancelled) setClosed(rows)
      })
      .catch(() => {
        if (!cancelled) setClosed([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (closed.length === 0) return null
  const names = closed.map((club) => club.name)
  const label = names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]
  return (
    <div role="status" className="notice notice-warn mx-auto my-3 w-full max-w-5xl px-4 py-3 text-body">
      {label} {closed.length === 1 ? 'is' : 'are'} closed right now. Contact the club about any bookings you have there.
    </div>
  )
}
