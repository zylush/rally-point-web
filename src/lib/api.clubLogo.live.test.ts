import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { setActiveClubId } from './clubContext'

const live = vi.hoisted(() => {
  const clubId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const otherId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const rpcResults = new Map<string, { data: unknown; error: unknown }>()
  const upload = vi.fn(async (_path: string, _blob: Blob, _options: unknown) => ({ data: {}, error: null as unknown }))
  // Like Storage: a delete answers with the files it deleted.
  const remove = vi.fn(async (paths: string[]) => ({ data: paths.map((name) => ({ name })) as { name: string }[], error: null }))
  const exists = vi.fn(async (_path: string) => ({ data: false, error: null }))
  const getPublicUrl = vi.fn((path: string) => ({ data: { publicUrl: `https://cdn.example/club-logos/${path}` } }))
  const storageFrom = vi.fn(() => ({ upload, remove, exists, getPublicUrl }))
  const rpc = vi.fn(async (name: string) => rpcResults.get(name) ?? { data: null, error: null })
  return { clubId, otherId, rpcResults, upload, remove, exists, getPublicUrl, storageFrom, rpc }
})

vi.mock('./supabase', () => ({
  isDemoMode: false,
  supabase: { rpc: live.rpc, from: vi.fn(), storage: { from: live.storageFrom } },
}))

// jsdom cannot draw images, so the cropping step is replaced; its checks are tested in clubLogo.test.ts.
vi.mock('./clubLogo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./clubLogo')>()),
  prepareClubLogo: vi.fn(async () => ({ blob: new Blob(['x'], { type: 'image/webp' }), type: 'image/webp', ext: 'webp' })),
}))

const file = new File(['raw'], 'logo.png', { type: 'image/png' })
const logoPath = (club: string) =>
  new RegExp(`^${club}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.webp$`)

beforeEach(() => {
  vi.clearAllMocks()
  live.rpcResults.clear()
  setActiveClubId(live.clubId)
})

