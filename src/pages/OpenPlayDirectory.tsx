import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CalendarDays, MapPin, Plus, Search, Users } from 'lucide-react'
import { FiltersButton } from '../components/FiltersButton'
import { MemberAvatar } from '../components/MemberIdentity'
import { PublicFrame } from '../components/PublicFrame'
import { ClubBadge } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonCard, SkeletonLine } from '../components/Skeleton'
import { api } from '../lib/api'
import { stagger } from '../lib/motion'
import { memberPhotoUrl } from '../lib/photos'
import type { PublicOpenPlayListing, PublicOpenPlayRosterPlayer } from '../types'
import { fmtDateTimeRange, formatOpenPlaySkillLevels, openPlayMatchesSkillFilter, peso, ymdLocal } from '../types'

const SKILL_FILTER_OPTIONS = [
  { value: 'all', label: 'All levels' },
  { value: 'beginner', label: 'Beginners' },
  { value: 'novice', label: 'Novice' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'advanced', label: 'Advanced' },
  { value: 'other', label: 'Others' },
]

const PRICE_OPTIONS = [
  { value: '', label: 'Any price' },
  { value: 'free', label: 'Free only' },
  { value: '200', label: 'Up to ₱200' },
  { value: '300', label: 'Up to ₱300' },
  { value: '500', label: 'Up to ₱500' },
]

function addDaysYmd(baseYmd: string, days: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + days)
  return dt.toISOString().slice(0, 10)
}

function RosterPreview({
  players,
  confirmedCount,
}: {
  players: PublicOpenPlayRosterPlayer[]
  confirmedCount: number
}) {
  if (confirmedCount <= 0 && players.length === 0) {
    return (
      <p className="text-body text-muted">Be the first to join this session.</p>
    )
  }

  const shown = players.slice(0, 5)
  const extra = Math.max(0, confirmedCount - shown.length)
  const summaryNames = shown.slice(0, 3).map((p) => p.display_name)
  const summaryExtra = Math.max(0, confirmedCount - summaryNames.length)

  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <div className="flex -space-x-2" aria-hidden>
        {shown.map((p) => (
          <div key={p.id} className="rounded-full ring-2 ring-white">
            <MemberAvatar
              name={p.is_anonymous ? '?' : p.display_name}
              photoUrl={p.is_anonymous ? null : (p.photo_url ?? (p.photo_path ? memberPhotoUrl(p.photo_path) : null))}
              size="sm"
              shape="circle"
            />
          </div>
        ))}
        {extra > 0 ? (
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-line bg-slate-100 text-body font-semibold text-ink tabular-nums">
            +{extra}
          </span>
        ) : null}
      </div>
      <p className="text-body text-muted min-w-0">
        <span className="font-semibold text-ink">Who&apos;s in:</span>{' '}
        {summaryNames.join(', ')}
        {summaryExtra > 0 ? ` +${summaryExtra} more` : ''}
      </p>
    </div>
  )
}

function DirectoryLoading() {
  return (
    <LoadingShapes label="Loading open play sessions…">
      <div className="grid gap-3 md:grid-cols-2" aria-hidden>
        {[0, 1, 2, 3].map((key) => (
          <SkeletonCard key={key} className="space-y-3">
            <div className="flex items-center gap-3">
              <SkeletonBlock className="h-10 w-10 rounded-xl!" />
              <div className="flex-1 space-y-2">
                <SkeletonLine size="title" className="w-3/5" />
                <SkeletonLine className="w-2/5" />
              </div>
            </div>
            <SkeletonLine className="w-4/5" />
            <SkeletonLine className="w-2/3" />
          </SkeletonCard>
        ))}
      </div>
    </LoadingShapes>
  )
}

/**
 * Cross-club public directory of Open Play sessions ("Open play near you").
 * Browsable without signing in; filters live in the URL for shareable links.
 */
