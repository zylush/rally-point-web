import { peso, quoteEventFees } from '../types'

export function EventFeeBreakdown({
  eventFee,
  platformFee = 0,
  eventLabel = 'Event fee',
  compact = false,
}: {
  eventFee: number
  platformFee?: number
  eventLabel?: string
  compact?: boolean
}) {
  const breakdown = quoteEventFees(eventFee, platformFee)

  if (breakdown.total === 0) {
    return (
      <div className={compact ? 'text-body text-ink' : 'rounded-xl border border-line bg-slate-50/70 p-3'}>
        <p className="text-subtitle font-bold text-brand-800">Free</p>
        {!compact ? (
          <p className="text-body text-muted">Event fee: Php 0.00 · Platform fee: Php 0.00</p>
        ) : null}
      </div>
    )
  }

  return (
    <dl
      className={
        compact
          ? 'space-y-1 text-body text-ink'
          : 'rounded-xl border border-line bg-slate-50/70 p-3 space-y-1.5 text-body text-ink'
      }
      aria-label="Fee breakdown"
    >
      <div className="flex items-center justify-between gap-3">
        <dt className="text-muted">{eventLabel}</dt>
        <dd className="tabular-nums font-medium">{peso(breakdown.eventFee)}</dd>
      </div>
      <div className="flex items-center justify-between gap-3">
        <dt className="text-muted">Platform fee</dt>
        <dd className="tabular-nums font-medium">{peso(breakdown.platformFee)}</dd>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-line pt-1.5 text-subtitle font-bold">
        <dt>Total</dt>
        <dd className="tabular-nums">{peso(breakdown.total)}</dd>
      </div>
    </dl>
  )
}
