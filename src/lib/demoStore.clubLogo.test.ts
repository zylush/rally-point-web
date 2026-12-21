import { beforeEach, describe, expect, it } from 'vitest'
import { demoStore } from './demoStore'
import { setActiveClubId } from './clubContext'
import { DEMO_CLUB_ID, DEMO_DAVAO_CLUB_ID } from './tenant'

const logo = (n: number) => `data:image/webp;base64,${n}`

function asGensanAdmin() {
  setActiveClubId(DEMO_CLUB_ID)
  demoStore.login('admin@brinely.info', 'admin123')
}

describe('demo club logo (mirrors the club_logos functions)', () => {
  beforeEach(() => {
    localStorage.clear()
    setActiveClubId(null)
    demoStore.reset()
  })

  it('starts with no logo, so every screen shows the initials badge', () => {
    asGensanAdmin()
    expect(demoStore.clubLogo()).toBeNull()
    expect(demoStore.publicClubs().every((club) => !club.logo_url)).toBe(true)
    expect(demoStore.publicClub('rally-point-gensan')?.logo_url).toBeUndefined()
    expect(demoStore.myClubs(demoStore.currentUser()!.id).every((club) => !club.logo_url)).toBe(true)
  })

  it('lets a club admin set, replace and remove their own club logo', () => {
    asGensanAdmin()
    demoStore.setClubLogo(logo(1))
    expect(demoStore.clubLogo()).toBe(logo(1))
    demoStore.setClubLogo(logo(2))
    expect(demoStore.clubLogo()).toBe(logo(2))
    demoStore.removeClubLogo()
    expect(demoStore.clubLogo()).toBeNull()
  })

  it('shows the logo wherever the club shows: header, Find a court, club page, public club, TV board', () => {
    asGensanAdmin()
    demoStore.setClubLogo(logo(1))
    const user = demoStore.currentUser()!
    expect(demoStore.myClubs(user.id).find((club) => club.club_id === DEMO_CLUB_ID)?.logo_url).toBe(logo(1))
    expect(demoStore.publicClubs().find((club) => club.slug === 'rally-point-gensan')?.logo_url).toBe(logo(1))
    expect(demoStore.publicClubDetail('rally-point-gensan')?.logo_url).toBe(logo(1))
    expect(demoStore.publicClub('rally-point-gensan')?.logo_url).toBe(logo(1))
    // Another club is untouched.
    expect(demoStore.publicClubs().find((club) => club.slug === 'rally-point-davao')?.logo_url).toBeUndefined()
    expect(demoStore.clubLogoLinks()).toEqual({ 'rally-point-gensan': logo(1) })
  })

  it('keeps clubs apart: an admin changes only the club they run, and staff cannot change it', () => {
    asGensanAdmin()
    demoStore.setClubLogo(logo(1))
    demoStore.logout()

    setActiveClubId(DEMO_DAVAO_CLUB_ID)
    demoStore.login('davao.admin@brinely.info', 'davao123')
    expect(demoStore.clubLogo()).toBeNull()
    demoStore.setClubLogo(logo(2))
    expect(demoStore.clubLogo()).toBe(logo(2))
    expect(demoStore.clubLogoLinks()).toEqual({ 'rally-point-gensan': logo(1), 'rally-point-davao': logo(2) })
    // Choosing Gensan's header does not make them its admin.
    setActiveClubId(DEMO_CLUB_ID)
    expect(() => demoStore.setClubLogo(logo(3))).toThrow('admin access required')
    expect(() => demoStore.removeClubLogo()).toThrow('admin access required')
    demoStore.logout()

    setActiveClubId(DEMO_CLUB_ID)
    demoStore.login('staff@brinely.info', 'staff123')
    expect(() => demoStore.clubLogo()).toThrow('admin access required')
    expect(() => demoStore.setClubLogo(logo(3))).toThrow('admin access required')
  })

  it('lets only the platform account change any club logo, and audits it', () => {
    setActiveClubId(null)
    demoStore.login('admin@brinely.info', 'admin123')
    expect(() => demoStore.platformSetClubLogo(DEMO_DAVAO_CLUB_ID, logo(1))).toThrow('Platform access required')
    demoStore.logout()

    demoStore.login('superadmin@brinely.info', 'superadmin123')
    expect(demoStore.platformSetClubLogo(DEMO_DAVAO_CLUB_ID, logo(1))).toBe(logo(1))
    expect(demoStore.clubLogoLinks()).toEqual({ 'rally-point-davao': logo(1) })
    expect(() => demoStore.platformSetClubLogo('club_unknown', logo(1))).toThrow('Club not found')
    demoStore.platformSetClubLogo(DEMO_DAVAO_CLUB_ID, null)
    expect(demoStore.clubLogoLinks()).toEqual({})
    const entries = demoStore.get().auditLog.filter((row) => row.action === 'club.logo_set')
    expect(entries.map((row) => row.details)).toEqual([{ cleared: true }, { cleared: false }])
    expect(entries.every((row) => row.club_id === DEMO_DAVAO_CLUB_ID)).toBe(true)
  })

  it('does not list the logo of a club that is not active', () => {
    asGensanAdmin()
    demoStore.setClubLogo(logo(1))
    const db = demoStore.get()
    db.clubs.find((club) => club.id === DEMO_CLUB_ID)!.is_active = false
    demoStore.set(db)
    expect(demoStore.clubLogoLinks()).toEqual({})
  })
})