describe('club logo (live)', () => {
  it("uploads into the club's own folder without overwriting, then records the path", async () => {
    const result = await api.setClubLogo(file)

    expect(live.storageFrom).toHaveBeenCalledWith('club-logos')
    const [path, , options] = live.upload.mock.calls[0]
    expect(path).toMatch(logoPath(live.clubId))
    expect(options).toEqual({ contentType: 'image/webp', cacheControl: '31536000', upsert: false })
    expect(live.rpc).toHaveBeenCalledWith('admin_set_club_logo', { p_path: path })
    expect(result).toEqual({ url: `https://cdn.example/club-logos/${path}`, fileLeftBehind: false })
    // A first logo replaced nothing, so nothing is deleted.
    expect(live.remove).not.toHaveBeenCalled()
  })

  it('deletes the file the new logo replaced, and says when it could not', async () => {
    live.rpcResults.set('admin_set_club_logo', { data: `${live.clubId}/old.webp`, error: null })
    expect((await api.setClubLogo(file)).fileLeftBehind).toBe(false)
    expect(live.remove).toHaveBeenCalledWith([`${live.clubId}/old.webp`])

    // A refused delete answers with no files; the file is still there.
    live.remove.mockResolvedValueOnce({ data: [], error: null })
    live.exists.mockResolvedValueOnce({ data: true, error: null })
    expect((await api.setClubLogo(file)).fileLeftBehind).toBe(true)
  })

  it('deletes the uploaded file again when the database refuses the logo', async () => {
    live.rpcResults.set('admin_set_club_logo', { data: null, error: new Error('admin access required') })
    await expect(api.setClubLogo(file)).rejects.toThrow('admin access required')
    const [path] = live.upload.mock.calls[0]
    expect(live.remove).toHaveBeenCalledWith([path])
  })

  it('reports a failed upload and does not record anything', async () => {
    live.upload.mockResolvedValueOnce({ data: {}, error: { message: 'new row violates row-level security policy' } })
    await expect(api.setClubLogo(file)).rejects.toThrow('The logo could not be uploaded: new row violates row-level security policy')
    expect(live.rpc).not.toHaveBeenCalledWith('admin_set_club_logo', expect.anything())
  })

  it('removes the logo with no path, then deletes its file', async () => {
    live.rpcResults.set('admin_set_club_logo', { data: `${live.clubId}/old.webp`, error: null })
    expect(await api.removeClubLogo()).toEqual({ fileLeftBehind: false })
    expect(live.rpc).toHaveBeenCalledWith('admin_set_club_logo', { p_path: null })
    expect(live.remove).toHaveBeenCalledWith([`${live.clubId}/old.webp`])
  })

  it('reads the admin logo as a public link, or null for none', async () => {
    expect(await api.clubLogo()).toBeNull()
    live.rpcResults.set('admin_get_club_logo', { data: `${live.clubId}/a.webp`, error: null })
    expect(await api.clubLogo()).toBe(`https://cdn.example/club-logos/${live.clubId}/a.webp`)
  })

  it("lets the platform upload into the named club's folder, not the active one", async () => {
    await api.platformSetClubLogo(live.otherId, file)
    const [path] = live.upload.mock.calls[0]
    expect(path).toMatch(logoPath(live.otherId))
    expect(live.rpc).toHaveBeenCalledWith('platform_set_club_logo', { p_club_id: live.otherId, p_path: path })

    await api.platformSetClubLogo(live.otherId, null)
    expect(live.rpc).toHaveBeenCalledWith('platform_set_club_logo', { p_club_id: live.otherId, p_path: null })
  })

  it('merges the logos into the clubs, the public list, the club page and the public club by slug', async () => {
    live.rpcResults.set('list_club_logos', { data: [{ slug: 'club-a', logo_path: `${live.clubId}/a.webp` }, { slug: 'club-b', logo_path: null }], error: null })
    live.rpcResults.set('list_my_clubs', { data: [
      { club_id: live.clubId, slug: 'club-a', name: 'Club A', role: 'admin' },
      { club_id: live.otherId, slug: 'club-b', name: 'Club B', role: 'member' },
    ], error: null })
    const mine = await api.myClubs('user-1')
    expect(mine.map((club) => club.logo_url)).toEqual([`https://cdn.example/club-logos/${live.clubId}/a.webp`, null])

    live.rpcResults.set('get_public_club', { data: [{ id: live.clubId, slug: 'club-a', name: 'Club A' }], error: null })
    expect((await api.publicClub('club-a'))?.logo_url).toBe(`https://cdn.example/club-logos/${live.clubId}/a.webp`)

    live.rpcResults.set('list_public_clubs', { data: [
      { slug: 'club-a', name: 'Club A', cities: [], venue_count: 1, court_count: 1 },
      { slug: 'club-b', name: 'Club B', cities: [], venue_count: 1, court_count: 1 },
    ], error: null })
    expect((await api.listPublicClubs()).map((club) => club.logo_url)).toEqual([`https://cdn.example/club-logos/${live.clubId}/a.webp`, null])

    live.rpcResults.set('get_public_club_detail', { data: { slug: 'club-a', name: 'Club A', venues: [] }, error: null })
    expect((await api.publicClubDetail('club-a'))?.logo_url).toBe(`https://cdn.example/club-logos/${live.clubId}/a.webp`)
  })

  it('still shows the clubs, with initials, when the logos cannot load', async () => {
    live.rpcResults.set('list_club_logos', { data: null, error: { message: 'Could not find the function public.list_club_logos' } })
    live.rpcResults.set('list_my_clubs', { data: [{ club_id: live.clubId, slug: 'club-a', name: 'Club A', role: 'admin' }], error: null })
    expect((await api.myClubs('user-1'))[0].logo_url).toBeNull()
    live.rpc.mockImplementation(async (name: string) => {
      if (name === 'list_club_logos') throw new Error('offline')
      return live.rpcResults.get(name) ?? { data: null, error: null }
    })
    live.rpcResults.set('get_public_club', { data: [{ id: live.clubId, slug: 'club-a', name: 'Club A' }], error: null })
    expect((await api.publicClub('club-a'))?.logo_url).toBeNull()
    live.rpc.mockImplementation(async (name: string) => live.rpcResults.get(name) ?? { data: null, error: null })
  })
})
