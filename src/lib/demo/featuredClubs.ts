import { DEFAULT_CLUB_SLUG, MAX_FEATURED_CLUBS } from '../tenant'
import type { DemoDB } from './model'
import { audit, findClub, isClubHidden, requirePlatform } from './platform'
import { load, save } from './persistence'

/** Featured club ids in order; the default club alone until the superadmin changes it. */
function featuredIds(db: DemoDB): string[] {
  const ids = db.featuredClubs ?? db.clubs.filter((club) => club.slug === DEFAULT_CLUB_SLUG).map((club) => club.id)
  return ids.filter((id) => db.clubs.some((club) => club.id === id))
}

/** Mirrors list_featured_clubs: the place of an active featured club, or null. */
export function featuredPlace(db: DemoDB, clubId: string): number | null {
  // Hidden clubs keep their place but are not shown to players (list_featured_clubs).
  if (isClubHidden(db, clubId)) return null
  const index = featuredIds(db).indexOf(clubId)
  return index < 0 ? null : index + 1
}

/** Mirrors the platform featured club functions: superadmin only, audited, at most MAX_FEATURED_CLUBS. */
export const featuredClubOperations = {
  /** Mirrors platform_list_featured_clubs. */
  platformFeaturedClubs(): string[] {
    const db = load()
    requirePlatform(db)
    return featuredIds(db)
  },

  /** Mirrors platform_set_club_featured: repeating a choice changes nothing. */
  setClubFeatured(clubId: string, featured: boolean): void {
    const db = load()
    const actor = requirePlatform(db)
    const club = findClub(db, clubId)
    const ids = featuredIds(db)
    const index = ids.indexOf(clubId)
    if (featured === index >= 0) return
    if (featured) {
      if (!club.is_active) throw new Error('Only an active club can be featured')
      if (ids.length >= MAX_FEATURED_CLUBS) throw new Error(`Up to ${MAX_FEATURED_CLUBS} clubs can be featured. Remove one first.`)
      db.featuredClubs = [...ids, clubId]
      audit(db, actor, 'club.feature', clubId, { place: ids.length + 1 })
    } else {
      db.featuredClubs = ids.filter((id) => id !== clubId)
      audit(db, actor, 'club.unfeature', clubId, { place: index + 1 })
    }
    save(db)
  },

  /** Mirrors platform_move_featured_club: swaps with its neighbour; past either end nothing changes. */
  moveFeaturedClub(clubId: string, up: boolean): void {
    const db = load()
    const actor = requirePlatform(db)
    const ids = featuredIds(db)
    const from = ids.indexOf(clubId)
    if (from < 0) throw new Error('This club is not featured')
    const to = from + (up ? -1 : 1)
    if (to < 0 || to >= ids.length) return
    ids[from] = ids[to]
    ids[to] = clubId
    db.featuredClubs = ids
    audit(db, actor, 'club.feature_move', clubId, { from: from + 1, to: to + 1 })
    save(db)
  },
}
