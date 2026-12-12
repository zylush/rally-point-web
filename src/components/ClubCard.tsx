import { Link } from 'react-router-dom'
import { LoadingShapes } from './Skeleton'
import { ClubImage } from './ClubImage'
import { ClubBadge } from './Shell'
import { clubGrid, courtTypeCounts, plural, rateLines } from '../lib/clubFormat'
import type { PublicClubListing } from '../types'

/** A club in a list: its picture, where it is, how big it is and what an hour costs. The whole card opens the club. */
export function ClubCard({ club, lazy = true }: { club: PublicClubListing; lazy?: boolean }) {
  const rates = rateLines(club.min_rate, club.min_member_rate)
  const types = club.court_count === 0 ? null : courtTypeCounts(club.indoor_courts, club.outdoor_courts)
  return (
    <Link to={`/clubs/${club.slug}`} className="control-feedback club-card card flex h-full flex-col overflow-hidden">
      <ClubImage
        photos={[club.cover_photo]}
        seed={club.slug}
        alt={`Photo of ${club.name}`}
        className="club-card-media block aspect-[16/9] w-full"
        sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
        lazy={lazy}
      />
      <span className="flex flex-1 flex-col gap-0.5 p-4">
        <span className="flex items-center gap-2">
          {club.logo_url ? <ClubBadge name={club.name} logoUrl={club.logo_url} /> : null}
          <span className="min-w-0 text-title font-semibold text-ink">{club.name}</span>
        </span>
        {club.address?.trim() ? <span className="text-body text-muted">{club.address.trim()}</span> : null}
        {club.cities.length ? <span className="text-body text-muted">{club.cities.join(' · ')}</span> : null}
        <span className="text-body text-muted">
          {club.court_count === 0
            ? 'Courts coming soon'
            : `${plural(club.venue_count, 'location')} · ${plural(club.court_count, 'court')}`}
        </span>
        {types ? <span className="text-body text-muted">{types}</span> : null}
        <span className="mt-1 text-body font-semibold text-brand-700">{rates.regular}</span>
        {rates.member ? <span className="text-body font-semibold text-brand-700">{rates.member}</span> : null}
      </span>
    </Link>
  )
}

/**
 * The one featured club above the Find a court list: the same facts as its club card, in one short
 * highlighted card with a way straight into booking and a way to the club page.
 */
export function FeaturedClubCard({ club }: { club: PublicClubListing }) {
  const rates = rateLines(club.min_rate, club.min_member_rate)
  const types = club.court_count === 0 ? null : courtTypeCounts(club.indoor_courts, club.outdoor_courts)
  return (
    <section
      aria-label={`Featured club: ${club.name}`}
      className="card space-y-3 border-2 border-brand-500 p-4 sm:p-5"
    >
      <p className="text-caption font-semibold text-brand-800">Featured club</p>
      <div className="flex items-start gap-3 sm:gap-4">
        <ClubImage
          photos={[club.cover_photo]}
          seed={club.slug}
          alt={`Photo of ${club.name}`}
          className="block aspect-square w-24 shrink-0 overflow-hidden rounded-[10px] sm:aspect-[16/9] sm:w-48"
          sizes="(min-width: 640px) 12rem, 6rem"
          lazy={false}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            {club.logo_url ? <ClubBadge name={club.name} logoUrl={club.logo_url} /> : null}
            <h2 className="min-w-0 text-title font-semibold text-ink">{club.name}</h2>
          </div>
          {club.address?.trim() ? <p className="text-body text-muted">{club.address.trim()}</p> : null}
          {club.cities.length ? <p className="text-body text-muted">{club.cities.join(' · ')}</p> : null}
          <p className="text-body text-muted">
            {club.court_count === 0
              ? 'Courts coming soon'
              : `${plural(club.venue_count, 'location')} · ${plural(club.court_count, 'court')}`}
          </p>
          {types ? <p className="text-body text-muted">{types}</p> : null}
          <p className="mt-1 text-body font-semibold text-brand-700">{rates.regular}</p>
          {rates.member ? <p className="text-body font-semibold text-brand-700">{rates.member}</p> : null}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
        {club.court_count > 0 ? (
          <Link to={`/clubs/${club.slug}/book`} className="btn-primary sm:w-auto! sm:px-6">
            Book a court
          </Link>
        ) : null}
        <Link
          to={`/clubs/${club.slug}`}
          className={`btn-secondary sm:w-auto! sm:px-6 ${club.court_count > 0 ? '' : 'col-span-2'}`}
        >
          See club
        </Link>
      </div>
    </section>
  )
}

/** Card-shaped placeholders in the same grid as the club list, so nothing jumps when clubs arrive. */
export function ClubCardsLoading({ count = 3 }: { count?: number }) {
  return (
    <LoadingShapes label="Loading clubs…">
      <div className="skeleton h-6 w-24" aria-hidden />
      <ul className={clubGrid} aria-hidden>
        {Array.from({ length: count }, (_, key) => (
          <li key={key} className="card overflow-hidden">
            <div className="skeleton aspect-[16/9] rounded-none!" />
            <div className="space-y-2 p-4">
              <div className="skeleton h-6 w-3/4" />
              <div className="skeleton h-5 w-1/2" />
              <div className="skeleton h-5 w-2/3" />
              <div className="skeleton h-5 w-3/5" />
            </div>
          </li>
        ))}
      </ul>
    </LoadingShapes>
  )
}
