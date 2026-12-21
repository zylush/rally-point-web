import { useId, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ChevronDown } from 'lucide-react'

/**
 * "On this page" for the legal pages. Phones start with one closed row, so the text itself is near
 * the top; from 640px up the links always show, in two columns. The list stays in the page when
 * closed, hidden by CSS on phones only.
 */
export function ContentsList({
  titles,
  sectionId,
  onJump,
}: {
  titles: string[]
  sectionId: (title: string) => string
  /** Called before the jump, so the page can also move keyboard focus to the section. */
  onJump: () => void
}) {
  const headingId = useId()
  const listId = useId()
  const location = useLocation()
  const [open, setOpen] = useState(false)
  return (
    <nav aria-labelledby={headingId} className="mt-2 border-y border-line sm:mt-4 sm:py-4">
      <p id={headingId} className="text-subtitle font-semibold text-ink max-sm:hidden">On this page</p>
      <button
        type="button"
        className="flex min-h-[52px] w-full items-center justify-between gap-3 text-left text-subtitle font-semibold text-ink sm:hidden"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >
        Contents
        <ChevronDown size={20} className={`shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      <ul id={listId} className={`grid pb-2 sm:mt-1 sm:grid-cols-2 sm:gap-x-6 sm:pb-0 ${open ? '' : 'max-sm:hidden'}`}>
        {titles.map((title) => (
          <li key={title}>
            <Link
              to={{ pathname: location.pathname, search: location.search, hash: `#${sectionId(title)}` }}
              state={location.state}
              replace
              onClick={onJump}
              className="text-link inline-flex min-h-12 items-center font-normal"
            >
              {title}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
