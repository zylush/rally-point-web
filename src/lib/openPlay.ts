import type { OpenPlaySession, OpenPlaySkillLevel, SkillLevel } from '../types'

export const OPEN_PLAY_LEVEL_LABELS: Record<OpenPlaySkillLevel, string> = {
  all: 'All levels',
  beginner: 'Beginner',
  novice: 'Novice',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
  other: 'Other',
}

export const OPEN_PLAY_SPECIFIC_LEVELS: OpenPlaySkillLevel[] = [
  'beginner',
  'novice',
  'intermediate',
  'advanced',
  'other',
]

export const OPEN_PLAY_PAYMENT_REFERENCE = /^[A-Za-z0-9]{6,30}$/

export function normalizeOpenPlayLevels(
  levels: OpenPlaySkillLevel[] | undefined,
  otherText: string | null | undefined,
  fallback: SkillLevel = 'all',
): { skill_levels: OpenPlaySkillLevel[]; skill_level_other: string | null; skill_level: SkillLevel } {
  const raw = levels && levels.length > 0 ? levels : [fallback]
  const unique: OpenPlaySkillLevel[] = []
  for (const lvl of raw) {
    if (!unique.includes(lvl)) unique.push(lvl)
  }
  if (unique.length === 0) {
    throw new Error('Choose at least one skill level or All levels')
  }
  if (unique.includes('all')) {
    return { skill_levels: ['all'], skill_level_other: null, skill_level: 'all' }
  }
  const trimmedOther = otherText?.trim() || null
  if (unique.includes('other')) {
    if (!trimmedOther) throw new Error('Describe the "Other" skill level')
    if (trimmedOther.length > 80) throw new Error('Custom skill level is limited to 80 characters')
  }
  const legacy: SkillLevel =
    unique.length === 1 && (unique[0] === 'beginner' || unique[0] === 'intermediate' || unique[0] === 'advanced')
      ? unique[0]
      : 'all'
  return {
    skill_levels: unique,
    skill_level_other: unique.includes('other') ? trimmedOther : null,
    skill_level: legacy,
  }
}

export function formatOpenPlayLevels(
  op: Pick<OpenPlaySession, 'skill_level' | 'skill_levels' | 'skill_level_other'>,
): string {
  const levels = op.skill_levels && op.skill_levels.length > 0 ? op.skill_levels : [op.skill_level]
  if (levels.includes('all')) return OPEN_PLAY_LEVEL_LABELS.all
  return levels
    .map((lvl) => {
      if (lvl === 'other') return op.skill_level_other?.trim() || OPEN_PLAY_LEVEL_LABELS.other
      return OPEN_PLAY_LEVEL_LABELS[lvl] ?? lvl
    })
    .join(', ')
}

export function openPlayCourtIds(op: Pick<OpenPlaySession, 'court_id' | 'court_ids' | 'courts'>): string[] {
  if (op.court_ids && op.court_ids.length > 0) return op.court_ids
  if (op.courts && op.courts.length > 0) return op.courts.map((c) => c.id)
  return op.court_id ? [op.court_id] : []
}

export function formatOpenPlayCourts(op: Pick<OpenPlaySession, 'court' | 'courts'>): string {
  if (op.courts && op.courts.length > 0) {
    return op.courts.map((c) => c.name).join(', ')
  }
  return op.court?.name ?? 'Open floor'
}

export function openPlayFeeBreakdown(fee: number) {
  const entryFee = Math.max(0, Number(fee) || 0)
  const platformFee = 0
  return {
    entryFee,
    platformFee,
    total: entryFee + platformFee,
  }
}

export function openPlaySharePath(op: Pick<OpenPlaySession, 'id' | 'club_slug'>, fallbackSlug?: string): string {
  const slug = op.club_slug || fallbackSlug || 'club'
  return `/clubs/${slug}/open/${op.id}`
}
