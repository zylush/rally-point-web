import type { Court, OpenPlaySession } from '../types'

/** Court ids reserved for an open play session, falling back to the legacy single court_id. */
export function openPlayCourtIds(op: Pick<OpenPlaySession, 'court_id' | 'court_ids' | 'courts'>): string[] {
  if (op.court_ids && op.court_ids.length > 0) return op.court_ids
  if (op.courts && op.courts.length > 0) return op.courts.map((c) => c.id)
  return op.court_id ? [op.court_id] : []
}

/** Human label for every court an open play session uses ("Court 1, Court 2"). */
export function formatOpenPlayCourts(
  op: Pick<OpenPlaySession, 'court' | 'courts' | 'court_id' | 'court_ids'>,
  knownCourts: readonly Court[] = [],
): string {
  if (op.courts && op.courts.length > 0) return op.courts.map((c) => c.name).join(', ')
  const ids = openPlayCourtIds(op)
  const names = ids
    .map((id) => knownCourts.find((c) => c.id === id)?.name)
    .filter((name): name is string => Boolean(name))
  if (names.length > 0) return names.join(', ')
  return op.court?.name ?? 'Open floor'
}
