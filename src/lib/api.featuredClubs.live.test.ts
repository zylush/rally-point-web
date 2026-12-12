import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'

const live = vi.hoisted(() => {
  const results = new Map<string, { data: unknown; error: unknown }>()
  const rpc = vi.fn(async (name: string, _args?: unknown) => results.get(name) ?? { data: null, error: null })
  return { results, rpc }
})
vi.mock('./supabase', () => ({ isDemoMode: false, supabase: { rpc: live.rpc, from: vi.fn(), storage: { from: vi.fn() } } }))

const listing = (slug: string) => ({ slug, name: slug, city: null, address: null, cities: [], venue_count: '1', court_count: '2', min_rate: '500', min_member_rate: null })

beforeEach(() => {
  vi.clearAllMocks()
  live.results.clear()
  live.results.set('list_public_clubs', { data: [listing('one'), listing('two')], error: null })
})

describe('featured clubs (live)', () => {
  it('gives each listed club its featured place', async () => {
    live.results.set('list_featured_clubs', { data: [{ slug: 'two', place: 1 }, { slug: 'not-listed', place: 2 }], error: null })
    expect((await api.listPublicClubs()).map((club) => [club.slug, club.featured_place])).toEqual([['one', null], ['two', 1]])
  })

  it('still lists the clubs when the featured clubs cannot load', async () => {
    live.results.set('list_featured_clubs', { data: null, error: { message: 'function not found' } })
    expect((await api.listPublicClubs()).map((club) => club.featured_place)).toEqual([null, null])
  })

  it('reads the superadmin list in order and sends changes to the platform functions', async () => {
    live.results.set('platform_list_featured_clubs', { data: [{ club_id: 'b', place: 2 }, { club_id: 'a', place: 1 }], error: null })
    expect(await api.platformFeaturedClubs()).toEqual(['a', 'b'])
    await api.setClubFeatured('a', false)
    expect(live.rpc).toHaveBeenCalledWith('platform_set_club_featured', { p_club_id: 'a', p_featured: false })
    await api.moveFeaturedClub('b', true)
    expect(live.rpc).toHaveBeenCalledWith('platform_move_featured_club', { p_club_id: 'b', p_up: true })
  })

  it('passes on a refusal', async () => {
    live.results.set('platform_set_club_featured', { data: null, error: new Error('Up to 6 clubs can be featured. Remove one first.') })
    await expect(api.setClubFeatured('a', true)).rejects.toThrow('Up to 6 clubs')
  })
})
