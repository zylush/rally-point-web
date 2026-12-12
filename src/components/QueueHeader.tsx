import type { ReactNode, RefObject } from 'react'
import { RefreshCw } from 'lucide-react'
import { LoadingShapes, SkeletonLine } from './Skeleton'

/**
 * The heading row of a desk queue: its name, how many wait, and Refresh. An empty queue is only
 * this row, so `compact` leaves room for it on a phone. A count that did not load is never a 0.
 */
export function QueueHeader({ id, title, headingRef, count, failed, note, loadingLabel, compact, refreshing, onRefresh, children }: {
  id: string
  title: string
  headingRef: RefObject<HTMLHeadingElement | null>
  /** How many wait, or null before the first answer. */
  count: number | null
  failed: boolean
  /** Added after the count, for example " · 1 overdue". */
  note?: string
  loadingLabel: string
  compact: boolean
  refreshing: boolean
  onRefresh: () => void
  children?: ReactNode
}) {
  return (
    <div className={`flex justify-between gap-2 ${compact ? 'items-center' : 'items-start'}`}>
      <div className="min-w-0">
        <h2 ref={headingRef} id={id} tabIndex={-1} className={`font-extrabold text-slate-900 outline-none ${compact ? 'text-subtitle' : 'text-title'}`}>
          {title}
        </h2>
        {failed && !count ? (
          <p className="text-sm font-semibold text-red-800">Could not load</p>
        ) : count == null ? (
          <LoadingShapes label={loadingLabel}><SkeletonLine className="w-24" /></LoadingShapes>
        ) : (
          <p className="text-sm font-semibold text-slate-700">{count} waiting{note}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {children}
        <button type="button" onClick={onRefresh} disabled={refreshing} aria-busy={refreshing} className="btn-compact">
          <RefreshCw size={16} aria-hidden className={refreshing ? 'animate-spin' : undefined} />
          <span className={compact ? 'max-sm:sr-only' : undefined}>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
        </button>
      </div>
    </div>
  )
}
