import { useId } from 'react'
import { Minus, Plus } from 'lucide-react'
import { RALLY_MAX_COURT_COUNT } from '../types'

export interface SelectableCourtOption {
  id: string
  name: string
  unavailable?: boolean
  unavailableLabel?: string
}

interface CourtSelectionControlProps {
  mode: 'reservation' | 'rally'
  label?: string
  countLabel?: string
  courts: SelectableCourtOption[]
  selectedCourtIds: string[]
  courtCount: number
  maxOpenFloorCourts?: number
  loading?: boolean
  disabled?: boolean
  error?: string | null
  handoffNote?: string | null
  countTestId?: string
  onChange: (next: { selectedCourtIds: string[]; courtCount: number }) => void
}

function formatGenericCourtRange(count: number): string {
  return count <= 1 ? 'Court 1' : `Court 1 – Court ${count}`
}

/**
 * Shared court picker combining a Courtly-style − / + court count stepper
 * with PR #100's "Open floor" and individual court checkboxes.
 *
 * - `reservation`: Open floor = 0 reserved courts; stepper ranges 0..available courts.
 * - `rally`: Open floor = generic Court 1..N (1..12+); picking named courts syncs stepper to selected count.
 */
export function CourtSelectionControl({
  mode,
  label = 'Courts',
  countLabel = 'Number of courts',
  courts,
  selectedCourtIds,
  courtCount,
  maxOpenFloorCourts = 12,
  loading = false,
  disabled = false,
  error = null,
  handoffNote = null,
  countTestId,
  onChange,
}: CourtSelectionControlProps) {
  const countLabelId = useId()
  const hasVenueCourts = courts.length > 0

  if (loading) {
    return (
      <fieldset className="space-y-2">
        <legend className="label">{label}</legend>
        <p className="text-body text-muted">Checking free courts…</p>
      </fieldset>
    )
  }

  const isReservation = mode === 'reservation'
  const selectableCourts = isReservation
    ? courts.filter((c) => !c.unavailable || selectedCourtIds.includes(c.id))
    : courts

  const isOpenFloor = !hasVenueCourts || selectedCourtIds.length === 0
  const minCount = isReservation ? 0 : 1
  const maxCount = isReservation
    ? selectableCourts.length
    : hasVenueCourts
      ? courts.length
      : Math.max(maxOpenFloorCourts, Math.min(courtCount, RALLY_MAX_COURT_COUNT))

  const displayCount = isReservation
    ? selectedCourtIds.length
    : isOpenFloor
      ? Math.max(1, Math.min(courtCount, maxCount))
      : Math.max(1, Math.min(selectedCourtIds.length, courts.length))

  const showStepper = isReservation ? hasVenueCourts : true

  function handleDecrease() {
    if (disabled || displayCount <= minCount) return
    if (isReservation) {
      const nextIds = selectedCourtIds.slice(0, -1)
      onChange({ selectedCourtIds: nextIds, courtCount: nextIds.length })
      return
    }
    if (isOpenFloor) {
      onChange({ selectedCourtIds: [], courtCount: Math.max(1, displayCount - 1) })
      return
    }
    const nextIds = selectedCourtIds.slice(0, -1)
    onChange({ selectedCourtIds: nextIds, courtCount: Math.max(1, nextIds.length) })
  }

  function handleIncrease() {
    if (disabled || displayCount >= maxCount) return
    if (isReservation) {
      const nextCourt = selectableCourts.find((c) => !selectedCourtIds.includes(c.id))
      if (!nextCourt) return
      const nextIds = [...selectedCourtIds, nextCourt.id]
      onChange({ selectedCourtIds: nextIds, courtCount: nextIds.length })
      return
    }
    if (isOpenFloor) {
      onChange({ selectedCourtIds: [], courtCount: Math.min(maxCount, displayCount + 1) })
      return
    }
    const nextCourt = courts.find((c) => !selectedCourtIds.includes(c.id))
    if (!nextCourt) return
    const nextIds = [...selectedCourtIds, nextCourt.id]
    onChange({ selectedCourtIds: nextIds, courtCount: nextIds.length })
  }

  function handleOpenFloorToggle() {
    if (disabled) return
    if (isReservation) {
      onChange({ selectedCourtIds: [], courtCount: 0 })
      return
    }
    onChange({ selectedCourtIds: [], courtCount: Math.max(1, displayCount) })
  }

  function handleCourtToggle(courtId: string) {
    if (disabled) return
    const exists = selectedCourtIds.includes(courtId)
    if (isReservation) {
      const nextIds = exists
        ? selectedCourtIds.filter((id) => id !== courtId)
        : [...selectedCourtIds, courtId]
      onChange({ selectedCourtIds: nextIds, courtCount: nextIds.length })
      return
    }
    if (isOpenFloor) {
      onChange({ selectedCourtIds: [courtId], courtCount: 1 })
      return
    }
    const nextIds = exists
      ? selectedCourtIds.filter((id) => id !== courtId)
      : [...selectedCourtIds, courtId]
    if (nextIds.length === 0) {
      onChange({ selectedCourtIds: [], courtCount: 1 })
      return
    }
    onChange({ selectedCourtIds: nextIds, courtCount: nextIds.length })
  }

  const selectedNames = courts
    .filter((c) => selectedCourtIds.includes(c.id))
    .map((c) => c.name)

  let helperText: string
  if (isReservation) {
    if (!hasVenueCourts) {
      helperText = 'No courts listed in Brinely for this venue — this session will run as Open floor.'
    } else if (selectedCourtIds.length === 0) {
      helperText = 'No court is reserved for this session.'
    } else {
      helperText = `${selectedCourtIds.length} ${selectedCourtIds.length === 1 ? 'court' : 'courts'} will be reserved together. If any one is taken, nothing is saved.`
    }
  } else if (!hasVenueCourts) {
    helperText = `No courts listed in Brinely for this venue — games will be labeled ${formatGenericCourtRange(displayCount)}.`
  } else if (isOpenFloor) {
    helperText = `Open floor — games will be labeled ${formatGenericCourtRange(displayCount)}.`
  } else if (handoffNote) {
    helperText = handoffNote
  } else {
    helperText = `Using ${selectedNames.join(', ')}.`
  }

  return (
    <fieldset className="space-y-2.5">
      <legend className="label">{label}</legend>

      {showStepper ? (
        <div className="space-y-1 sm:max-w-[220px]">
          <p id={countLabelId} className="text-caption font-medium text-muted">
            {countLabel}
          </p>
          <div
            role="group"
            aria-labelledby={countLabelId}
            className="inline-flex min-h-[52px] w-full items-center justify-between overflow-hidden rounded-[10px] border border-field bg-white"
          >
            <button
              type="button"
              aria-label="Decrease number of courts"
              disabled={disabled || displayCount <= minCount}
              onClick={handleDecrease}
              className="control-feedback inline-flex min-h-[52px] min-w-[52px] items-center justify-center text-ink disabled:opacity-40"
            >
              <Minus size={18} aria-hidden />
            </button>
            <span
              data-testid={countTestId}
              aria-live="polite"
              aria-label={`${displayCount} ${displayCount === 1 ? 'court' : 'courts'}`}
              className="flex-1 text-center text-subtitle font-bold tabular-nums text-ink"
            >
              {displayCount}
            </span>
            <button
              type="button"
              aria-label="Increase number of courts"
              disabled={disabled || displayCount >= maxCount}
              onClick={handleIncrease}
              className="control-feedback inline-flex min-h-[52px] min-w-[52px] items-center justify-center text-ink disabled:opacity-40"
            >
              <Plus size={18} aria-hidden />
            </button>
          </div>
        </div>
      ) : null}

      {hasVenueCourts ? (
        <div className="flex flex-wrap gap-2">
          <label
            className={`inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-[10px] border px-3 py-2 text-body ${
              isOpenFloor
                ? 'border-brand-600 bg-brand-50 font-semibold text-brand-900'
                : 'border-line bg-white text-ink'
            }`}
          >
            <input
              type="checkbox"
              checked={isOpenFloor}
              disabled={disabled}
              onChange={handleOpenFloorToggle}
            />
            <span>{isReservation ? 'Open floor (no specific court)' : 'Open floor (Court 1, Court 2…)'}</span>
          </label>
          {courts.map((court) => {
            const checked = selectedCourtIds.includes(court.id)
            const unavailable = Boolean(court.unavailable) && !checked
            return (
              <label
                key={court.id}
                className={`inline-flex min-h-12 items-center gap-2 rounded-[10px] border px-3 py-2 text-body ${
                  checked
                    ? 'border-brand-600 bg-brand-50 font-semibold text-brand-900'
                    : 'border-line bg-white text-ink'
                } ${unavailable ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled || unavailable}
                  onChange={() => handleCourtToggle(court.id)}
                />
                <span>
                  {court.name}
                  {unavailable ? ` · ${court.unavailableLabel ?? 'booked'}` : ''}
                </span>
              </label>
            )
          })}
        </div>
      ) : null}

      <p className="text-caption text-muted">{helperText}</p>
      {error ? <p role="alert" className="text-caption font-semibold text-danger">{error}</p> : null}
    </fieldset>
  )
}