export function OpenPlayDirectoryPage() {
  const [listings, setListings] = useState<PublicOpenPlayListing[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  const latestReq = useRef(0)

  const query = searchParams.get('q') ?? ''
  const city = searchParams.get('city') ?? ''
  const datePreset = searchParams.get('date') ?? '' // '', 'today', 'tomorrow', 'week', or YYYY-MM-DD
  const skill = searchParams.get('skill') ?? ''
  const price = searchParams.get('price') ?? ''
  const openOnly = searchParams.get('open') === '1'
  const clubSlug = searchParams.get('club') ?? ''

  const setParam = useCallback((name: string, value: string) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      if (value) next.set(name, value)
      else next.delete(name)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const clearFilters = useCallback(() => {
    setSearchParams(new URLSearchParams(), { replace: true })
  }, [setSearchParams])

  const load = useCallback(async () => {
    const req = ++latestReq.current
    setError(null)
    try {
      const rows = await api.listPublicOpenPlays({ limit: 100 })
      if (req !== latestReq.current) return
      setListings(rows)
    } catch (cause) {
      if (req === latestReq.current) {
        setError(cause instanceof Error && cause.message ? cause.message : 'Could not load open play sessions.')
      }
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const todayYmd = useMemo(() => ymdLocal(new Date()), [])
  const tomorrowYmd = useMemo(() => addDaysYmd(todayYmd, 1), [todayYmd])
  const weekEndYmd = useMemo(() => addDaysYmd(todayYmd, 6), [todayYmd])

  const cities = useMemo(() => {
    const set = new Set<string>()
    for (const item of listings ?? []) {
      const c = item.venue?.city?.trim()
      if (c) set.add(c)
    }
    return [...set].sort()
  }, [listings])

  const clubs = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of listings ?? []) {
      map.set(item.club.slug, item.club.name)
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [listings])

  const activeFilterCount = (city ? 1 : 0)
    + (datePreset ? 1 : 0)
    + (skill ? 1 : 0)
    + (price ? 1 : 0)
    + (openOnly ? 1 : 0)
    + (clubSlug ? 1 : 0)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (listings ?? []).filter((item) => {
      const s = item.session
      if (clubSlug && item.club.slug.toLowerCase() !== clubSlug.toLowerCase()) return false
      if (city && (item.venue?.city ?? '').trim().toLowerCase() !== city.trim().toLowerCase()) return false
      if (skill && !openPlayMatchesSkillFilter(s, skill)) return false

      const totalFee = Number(s.total_fee ?? Number(s.fee ?? 0) + Number(s.platform_fee_php ?? 0))
      if (price === 'free' && totalFee > 0) return false
      if (price && price !== 'free' && totalFee > Number(price)) return false

      const startYmd = ymdLocal(new Date(s.start_at))
      if (datePreset === 'today' && startYmd !== todayYmd) return false
      if (datePreset === 'tomorrow' && startYmd !== tomorrowYmd) return false
      if (datePreset === 'week' && (startYmd < todayYmd || startYmd > weekEndYmd)) return false
      if (/^\d{4}-\d{2}-\d{2}$/.test(datePreset) && startYmd !== datePreset) return false

      const occupied = s.occupied_seats ?? s.seats_taken ?? 0
      const isOpen = Boolean(s.signup_open) && occupied < s.capacity
      if (openOnly && !isOpen) return false

      if (q) {
        const hay = [
          s.title,
          item.club.name,
          item.venue?.name,
          item.venue?.city,
          s.notes,
          s.skill_level_other,
          formatOpenPlaySkillLevels(s),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [listings, query, city, skill, price, datePreset, openOnly, clubSlug, todayYmd, tomorrowYmd, weekEndYmd])

  const hasFilters = Boolean(query.trim() || activeFilterCount > 0)

  return (
    <PublicFrame
      title="Open play near you"
      subtitle="Drop-in pickleball sessions across clubs. Browse without an account."
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-body text-muted">Want to organize a game at your court or park?</p>
        <Link to="/host/open-play/new" className="btn-primary min-h-12">
          <Plus size={16} aria-hidden /> Host open play
        </Link>
      </div>

      <div role="search" aria-label="Search open play sessions" className="space-y-3">
        <div className="filter-bar flex flex-wrap items-center gap-2 sm:gap-3">
          <div className="min-w-0 flex-1 sm:basis-64">
            <label className="sr-only" htmlFor="op-dir-search">Search sessions</label>
            <div className="relative">
              <Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
              <input
                id="op-dir-search"
                type="search"
                className="input pl-10!"
                placeholder="Search session, club or city"
                value={query}
                onChange={(e) => setParam('q', e.target.value)}
              />
            </div>
          </div>
          <div className="sm:hidden">
            <FiltersButton
              open={filtersOpen}
              count={activeFilterCount}
              controls="op-dir-filters"
              onToggle={() => setFiltersOpen((v) => !v)}
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick date filters">
          {[
            { value: '', label: 'Any date' },
            { value: 'today', label: 'Today' },
            { value: 'tomorrow', label: 'Tomorrow' },
            { value: 'week', label: 'This week' },
          ].map((chip) => {
            const active = datePreset === chip.value
            return (
              <button
                key={chip.label}
                type="button"
                aria-pressed={active}
                onClick={() => setParam('date', chip.value)}
                className={`control-feedback min-h-12 rounded-full border px-4 text-body font-semibold ${
                  active
                    ? 'border-brand-700 bg-brand-700 text-white'
                    : 'border-field bg-white text-ink'
                }`}
              >
                {chip.label}
              </button>
            )
          })}
        </div>

        <div id="op-dir-filters" className={`${filtersOpen ? 'grid' : 'hidden sm:grid'} grid-cols-1 gap-3 rounded-2xl border border-line bg-white p-3 sm:grid-cols-2 lg:grid-cols-5`}>
          <div>
            <label className="label" htmlFor="op-dir-city">City</label>
            <select
              id="op-dir-city"
              className="input"
              value={city}
              onChange={(e) => setParam('city', e.target.value)}
            >
              <option value="">All cities</option>
              {cities.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="op-dir-date">Pick a date</label>
            <input
              id="op-dir-date"
              type="date"
              className="input"
              value={/^\d{4}-\d{2}-\d{2}$/.test(datePreset) ? datePreset : ''}
              onChange={(e) => setParam('date', e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="op-dir-skill">Skill level</label>
            <select
              id="op-dir-skill"
              className="input"
              value={skill}
              onChange={(e) => setParam('skill', e.target.value)}
            >
              <option value="">Any level</option>
              {SKILL_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="op-dir-price">Price</label>
            <select
              id="op-dir-price"
              className="input"
              value={price}
              onChange={(e) => setParam('price', e.target.value)}
            >
              {PRICE_OPTIONS.map((opt) => (
                <option key={opt.value || 'any'} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-col justify-end">
            <label className="flex min-h-12 cursor-pointer items-center gap-2.5 rounded-xl border border-field bg-white px-3 text-body font-semibold text-ink">
              <input
                type="checkbox"
                checked={openOnly}
                onChange={(e) => setParam('open', e.target.checked ? '1' : '')}
                className="h-5 w-5 rounded border-field accent-brand-700"
              />
              Open spots only
            </label>
          </div>
          {clubs.length > 1 || clubSlug ? (
            <div className="sm:col-span-2 lg:col-span-2">
              <label className="label" htmlFor="op-dir-club">Club</label>
              <select
                id="op-dir-club"
                className="input"
                value={clubSlug}
                onChange={(e) => setParam('club', e.target.value)}
              >
                <option value="">All clubs</option>
                {clubs.map(([slugVal, name]) => (
                  <option key={slugVal} value={slugVal}>{name}</option>
                ))}
              </select>
            </div>
          ) : null}
        </div>

        {hasFilters ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-body">
            <p className="text-muted tabular-nums">
              {listings ? `${filtered.length} ${filtered.length === 1 ? 'session' : 'sessions'} found` : 'Filtering…'}
            </p>
            <button type="button" onClick={clearFilters} className="quiet-action min-h-12">
              Clear filters
            </button>
          </div>
        ) : null}
      </div>

      {error ? (
        <section role="alert" className="notice notice-error space-y-3">
          <p className="text-subtitle font-semibold">{error}</p>
          <button type="button" onClick={() => void load()} className="btn-secondary min-h-12">
            Try again
          </button>
        </section>
      ) : listings === null ? (
        <DirectoryLoading />
      ) : filtered.length === 0 ? (
        <section className="card p-6 text-center space-y-3">
          <p className="text-title font-semibold text-ink">
            {hasFilters ? 'No open play sessions match those filters.' : 'No upcoming open play sessions right now.'}
          </p>
          <p className="text-body text-muted">
            {hasFilters ? 'Try widening your city, date, skill or price filter.' : 'Check back soon or explore clubs directly.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {hasFilters ? (
              <button type="button" onClick={clearFilters} className="btn-secondary min-h-12">
                Clear filters
              </button>
            ) : null}
            <Link to="/clubs" className="btn-primary min-h-12">
              Find a court
            </Link>
          </div>
        </section>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2" aria-label="Open play sessions">
          {filtered.map((item, index) => {
            const s = item.session
            const occupied = s.occupied_seats ?? s.seats_taken ?? 0
            const spotsLeft = s.spots_left ?? Math.max(s.capacity - occupied, 0)
            const isFull = spotsLeft <= 0
            const signupOpen = Boolean(s.signup_open)
            const totalFee = Number(s.total_fee ?? Number(s.fee ?? 0) + Number(s.platform_fee_php ?? 0))
            const detailTo = item.is_player_hosted || !item.club.slug
              ? `/open-play/${s.id}`
              : `/clubs/${item.club.slug}/open-play/${s.id}`
            const place = [item.venue?.name, item.venue?.city].filter(Boolean).join(' · ')
            return (
              <li key={s.id} className="enter-rise card p-4 flex flex-col justify-between gap-3" style={stagger(index)}>
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ClubBadge name={item.club.name} logoUrl={item.club.logo_url} />
                      <div className="min-w-0">
                        <h2 className="text-title font-bold text-ink break-words">{s.title}</h2>
                        <p className="text-body text-muted truncate">{item.club.name}</p>
                      </div>
                    </div>
                    <p className="shrink-0 text-title font-bold text-ink tabular-nums">
                      {totalFee > 0 ? peso(totalFee) : 'Free'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`pill ${signupOpen ? (isFull ? 'pill-warn' : 'pill-ok') : 'bg-slate-200 text-slate-800'}`}>
                      {!signupOpen ? 'Closed' : isFull ? 'Full · Waitlist' : `${spotsLeft} left`}
                    </span>
                    <span className="pill bg-slate-100 text-ink">
                      {formatOpenPlaySkillLevels(s)}
                    </span>
                    {item.is_player_hosted ? (
                      <span className="pill pill-brand">Community hosted</span>
                    ) : null}
                    {s.eligibility === 'members_only' ? (
                      <span className="pill bg-slate-100 text-ink">Members only</span>
                    ) : null}
                  </div>

                  <div className="space-y-1 text-body text-ink">
                    <p className="flex items-center gap-1.5">
                      <CalendarDays size={16} className="shrink-0 text-brand-700" aria-hidden />
                      <span>{fmtDateTimeRange(s.start_at, s.end_at)} (PH)</span>
                    </p>
                    {place ? (
                      <p className="flex items-center gap-1.5 text-muted">
                        <MapPin size={16} className="shrink-0" aria-hidden />
                        <span>{place}</span>
                      </p>
                    ) : null}
                    <p className="flex items-center gap-1.5 text-muted tabular-nums">
                      <Users size={16} className="shrink-0" aria-hidden />
                      <span>
                        {occupied} of {s.capacity} filled
                        {(s.waitlist_count ?? 0) > 0 ? ` · ${s.waitlist_count} waiting` : ''}
                      </span>
                    </p>
                  </div>

                  <RosterPreview
                    players={item.roster_preview ?? []}
                    confirmedCount={s.confirmed_seats ?? 0}
                  />
                </div>

                <Link
                  to={detailTo}
                  className={`${signupOpen && !isFull ? 'btn-primary' : 'btn-secondary'} w-full min-h-12`}
                >
                  {!signupOpen ? 'View session' : isFull ? 'View & join waitlist' : 'View & join'}
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </PublicFrame>
  )
}
