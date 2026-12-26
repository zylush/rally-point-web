import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./supabase', () => ({ isDemoMode: false, supabase: null }))

import {
  FEE_PROOF_MAX_BYTES, FEE_QR_MAX_BYTES, base64Bytes, canSendWithoutProof, feePictureSrc, feePictureType, prepareFeeProof,
  prepareFeeQr, saveFeePicture,
} from './feePictures'
import { SAMPLE_FEE_QR_BASE64 } from './demo/sampleFeeQr'

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const pngFile = (size: number) => {
  const bytes = new Uint8Array(size)
  bytes.set(PNG)
  return new File([bytes], 'qr.png', { type: 'image/png' })
}

describe('fee picture helpers', () => {
  it('reads the real type from the first bytes', () => {
    expect(feePictureType(SAMPLE_FEE_QR_BASE64)).toBe('image/png')
    expect(feePictureType(btoa('\xff\xd8\xff\xe0rest'))).toBe('image/jpeg')
    expect(feePictureType(btoa('RIFF\x01\x02\x03\x04WEBPVP8 '))).toBe('image/webp')
    expect(feePictureType(btoa('<svg onload=alert(1)>'))).toBeNull()
    expect(feePictureType('not base64!')).toBeNull()
  })

  it('counts the decoded bytes', () => {
    for (const text of ['abc', 'abcd', 'abcde']) expect(base64Bytes(btoa(text))).toBe(text.length)
  })

  it('offers sending without the screenshot only when that could help', () => {
    const refused = (code: string, message: string) => Object.assign(new Error(message), { code })
    expect(canSendWithoutProof(new Error('Could not reach bRineLy.'))).toBe(true)
    expect(canSendWithoutProof(refused('PGRST202', 'Not available yet'))).toBe(true)
    expect(canSendWithoutProof(refused('22023', 'The screenshot is too large'))).toBe(true)
    expect(canSendWithoutProof(refused('23505', 'This reference number was already used for another payment.'))).toBe(false)
    expect(canSendWithoutProof(refused('22023', 'This week is closed. Nothing more can be paid on it.'))).toBe(false)
    expect(canSendWithoutProof(refused('P0002', 'Bill not found'))).toBe(false)
  })
})

