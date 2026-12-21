import { ChevronDown } from 'lucide-react'

/**
 * The Filters button beside a search field on phones. It shows and hides the other filters
 * (`controls` is the id of their box) and counts the ones in use, so a filter that came in a
 * shared link never goes unseen. From small tablets up every filter shows and this button hides.
 */
export function FiltersButton({
  open,
  count,
  controls,
  onToggle,
}: {
  open: boolean
  count: number
  controls: string
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="btn-compact filter-toggle shrink-0 sm:hidden"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
    >
      Filters
      {count > 0 ? (
        <>
          <span className="filter-count" aria-hidden>{count}</span>
          {/* Its own text node, so screen readers say "Filters (2 in use)" with the space kept. */}
          {' '}
          <span className="sr-only">({count} in use)</span>
        </>
      ) : null}
      <ChevronDown size={18} className="filter-toggle-chevron shrink-0" aria-hidden />
    </button>
  )
}
