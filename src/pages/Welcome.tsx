import { useEffect, useId, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { BrinelyLogo } from '../components/BrinelyLogo'
import { PublicFrame } from '../components/PublicFrame'
import { ClubCard, ClubCardsLoading } from '../components/ClubCard'
import { OwnersStrip } from '../components/OwnersStrip'
import { Photo } from '../components/Photo'
import { api } from '../lib/api'
import { byFeaturedThenName, clubGrid } from '../lib/clubFormat'
import { stagger } from '../lib/motion'
import { HERO_PHOTO, stockSrc, stockSrcSet } from '../lib/stockPhotos'
import { BOOKING_HOLD_MINUTES, CONFIRM_PAYMENT_HOURS } from '../types'
import type { PublicClubListing } from '../types'

const TITLE = 'Find a pickleball court'
const textLink = 'text-link inline-flex min-h-12 items-center text-subtitle'

const steps = [
  { title: 'Pick a club and a time', body: 'See free hours for the next 7 days, including today.' },
  {
    title: 'Pay the club online',
    body: `Your hours are held for ${BOOKING_HOLD_MINUTES} minutes. Use the club's own payment details, then send your reference number.`,
  },
  {
    title: 'The club confirms',
    body: `The club has up to ${CONFIRM_PAYMENT_HOURS} hours to check your payment. Then your booking shows as Booked.`,
  },
]

/** The visitor's landing page: search for a court, how booking works, a few clubs, and a pointer for owners. */
export function WelcomePage() {
  return (
    <PublicFrame title={TITLE} heading="none">
      <Hero />
      <HowBookingWorks />
      <HomeClubs />
    </PublicFrame>
  )
}

function Hero() {
  const navigate = useNavigate()
  const searchId = useId()
  const [query, setQuery] = useState('')

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const q = query.trim()
    navigate(q ? `/clubs?q=${encodeURIComponent(q)}` : '/clubs')
  }

  return (
    // Phones and tablets: the heading and search first, then a low photo. Desktop: side by side.
    <section className="grid grid-cols-1 items-center gap-4 lg:grid-cols-[1.15fr_1fr] lg:gap-10">
      <div className="min-w-0 space-y-3">
        {/* The moving mark lives here only; the header keeps the still one so other pages stay calm.
            Mark and heading are one lockup: the mark is about one line of the heading tall and centred
            on its first line. Decorative (empty alt) and outside the h1, so the heading is what a screen
            reader meets first. */}
        <div className="flex items-start gap-3">
          <BrinelyLogo variant="animated" title="" className="h-[36px] w-auto shrink-0 lg:mt-1 lg:h-[40px]" />
          <h1 className="landing-title min-w-0">{TITLE}</h1>
        </div>
        <p className="max-w-xl text-subtitle text-muted">
          See free hours, book a court and pay the club directly online.
        </p>
        <form role="search" onSubmit={search} className="max-w-xl space-y-2">
          <label className="label" htmlFor={searchId}>Search</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id={searchId}
              type="search"
              enterKeyHint="search"
              className="input sm:flex-1"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Club name or city"
            />
            <button type="submit" className="btn-primary max-sm:w-full sm:shrink-0">
              Find a court
            </button>
          </div>
        </form>
        <Link to="/owners" className={textLink}>
          I own a court
        </Link>
      </div>
      <Photo
        src={stockSrc(HERO_PHOTO)}
        srcSet={stockSrcSet(HERO_PHOTO)}
        sizes="(min-width: 1024px) 50vw, 100vw"
        alt={HERO_PHOTO.alt}
        priority
        className="h-[168px] w-full rounded-[12px] sm:h-[220px] lg:aspect-[16/10] lg:h-auto"
      />
    </section>
  )
}

function HowBookingWorks() {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="space-y-3 pt-3">
      <h2 id={headingId} className="text-heading-3 font-semibold text-ink">How booking works</h2>
      <ol className="card grid grid-cols-1 divide-y divide-line lg:grid-cols-3 lg:divide-x lg:divide-y-0">
        {steps.map((step, index) => (
          <li key={step.title} className="flex gap-3 p-[14px]">
            <span className="text-heading-3 font-semibold text-brand-700" aria-hidden>
              {index + 1}
            </span>
            <div className="min-w-0">
              <h3 className="text-subtitle font-semibold text-ink">{step.title}</h3>
              <p className="text-body text-muted">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** Three clubs: the superadmin's featured ones first, then the default club, then by name. */
function HomeClubs() {
  const headingId = useId()
  const [clubs, setClubs] = useState<PublicClubListing[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    api
      .listPublicClubs()
      .then((rows) => {
        if (!cancelled) setClubs(rows.slice().sort(byFeaturedThenName).slice(0, 3))
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [attempt])

  const clubItems = (clubs ?? []).map((club, index) => (
    <li key={club.slug} className="enter-rise" style={stagger(index)}>
      <ClubCard club={club} />
    </li>
  ))

  function retry() {
    setFailed(false)
    setClubs(null)
    setAttempt((n) => n + 1)
  }

  return (
    <>
      <section aria-labelledby={headingId} className="space-y-2 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <h2 id={headingId} className="text-heading-3 font-semibold text-ink">Clubs on bRineLy</h2>
          <Link to="/clubs" className={textLink}>
            See all clubs
          </Link>
        </div>
        {failed ? (
          <div role="alert" className="notice notice-error flex flex-wrap items-center justify-between gap-3">
            <p className="text-body font-semibold">Could not load clubs</p>
            <button type="button" onClick={retry} className="btn-secondary">
              Try again
            </button>
          </div>
        ) : clubs === null ? (
          <ClubCardsLoading count={3} />
        ) : clubs.length === 0 ? (
          <p className="text-body text-muted">No clubs are listed yet.</p>
        ) : (
          <ul className={clubs.length < 3 ? 'grid grid-cols-1 gap-4 sm:grid-cols-2' : clubGrid}>{clubItems}</ul>
        )}
      </section>
      <div className="pt-3">
        <OwnersStrip />
      </div>
    </>
  )
}
