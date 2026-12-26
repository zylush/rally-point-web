import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { AccountMenu } from './AccountMenu'
import { BrinelyLogo } from './BrinelyLogo'

const mainLinks = [
  { to: '/clubs', label: 'Find a court' },
  { to: '/open-play', label: 'Open play' },
  { to: '/coaches', label: 'Book a coach' },
  { to: '/tournaments', label: 'Tournaments' },
  { to: '/owners', label: 'For court owners' },
]

/**
 * The public site header: logo home, Find a court, Book a coach, Tournaments, For court owners, and on the right either
 * Log in / Sign up (visitors) or the account menu (signed-in players and members).
 * Log in and Sign up remember this page, so signing in comes straight back to it.
 *
 * Wide screens (1024px and up) show it all on one row. Phones and tablets get two rows: the logo with Log in / Sign up,
 * then the page links. On a phone the page links are wider than the screen, so that row scrolls sideways: it fades
 * out at the side that has more links, and the current page's link is scrolled into view.
 */
export function SiteHeader({ accountLinks = 'both' }: { accountLinks?: 'both' | 'login' | 'none' }) {
  const { user } = useAuth()
  const location = useLocation()
  const from = `${location.pathname}${location.search}`
  const pageLinks = useRef<HTMLElement>(null)
  const [moreLinks, setMoreLinks] = useState({ before: false, after: false })

  // Which sides of the page links row have links scrolled out of sight.
  useEffect(() => {
    const row = pageLinks.current
    if (!row) return
    let active = true
    const update = () => {
      if (!active) return
      const before = row.scrollLeft > 1
      const after = row.scrollWidth - row.clientWidth - row.scrollLeft > 1
      setMoreLinks((shown) => (shown.before === before && shown.after === after ? shown : { before, after }))
    }
    update()
    row.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    // The link widths change once the web font arrives.
    document.fonts?.ready.then(update).catch(() => {})
    return () => {
      active = false
      row.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [])

  // Bring the current page's link into view when the row scrolls, e.g. "For court owners" on a phone.
  useEffect(() => {
    const row = pageLinks.current
    const current = row?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!row || !current || row.scrollWidth <= row.clientWidth) return
    const rowBox = row.getBoundingClientRect()
    const linkBox = current.getBoundingClientRect()
    if (linkBox.left >= rowBox.left && linkBox.right <= rowBox.right) return
    row.scrollLeft += linkBox.left + linkBox.width / 2 - (rowBox.left + rowBox.width / 2)
  }, [location.pathname])

  return (
    <header className="site-header md:sticky md:top-0 z-30">
      <div className="app-content-rail flex flex-wrap items-center justify-between gap-x-2 py-2 sm:gap-x-4">
        <Link
          to="/"
          aria-label="bRineLy home"
          className="control-feedback -ml-1 inline-flex min-h-12 items-center gap-2 rounded-[10px] px-1 text-title font-semibold text-ink"
        >
          <BrinelyLogo variant="mark" className="h-8 w-8 object-contain" title="" />
          {/* The drawn wordmark, not retyped text: the italic lettering is the most recognisable part of the brand. */}
          <BrinelyLogo variant="wordmark" className="h-6 w-auto object-contain" title="" />
        </Link>
        {/* Below 1024px this wrapper puts the page links on their own row under a hairline; from 1024px it steps aside. */}
        <div className="order-last -mx-3 w-[calc(100%+1.5rem)] border-t border-line lg:contents">
          <nav
            ref={pageLinks}
            aria-label="Main"
            className="site-page-links flex items-center overflow-x-auto lg:mr-auto"
            data-more-before={moreLinks.before || undefined}
            data-more-after={moreLinks.after || undefined}
            // A link reached by keyboard comes fully into view, clear of the fade (browsers leave a half-shown one be).
            onFocus={(event) => {
              if (typeof event.target.scrollIntoView === 'function') {
                event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
              }
            }}
          >
            {mainLinks.map((link) => (
              <NavLink key={link.to} to={link.to} className="site-nav-link shrink-0">
                {link.label}
              </NavLink>
            ))}
          </nav>
        </div>
        {user?.role === 'member' ? (
          <AccountMenu />
        ) : user || accountLinks === 'none' ? null : (
          <nav aria-label="Account" className="site-account-links ml-auto flex items-center gap-1">
            <Link to="/login" state={{ from }} className="site-nav-link">
              Log in
            </Link>
            {accountLinks === 'both' ? (
              <Link
                to="/login"
                state={{ mode: 'join', from }}
                // Outlined, so the page's own main button stays the one filled button in view.
                className="control-feedback inline-flex min-h-12 items-center rounded-[10px] border-[1.5px] border-field bg-white px-4 font-semibold text-ink"
              >
                Sign up
              </Link>
            ) : null}
          </nav>
        )}
      </div>
    </header>
  )
}
