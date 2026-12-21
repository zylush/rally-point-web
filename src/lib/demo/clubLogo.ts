import { activeClubId, clubRoleFor } from './access'
import type { DemoDB } from './model'
import { audit, findClub, requirePlatform } from './platform'
import { load, save } from './persistence'

/** Mirrors private.require_club_admin: the active club, when the signed-in person is its admin. */
function adminClub(db: DemoDB) {
  const clubId = activeClubId(db)
  if (clubRoleFor(db, db.sessionUserId, clubId) !== 'admin') throw new Error('admin access required')
  return clubId
}

/** Browser storage is small; a full demo gets a clear message instead of a crash. */
function saveWithLogo(db: DemoDB) {
  try {
    save(db)
  } catch {
    throw new Error('The demo has no room for more pictures. Remove some photos first.')
  }
}

/** Sets or clears a club's logo (a data link); the shared tail of both entry points. */
function putLogo(db: DemoDB, clubId: string, url: string | null) {
  const logos = (db.clubLogos ??= {})
  if (url) logos[clubId] = url
  else delete logos[clubId]
}

/** Mirrors the club_logos functions: admins change their own club's logo, the platform any club's (audited). */
export const clubLogoOperations = {
  /** Mirrors admin_get_club_logo. */
  clubLogo(): string | null {
    const db = load()
    return db.clubLogos?.[adminClub(db)] ?? null
  },

  /** Mirrors admin_set_club_logo with a path. */
  setClubLogo(url: string): string {
    const db = load()
    putLogo(db, adminClub(db), url)
    saveWithLogo(db)
    return url
  },

  /** Mirrors admin_set_club_logo with no path. */
  removeClubLogo(): void {
    const db = load()
    putLogo(db, adminClub(db), null)
    save(db)
  },

  /** Mirrors list_club_logos: each active club's logo by slug. */
  clubLogoLinks(): Record<string, string> {
    const db = load()
    return Object.fromEntries(
      db.clubs.filter((club) => club.is_active && db.clubLogos?.[club.id]).map((club) => [club.slug, db.clubLogos![club.id]]),
    )
  },

  /** Mirrors platform_set_club_logo: audited, and a null url clears the logo. */
  platformSetClubLogo(clubId: string, url: string | null): string | null {
    const db = load()
    const actor = requirePlatform(db)
    findClub(db, clubId)
    putLogo(db, clubId, url)
    audit(db, actor, 'club.logo_set', clubId, { cleared: url === null })
    saveWithLogo(db)
    return url
  },
}