describe('preparing pictures', () => {
  const draw = vi.fn()
  const fill = vi.fn()
  let image: { width: number; height: number; close: () => void }
  let output: (type: string, width: number) => Blob | null
  const tried: { width: number; height: number; type: string; quality: number }[] = []

  beforeEach(() => {
    draw.mockReset()
    fill.mockReset()
    tried.length = 0
    image = { width: 2400, height: 1200, close: vi.fn() }
    output = (type) => new Blob(['small'], { type })
    vi.stubGlobal('createImageBitmap', vi.fn(async () => image))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw, fillRect: fill } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback, type, quality) {
      tried.push({ width: this.width, height: this.height, type: type!, quality: quality ?? 0 })
      callback(output(type!, this.width))
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('keeps the original bytes of a QR of exactly 1 MB', async () => {
    const picture = await prepareFeeQr(pngFile(FEE_QR_MAX_BYTES))
    expect(picture.mime_type).toBe('image/png')
    expect(base64Bytes(picture.image_base64)).toBe(FEE_QR_MAX_BYTES)
    expect(draw).not.toHaveBeenCalled()
  })

  it('shrinks a larger QR to 1200 px at 0.95 without cropping it', async () => {
    const picture = await prepareFeeQr(pngFile(FEE_QR_MAX_BYTES + 1))
    expect(picture.mime_type).toBe('image/webp')
    expect(draw).toHaveBeenCalledWith(image, 0, 0, 1200, 600)
    expect(tried).toEqual([{ width: 1200, height: 600, type: 'image/webp', quality: 0.95 }])
    expect(image.close).toHaveBeenCalled()
  })

  it('redraws a small file whose content is not one of the three types', async () => {
    await prepareFeeQr(new File(['GIF89a'], 'a.png', { type: 'image/png' }))
    expect(draw).toHaveBeenCalled()
  })

  it('puts white behind the picture and saves a JPEG where WebP is not available', async () => {
    output = (type) => new Blob(['x'], { type: type === 'image/webp' ? 'image/png' : type })
    const picture = await prepareFeeProof(pngFile(50))
    expect(picture.mime_type).toBe('image/jpeg')
    expect(fill.mock.invocationCallOrder[0]).toBeLessThan(draw.mock.invocationCallOrder[0])
  })

  it('steps a screenshot down until it fits 512,000 bytes', async () => {
    output = (type, width) => new Blob([new Uint8Array(width > 1500 ? FEE_PROOF_MAX_BYTES + 1 : FEE_PROOF_MAX_BYTES)], { type })
    const picture = await prepareFeeProof(pngFile(50))
    expect(base64Bytes(picture.image_base64)).toBe(FEE_PROOF_MAX_BYTES)
    expect(tried.at(-1)).toMatchObject({ width: 1440, height: 720 })
  })

  it('keeps a long scrolling receipt at least 720 px wide, or asks for a crop', async () => {
    image = { width: 1080, height: 9000, close: vi.fn() }
    output = (type, width) => new Blob([new Uint8Array(width > 720 ? FEE_PROOF_MAX_BYTES + 1 : 10)], { type })
    await prepareFeeProof(pngFile(50))
    expect(tried.at(-1)).toMatchObject({ width: 720, height: 6000 })
    output = (type) => new Blob([new Uint8Array(FEE_PROOF_MAX_BYTES + 1)], { type })
    await expect(prepareFeeProof(pngFile(50))).rejects.toThrow('Crop it to the receipt')
    expect(Math.min(...tried.map((step) => step.width))).toBe(720)
    tried.length = 0
    image = { width: 1080, height: 40000, close: vi.fn() }
    await expect(prepareFeeProof(pngFile(50))).rejects.toThrow('Crop it to the receipt')
    expect(tried).toEqual([])
  })

  it('says so when a picture cannot be made small enough, is not a picture, or cannot be opened', async () => {
    output = (type) => new Blob([new Uint8Array(FEE_QR_MAX_BYTES + 1)], { type })
    await expect(prepareFeeProof(pngFile(50))).rejects.toThrow('still too large')
    await expect(prepareFeeQr(pngFile(FEE_QR_MAX_BYTES + 1))).rejects.toThrow('still too large')
    expect(image.close).toHaveBeenCalledTimes(2)
    await expect(prepareFeeProof(new File(['x'], 'a.pdf', { type: 'application/pdf' }))).rejects.toThrow('JPEG, PNG or WebP')
    vi.stubGlobal('createImageBitmap', undefined)
    vi.stubGlobal('Image', class { src = ''; decode() { return Promise.reject(new Error('bad')) } })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() })
    await expect(prepareFeeProof(pngFile(50))).rejects.toThrow('could not be opened')
  })
})

describe('saving the QR picture', () => {
  const picture = { mime_type: 'image/png' as const, image_base64: SAMPLE_FEE_QR_BASE64 }
  const clicks: { href: string; download: string }[] = []
  const share = vi.fn()

  function useDevice(userAgent: string) {
    vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 5, canShare: () => true, share })
  }

  beforeEach(() => {
    clicks.length = 0
    share.mockReset().mockResolvedValue(undefined)
    URL.createObjectURL = vi.fn(() => 'blob:qr')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicks.push({ href: this.href, download: this.download }) })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('downloads the picture from a blob, not from the data link', async () => {
    useDevice('Mozilla/5.0 (Linux; Android 15)')
    expect(await saveFeePicture(picture, 'brinely-qr')).toBe('downloaded')
    expect(clicks).toEqual([{ href: 'blob:qr', download: 'brinely-qr.png' }])
    expect(share).not.toHaveBeenCalled()
    expect(feePictureSrc(picture)).toMatch(/^data:image\/png;base64,iVBOR/)
  })

  it('uses the share sheet on an iPhone, respects a cancel, and downloads when sharing fails', async () => {
    useDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)')
    expect(await saveFeePicture(picture, 'qr')).toBe('shared')
    expect(share.mock.calls[0][0].files[0]).toMatchObject({ name: 'qr.png', type: 'image/png' })
    share.mockRejectedValueOnce(new DOMException('closed', 'AbortError'))
    expect(await saveFeePicture(picture, 'qr')).toBe('cancelled')
    expect(clicks).toEqual([])
    share.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'))
    expect(await saveFeePicture(picture, 'qr')).toBe('downloaded')
  })
})
