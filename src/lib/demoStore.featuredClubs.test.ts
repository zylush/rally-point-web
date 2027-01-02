import { beforeEach, describe, expect, it } from 'vitest'
import { demoStore } from './demoStore'
import { DEMO_CLUB_ID, DEMO_DAVAO_CLUB_ID } from './tenant'

const asSuperadmin = () => demoStore.login('superadmin@brinely.info', 'superadmin123')
const places = () => Object.fromEntries(demoStore.publicClubs().map((club) => [club.slug, club.featured_place]))
const newClub = (n: number) =>
  demoStore.provisionClub({ name: `Extra ${n}`, slug: `extra-${n}`, city: '', address: '', contact_email: '', contact_phone: '', booking_fee: 0, court_count: 1 })

beforeEach(() => {
  demoStore.reset()
  asSuperadmin()
})

describe('featured clubs (demo)', () => {
  it('starts with Rally Point Gensan only', () => {
    expect(demoStore.platformFeaturedClubs()).toEqual([DEMO_CLUB_ID])
    expect(places()).toEqual({ 'rally-point-gensan': 1, 'rally-point-davao': null })
  })

  it('adds at the end, reorders and removes, and records each real change once', () => {
    demoStore.setClubFeatured(DEMO_DAVAO_CLUB_ID, true)
    demoStore.setClubFeatured(DEMO_DAVAO_CLUB_ID, true)
    expect(demoStore.platformFeaturedClubs()).toEqual([DEMO_CLUB_ID, DEMO_DAVAO_CLUB_ID])
    demoStore.moveFeaturedClub(DEMO_DAVAO_CLUB_ID, true)
    demoStore.moveFeaturedClub(DEMO_DAVAO_CLUB_ID, true)
    expect(places()).toEqual({ 'rally-point-gensan': 2, 'rally-point-davao': 1 })
    demoStore.setClubFeatured(DEMO_CLUB_ID, false)
    demoStore.setClubFeatured(DEMO_DAVAO_CLUB_ID, false)
    // Empty stays empty: the default club does not come back by itself.
    expect(demoStore.platformFeaturedClubs()).toEqual([])
    expect(demoStore.platformRecentActions(10).map((row) => row.action).filter((name) => name.startsWith('club.')))
      .toEqual(['club.unfeature', 'club.unfeature', 'club.feature_move', 'club.feature'])
    expect(() => demoStore.moveFeaturedClub(DEMO_CLUB_ID, true)).toThrow('This club is not featured')
  })

  it('refuses a club that is not active and more than 6 clubs', () => {
    for (let n = 1; n <= 5; n += 1) newClub(n)
    const extras = demoStore.platformClubs().filter((club) => club.slug.startsWith('extra-')).map((club) => club.club_id)
    expect(() => demoStore.setClubFeatured(extras[0], true)).toThrow('Only an active club can be featured')
    for (const id of extras) {
      demoStore.inviteClubOwner(id, 'admin@brinely.info')
      demoStore.setClubStatus(id, 'active')
      demoStore.setClubFeatured(id, true)
    }
    expect(demoStore.platformFeaturedClubs()).toHaveLength(6)
    expect(() => demoStore.setClubFeatured(DEMO_DAVAO_CLUB_ID, true)).toThrow('Up to 6 clubs can be featured. Remove one first.')
    // A suspended club keeps its place but is not shown to players.
    demoStore.setClubVisibility(extras[0], 'close', 'Closed for testing')
    expect(demoStore.platformFeaturedClubs()).toContain(extras[0])
    expect(places()['extra-1']).toBeUndefined()
  })

  it('is closed to club admins', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    expect(() => demoStore.setClubFeatured(DEMO_CLUB_ID, false)).toThrow('Platform access required')
    expect(() => demoStore.moveFeaturedClub(DEMO_CLUB_ID, false)).toThrow('Platform access required')
    expect(() => demoStore.platformFeaturedClubs()).toThrow('Platform access required')
  })
})
