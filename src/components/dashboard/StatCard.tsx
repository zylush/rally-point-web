import type { ComponentType, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Sparkline } from './charts'
import { TONES } from './tones'
import type { Tone } from './tones'
import { Trend } from './Trend'

export interface StatCardProps {
  label: string
  /** Already formatted, e.g. "₱12,500" or "42". */
  value: string
  /** A lucide icon component. */
  icon: ComponentType<{ className?: string }>
  tone?: Tone
  current?: number
  previous?: number
  goodWhen?: 'up' | 'down'
  /** What the trend compares against; defaults to the previous period. */
  compareLabel?: string
  /** Per-day values for the little trend line. */
  series?: number[]
  sub?: ReactNode
  /** Short facts under the number, each a label and its value. */
  details?: { label: string; value: ReactNode; strong?: boolean }[]
  /** Takes the whole row on a phone: for money, which needs the room. Counts sit in pairs. */
  wide?: boolean
  /** Makes the whole card a link to the screen with the details. */
  to?: string
}

/** One headline figure: a name, the number, how it moved, and a small line of the days behind it. Sits in a FigureGrid. */
export function StatCard({
  label, value, icon: Icon, tone = 'brand', current, previous, goodWhen, compareLabel, series, sub, details, wide = false, to,
}: StatCardProps) {
  const toneClasses = TONES[tone]
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-body font-semibold text-slate-600">{label}</p>
        <span aria-hidden="true" className={`flex size-[32px] shrink-0 items-center justify-center rounded-lg ${toneClasses.chip}`}>
          <Icon className="size-[18px]" />
        </span>
      </div>
      <p className="figure-value">{value}</p>
      {sub ? <p className="text-status text-muted">{sub}</p> : null}
      {details?.length ? (
        <dl className="figure-details">
          {details.map((detail) => (
            <div key={detail.label}>
              <dt className="text-muted">{detail.label}</dt>
              <dd className={`m-0 whitespace-nowrap tabular-nums text-ink ${detail.strong ? 'font-bold text-danger' : 'font-semibold'}`}>{detail.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {current != null && previous != null ? (
        <p>
          <Trend current={current} previous={previous} goodWhen={goodWhen} compareLabel={compareLabel} />
        </p>
      ) : null}
      {series && series.length > 0 ? (
        <div className="mt-auto pt-2">
          <Sparkline values={series} className={`h-[30px] ${toneClasses.text}`} />
        </div>
      ) : null}
    </>
  )
  const frame = `card figure ${wide ? 'figure-wide' : ''}`
  if (to) {
    return (
      <Link to={to} className={`${frame} control-feedback hover:border-brand-300`}>
        {body}
      </Link>
    )
  }
  return <div className={frame}>{body}</div>
}

/** The figures of one page: pairs on phones, up to four across on a desktop. */
export function FigureGrid({ label, className = '', children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <section aria-label={label} className={`figures ${className}`}>
      <div className="figure-grid">{children}</div>
    </section>
  )
}

/** Placeholders shaped like a FigureGrid: one entry per card, true for a whole-row money card. */
export function FigureGridLoading({ cards, chart = false }: { cards: boolean[]; chart?: boolean }) {
  return (
    <div className="figures">
      <div className="figure-grid">
        {cards.map((wide, index) => (
          <div key={index} className={`card figure ${wide ? 'figure-wide' : ''}`}>
            <div className="flex h-[32px] items-start justify-between gap-2">
              <div className="skeleton mt-1 h-4 w-1/2" />
              <div className="skeleton size-[32px] shrink-0" />
            </div>
            <div className="flex h-[30px] items-center">
              <div className={`skeleton h-5 ${wide ? 'w-40' : 'w-12'}`} />
            </div>
            <div className="skeleton mt-1 h-4 w-3/4" />
            {chart ? <div className="skeleton mt-2 h-[30px] w-full" /> : null}
          </div>
        ))}
      </div>
    </div>
  )
}
