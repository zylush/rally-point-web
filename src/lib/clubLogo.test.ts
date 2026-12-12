import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLUB_LOGO_MAX_BYTES, CLUB_LOGO_SIZE, checkClubLogoFile, clubLogoUrl, prepareClubLogo } from './clubLogo'

vi.mock('./supabase', () => ({
  supabase: { storage: { from: () => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.example/club-logos/${path}` } }) }) } },
}))

const png = (size = 10) => new File([new Uint8Array(size)], 'logo.png', { type: 'image/png' })

describe('club logo files', () => {
  it('links stored logos publicly and passes demo data links through', () => {
    expect(clubLogoUrl('club/a.webp')).toBe('https://cdn.example/club-logos/club/a.webp')
    expect(clubLogoUrl('data:image/webp;base64,AAAA')).toBe('data:image/webp;base64,AAAA')
  })

  it('accepts only PNG, JPEG and WebP', () => {
    expect(() => checkClubLogoFile(png())).not.toThrow()
    expect(() => checkClubLogoFile(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))).not.toThrow()
    expect(() => checkClubLogoFile(new File(['x'], 'a.webp', { type: 'image/webp' }))).not.toThrow()
    expect(() => checkClubLogoFile(new File(['x'], 'a.gif', { type: 'image/gif' }))).toThrow('Choose a PNG, JPEG or WebP picture')
    expect(() => checkClubLogoFile(new File(['x'], 'a.svg', { type: 'image/svg+xml' }))).toThrow('Choose a PNG, JPEG or WebP picture')
  })
})

describe('prepareClubLogo', () => {
  const draw = vi.fn()
  let webpOutput: Blob | null
  let jpegOutput: Blob | null
  let image: { width: number; height: number; close: () => void }

  beforeEach(() => {
    draw.mockReset()
    webpOutput = new Blob(['w'], { type: 'image/webp' })
    jpegOutput = new Blob(['j'], { type: 'image/jpeg' })
    image = { width: 1000, height: 600, close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => image))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: draw,
      fillRect: vi.fn(),
      imageSmoothingQuality: 'low',
      fillStyle: '',
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (callback, type) {
      callback(type === 'image/webp' ? webpOutput : jpegOutput)
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('crops a wide picture to a centred square and saves it as a 512 px WebP', async () => {
    const prepared = await prepareClubLogo(png())
    expect(prepared).toMatchObject({ type: 'image/webp', ext: 'webp' })
    // The shorter side (600) is the square; 200 px come off each side of the long one.
    expect(draw).toHaveBeenCalledWith(image, 200, 0, 600, 600, 0, 0, CLUB_LOGO_SIZE, CLUB_LOGO_SIZE)
    expect(image.close).toHaveBeenCalled()
  })

  it('crops a tall picture around its centre', async () => {
    image.width = 600
    image.height = 1000
    await prepareClubLogo(png())
    expect(draw).toHaveBeenCalledWith(image, 0, 200, 600, 600, 0, 0, CLUB_LOGO_SIZE, CLUB_LOGO_SIZE)
  })

  it('never makes a small picture bigger', async () => {
    image.width = 300
    image.height = 300
    await prepareClubLogo(png())
    expect(draw).toHaveBeenCalledWith(image, 0, 0, 300, 300, 0, 0, 300, 300)
  })

  it('falls back to JPEG where the browser cannot save WebP', async () => {
    webpOutput = new Blob(['p'], { type: 'image/png' })
    expect(await prepareClubLogo(png())).toMatchObject({ type: 'image/jpeg', ext: 'jpg' })
  })

  it('refuses a picture too small to stay sharp', async () => {
    image.width = 100
    image.height = 400
    await expect(prepareClubLogo(png())).rejects.toThrow('too small')
    expect(image.close).toHaveBeenCalled()
  })

  it('refuses a result over the 1 MB limit, and a browser that cannot draw', async () => {
    webpOutput = new Blob([new Uint8Array(CLUB_LOGO_MAX_BYTES + 1)], { type: 'image/webp' })
    await expect(prepareClubLogo(png())).rejects.toThrow('over 1 MB')
    webpOutput = null
    jpegOutput = null
    await expect(prepareClubLogo(png())).rejects.toThrow('could not be prepared')
  })

  it('refuses a file type that is not allowed before opening it', async () => {
    await expect(prepareClubLogo(new File(['x'], 'a.gif', { type: 'image/gif' }))).rejects.toThrow('Choose a PNG, JPEG or WebP picture')
    expect(createImageBitmap).not.toHaveBeenCalled()
  })
})
