import type { Court, OpenPlaySession } from '../types'

/** Court ids reserved for an open play session, falling back to the legacy single court_id. */
export function openPlayCourtIds(op: Pick<OpenPlaySession, 'court_id' | 'court_ids' | 'courts'>): string[] {
  if (op.court_ids && op.court_ids.length > 0) return op.court_ids
  if (op.courts && op.courts.length > 0) return op.courts.map((c) => c.id)
  return op.court_id ? [op.court_id] : []
}

/** Human label for every court an open play session uses ("Court 1, Court 2"). */
export function formatOpenPlayCourts(
  op: Pick<OpenPlaySession, 'court' | 'courts' | 'court_id' | 'court_ids' | 'custom_place_name' | 'venue_name' | 'is_player_hosted'>,
  knownCourts: readonly Court[] = [],
): string {
  if (op.courts && op.courts.length > 0) return op.courts.map((c) => c.name).join(', ')
  const ids = openPlayCourtIds(op)
  const names = ids
    .map((id) => knownCourts.find((c) => c.id === id)?.name)
    .filter((name): name is string => Boolean(name))
  if (names.length > 0) return names.join(', ')
  if (op.court?.name) return op.court.name
  if (op.is_player_hosted || op.custom_place_name) {
    return op.custom_place_name || op.venue_name || 'Open floor'
  }
  return 'Open floor'
}

/**
 * Converts a Philippine-time date and HH:MM start/end pair into ISO timestamps.
 * When `endHHMM <= startHHMM`, rolls `end_at` onto the next calendar day.
 */
export function phRangeCrossMidnightISO(
  dateYmd: string,
  startHHMM: string,
  endHHMM: string,
): { start_at: string; end_at: string; crossesMidnight: boolean } {
  const cleanDate = dateYmd.trim()
  const cleanStart = startHHMM.trim()
  const cleanEnd = endHHMM.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    throw new Error('Choose a valid date.')
  }
  if (!/^\d{2}:\d{2}$/.test(cleanStart) || !/^\d{2}:\d{2}$/.test(cleanEnd)) {
    throw new Error('Choose valid start and end times.')
  }
  const startDate = new Date(`${cleanDate}T${cleanStart}:00+08:00`)
  if (Number.isNaN(startDate.getTime())) {
    throw new Error('Invalid start time.')
  }
  const crossesMidnight = cleanEnd <= cleanStart
  let endDate = new Date(`${cleanDate}T${cleanEnd}:00+08:00`)
  if (crossesMidnight) {
    endDate = new Date(endDate.getTime() + 86400000)
  }
  const durationMinutes = Math.round((endDate.getTime() - startDate.getTime()) / 60000)
  if (durationMinutes < 30 || durationMinutes > 12 * 60) {
    throw new Error('Session duration must be between 30 minutes and 12 hours.')
  }
  return {
    start_at: startDate.toISOString(),
    end_at: endDate.toISOString(),
    crossesMidnight,
  }
}

/**
 * Parses either "lat, lng" or common Google Maps URL formats into validated coordinates.
 */
export function parseMapPinInput(raw: string): { lat: number; lng: number } | null {
  const text = raw.trim()
  if (!text) return null
  const patterns = [
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|ll|destination)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/,
  ]
  for (const re of patterns) {
    const match = text.match(re)
    if (!match) continue
    const lat = Number(match[1])
    const lng = Number(match[2])
    if (
      Number.isFinite(lat)
      && Number.isFinite(lng)
      && lat >= -90
      && lat <= 90
      && lng >= -180
      && lng <= 180
    ) {
      return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 }
    }
  }
  return null
}

/** Formats a PH date + time range label, adding "(next day)" when crossing midnight. */
export function formatCrossMidnightNote(startIso: string, endIso: string): boolean {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const s = new Date(startIso)
  const e = new Date(endIso)
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return false
  return fmt.format(s) !== fmt.format(e)
}
