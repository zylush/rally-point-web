import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import {
  ANALYTICS_PRESETS,
  ANALYTICS_PRESET_LABELS,
  addDays,
  phDay,
  validateCustomRange,
} from '../../lib/analytics'
import type { AnalyticsPeriodKind, AnalyticsSelection } from '../../lib/analytics'

const PERIOD_OPTIONS: readonly AnalyticsPeriodKind[] = [...ANALYTICS_PRESETS, 'custom']

const OPTION_SHORT_LABELS: Record<AnalyticsPeriodKind, string> = {
  '24h': '24 hours',
  '7d': '7 days',
  mtd: 'Month to date',
  '30d': '30 days',
  '90d': '90 days',
  custom: 'Custom',
}

export interface PeriodSwitchProps {
  value: AnalyticsSelection
  onChange: (selection: AnalyticsSelection) => void
  /** The exact active range, e.g. "Nov 17 – Dec 16, 2026" or "Dec 15, 2026, 10:30 AM – Dec 16, 2026, 10:30 AM PHT". */
  rangeText?: string
  /** The exact comparison range, e.g. "Compared with Oct 18 – Nov 16, 2026". */
  comparisonText?: string
  /** The group's name for screen readers. */
  label?: string
}

/**
 * Period picker as one radio group (24 hours / 7 days / Month to date / 30 days / 90 days / Custom)
 * plus a Philippine calendar date range picker when Custom is active.
 */
export function PeriodSwitch({ value, onChange, rangeText, comparisonText, label = 'Period' }: PeriodSwitchProps) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const fromId = useId()
  const toId = useId()

  const defaultTo = phDay(new Date())
  const defaultFrom = addDays(defaultTo, -6)
  const [draftFrom, setDraftFrom] = useState(value.kind === 'custom' ? value.from : defaultFrom)
  const [draftTo, setDraftTo] = useState(value.kind === 'custom' ? value.to : defaultTo)

  useEffect(() => {
    if (value.kind === 'custom') {
      setDraftFrom(value.from)
      setDraftTo(value.to)
    }
  }, [value])

  const customError = value.kind === 'custom' ? validateCustomRange(draftFrom, draftTo) : null
  const customDirty = value.kind === 'custom' && (draftFrom !== value.from || draftTo !== value.to)

  const selectKind = (kind: AnalyticsPeriodKind) => {
    if (kind === 'custom') {
      const from = value.kind === 'custom' ? value.from : draftFrom
      const to = value.kind === 'custom' ? value.to : draftTo
      const valid = !validateCustomRange(from, to)
      onChange({ kind: 'custom', from: valid ? from : defaultFrom, to: valid ? to : defaultTo })
      return
    }
    onChange({ kind })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = PERIOD_OPTIONS.length - 1
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? (index + 1) % PERIOD_OPTIONS.length
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? (index + last) % PERIOD_OPTIONS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null
    if (next === null) return
    event.preventDefault()
    selectKind(PERIOD_OPTIONS[next])
    buttons.current[next]?.focus()
  }

  const onApplyCustom = (event: FormEvent) => {
    event.preventDefault()
    if (validateCustomRange(draftFrom, draftTo)) return
    onChange({ kind: 'custom', from: draftFrom, to: draftTo })
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div role="radiogroup" aria-label={label} className="segmented segmented-fit flex-wrap">
          {PERIOD_OPTIONS.map((kind, index) => {
            const checked = kind === value.kind
            return (
              <button
                key={kind}
                ref={(element) => {
                  buttons.current[index] = element
                }}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={ANALYTICS_PRESET_LABELS[kind]}
                tabIndex={checked ? 0 : -1}
                onClick={() => selectKind(kind)}
                onKeyDown={(event) => onKeyDown(event, index)}
                className="whitespace-nowrap tabular-nums"
              >
                {OPTION_SHORT_LABELS[kind]}
              </button>
            )
          })}
        </div>
        {rangeText ? (
          <div className="text-status text-muted tabular-nums">
            <p className="font-medium text-ink">{rangeText}</p>
            {comparisonText ? <p className="text-xs text-muted">{comparisonText}</p> : null}
          </div>
        ) : null}
      </div>

      {value.kind === 'custom' ? (
        <form onSubmit={onApplyCustom} className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-slate-50/70 p-3">
          <div className="flex flex-col gap-1">
            <label htmlFor={fromId} className="text-xs font-semibold text-slate-600">
              From (PH date)
            </label>
            <input
              id={fromId}
              type="date"
              value={draftFrom}
              onChange={(event) => setDraftFrom(event.target.value)}
              className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-sm text-ink tabular-nums"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={toId} className="text-xs font-semibold text-slate-600">
              To (PH date)
            </label>
            <input
              id={toId}
              type="date"
              value={draftTo}
              onChange={(event) => setDraftTo(event.target.value)}
              className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-sm text-ink tabular-nums"
            />
          </div>
          <button type="submit" disabled={Boolean(customError) || !customDirty} className="btn-secondary">
            Apply range
          </button>
          {customError ? (
            <p role="alert" className="w-full text-xs font-semibold text-red-700">
              {customError}
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  )
}
