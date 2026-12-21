import { useId } from 'react'
import { Link } from 'react-router-dom'
import { LoadingShapes } from './Skeleton'
import { ClubImage } from './ClubImage'
import { ClubBadge } from './Shell'
import { clubGrid, courtTypeCounts, plural, rateLines } from '../lib/clubFormat'
import { stagger } from '../lib/motion'
import type { PublicClubListing } from '../types'

/** The address, then the cities it does not already name, so "General Santos City" never shows twice. */
function clubPlaces(club: PublicClubListing) {
  const address = club.address?.trim() ?? ''
  const cities = club.cities.filter((city) => !address.toLowerCase().includes(city.trim().toLowerCase()))
  return { address, cities: cities.join(' · ') }
}

/** Where the club is, its size and its prices: the same few lines on every club card. */
function ClubFacts({ club }: { club: PublicClubListing }) {
  const rates = rateLines(club.min_rate, club.min_member_rate)
  const types = club.court_count === 0 ? null : courtTypeCounts(club.indoor_courts, club.outdoor_courts)
  const { address, cities } = clubPlaces(club)
  return (
    <>
      {address ? <span className="block text-body text-muted">{address}</span> : null}
      {cities ? <span className="block text-body text-muted">{cities}</span> : null}
      <span className="flex flex-wrap gap-x-3 text-body text-muted">
        <span>
          {club.court_count === 0
            ? 'Courts coming soon'
            : `${plural(club.venue_count, 'location')} · ${plural(club.court_count, 'court')}`}
        </span>
        {types ? <span>{types}</span> : null}
      </span>
      <span className="flex flex-wrap gap-x-3 text-body font-semibold text-brand-700">
        <span>{rates.regular}</span>
        {rates.member ? <span>{rates.member}</span> : null}
      </span>
    </>
  )
}

/** A club in a list: its picture, where it is, how big it is and what an hour costs. The whole card opens the club. */
export function ClubCard({ club, lazy = true }: { club: PublicClubListing; lazy?: boolean }) {
  return (
    <Link to={`/clubs/${club.slug}`} className="control-feedback club-card card flex h-full flex-col overflow-hidden">
      <ClubImage
        photos={[club.cover_photo]}
        seed={club.slug}
        alt={`Photo of ${club.name}`}
        className="club-card-media block h-[150px] w-full sm:h-[160px]"
        sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
        lazy={lazy}
      />
      <span className="flex flex-1 flex-col gap-0.5 p-[14px]">
        <span className="flex items-center gap-2">
          {club.logo_url ? <ClubBadge name={club.name} logoUrl={club.logo_url} /> : null}
          <span className="min-w-0 text-title font-semibold text-ink">{club.name}</span>
        </span>
        <ClubFacts club={club} />
      </span>
    </Link>
  )
}

/**
 * The clubs the platform superadmin features, above the other clubs on Find a court: one club in a
 * full-width card, several side by side (a row to swipe on phones). Nothing shows when no club is
 * featured.
 */
export function FeaturedClubs({ clubs }: { clubs: PublicClubListing[] }) {
  const headingId = useId()
  if (clubs.length === 0) return null
  if (clubs.length === 1) {
    return (
      <section aria-label={`Featured club: ${clubs[0].name}`} className={`${featuredCard} space-y-1.5`}>
        <p className="text-status font-semibold text-brand-800">Featured club</p>
        <FeaturedClubBody club={clubs[0]} alone />
      </section>
    )
  }
  // Two or four clubs fill rows of two; the other counts fit rows of three better.
  const columns = clubs.length % 2 === 0 && clubs.length < 6 ? '' : 'lg:grid-cols-3'
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id={headingId} className="text-heading-3 font-semibold text-ink">Featured clubs</h2>
        <p className="text-body text-muted sm:hidden">Swipe to see all {clubs.length}</p>
      </div>
      <ul
        className={`-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:p-0 ${columns}`}
      >
        {clubs.map((club, index) => (
          <li key={club.slug} className="enter-rise w-[86%] shrink-0 snap-start sm:w-auto" style={stagger(index)}>
            <article aria-label={club.name} className={`${featuredCard} flex h-full flex-col gap-3`}>
              <FeaturedClubBody club={club} alone={false} />
            </article>
          </li>
        ))}
      </ul>
    </section>
  )
}

const featuredCard = 'card border-2 border-brand-500 p-[14px]'

/** The same facts as the club's card in the list, with a way straight into booking and one to its page. */
function FeaturedClubBody({ club, alone }: { club: PublicClubListing; alone: boolean }) {
  const Name = alone ? 'h2' : 'h3'
  // One club alone has room for its buttons beside the facts; side by side they sit at the bottom.
  return (
    <div className={`flex flex-col gap-3 ${alone ? 'md:flex-row md:items-center md:gap-4' : 'h-full'}`}>
      <div className={`flex min-w-0 flex-1 items-start gap-3 ${alone ? 'sm:gap-4' : ''}`}>
        <ClubImage
          photos={[club.cover_photo]}
          seed={club.slug}
          alt={`Photo of ${club.name}`}
          className={`block aspect-square w-24 shrink-0 overflow-hidden rounded-[10px] ${alone ? 'sm:aspect-[3/2] sm:w-[180px]' : ''}`}
          sizes={alone ? '(min-width: 640px) 180px, 6rem' : '6rem'}
          lazy={false}
          small
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            {club.logo_url ? <ClubBadge name={club.name} logoUrl={club.logo_url} /> : null}
            <Name className="min-w-0 text-title font-semibold text-ink">{club.name}</Name>
          </div>
          <ClubFacts club={club} />
        </div>
      </div>
      <div className={`action-row ${alone ? 'md:min-w-[17rem] md:justify-end' : ''}`}>
        {club.court_count > 0 ? (
          <Link
            to={`/clubs/${club.slug}/book`}
            aria-label={alone ? undefined : `Book a court at ${club.name}`}
            className="btn-primary"
          >
            Book a court
          </Link>
        ) : null}
        <Link
          to={`/clubs/${club.slug}`}
          aria-label={alone ? undefined : `See club: ${club.name}`}
          className="btn-secondary"
        >
          See club
        </Link>
      </div>
    </div>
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
            <div className="skeleton h-[150px] rounded-none! sm:h-[160px]" />
            <div className="space-y-2 p-[14px]">
              <div className="skeleton h-6 w-3/4" />
              <div className="skeleton h-5 w-1/2" />
              <div className="skeleton h-5 w-2/3" />
            </div>
          </li>
        ))}
      </ul>
    </LoadingShapes>
  )
}
