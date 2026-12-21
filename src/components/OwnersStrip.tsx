import { useId } from 'react'
import { Link } from 'react-router-dom'

/** A quiet pointer for court owners: one low strip at the end of player-facing pages. */
export function OwnersStrip() {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="card flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4">
      <div className="min-w-0 max-w-xl">
        <h2 id={headingId} className="text-subtitle font-semibold text-ink">Run a pickleball club?</h2>
        <p className="text-body text-muted">List your courts, take bookings online and get paid directly.</p>
      </div>
      <Link to="/owners" className="btn-secondary">
        List your club
      </Link>
    </section>
  )
}
