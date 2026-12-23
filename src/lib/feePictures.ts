import type { FeePicture, FeePictureType } from '../types'
import { canvasToBlob, checkPhotoFile, decodePhoto } from './photos'
import { isDemoMode } from './supabase'

/** The database refuses bigger pictures (migration 20261224090000_platform_fee_qr_and_proof.sql). */
export const FEE_QR_MAX_BYTES = 1024 * 1024
export const FEE_PROOF_MAX_BYTES = 512_000

interface PictureLimits {
  maxBytes: number
  /** Which side the steps limit. A long scrolling receipt stays readable only if its width is kept. */
  side: 'longer' | 'shorter'
  /** Tried in order until the picture fits: that side in pixels, then quality. */
  steps: readonly (readonly [maxSide: number, quality: number])[]
}

const QR_LIMITS: PictureLimits = { maxBytes: FEE_QR_MAX_BYTES, side: 'longer', steps: [[1200, 0.95], [1000, 0.95], [800, 0.95]] }
const PROOF_LIMITS: PictureLimits = {
  maxBytes: FEE_PROOF_MAX_BYTES,
  side: 'shorter',
  steps: [[1080, 0.82], [1080, 0.7], [900, 0.7], [720, 0.65], [720, 0.5]],
}
// The browser demo keeps every picture in about 5 MB of local storage.
const DEMO_QR_LIMITS: PictureLimits = { maxBytes: 200_000, side: 'longer', steps: [[900, 0.95], [700, 0.95], [600, 0.9]] }
const DEMO_PROOF_LIMITS: PictureLimits = { maxBytes: 200_000, side: 'shorter', steps: [[720, 0.65], [720, 0.4]] }

/** Phones refuse to draw much larger pictures. */
const MAX_PIXELS = 12_000_000

/** The real type from the first bytes, as the database reads it; null when it is none of the three. */
export function feePictureType(base64: string): FeePictureType | null {
  let head: string
  try {
    head = atob(base64.slice(0, 16))
  } catch {
    return null
  }
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp'
  return null
}

/** Size of the picture itself, not of its longer base64 text. */
export function base64Bytes(base64: string) {
  return Math.floor((base64.length * 3) / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(new Error('This picture could not be read. Try another one.'))
    reader.readAsDataURL(blob)
  })
}

async function shrinkToFit(file: File, { maxBytes, side, steps }: PictureLimits): Promise<FeePicture | null> {
  const image = await decodePhoto(file)
  try {
    for (const [maxSide, quality] of steps) {
      const limited = side === 'longer' ? Math.max(image.width, image.height) : Math.min(image.width, image.height)
      const scale = Math.min(1, maxSide / limited)
      if (image.width * scale * image.height * scale > MAX_PIXELS) continue
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('This browser cannot prepare pictures. Try another browser.')
      // A see-through background turns black in a JPEG, which would hide a black QR code.
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.imageSmoothingQuality = 'high'
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      // Safari cannot save WebP and hands back a PNG instead.
      const webp = await canvasToBlob(canvas, 'image/webp', quality)
      const blob = webp?.type === 'image/webp' ? webp : await canvasToBlob(canvas, 'image/jpeg', quality)
      if (blob && blob.size <= maxBytes) {
        return { mime_type: blob.type as FeePictureType, image_base64: await blobToBase64(blob) }
      }
    }
    return null
  } finally {
    if ('close' in image && typeof image.close === 'function') image.close()
  }
}

/** Never cropped. A picture that already fits keeps its original bytes, so the code stays sharp. */
export async function prepareFeeQr(file: File, limits = isDemoMode ? DEMO_QR_LIMITS : QR_LIMITS): Promise<FeePicture> {
  checkPhotoFile(file)
  if (file.size <= limits.maxBytes) {
    const base64 = await blobToBase64(file)
    const type = feePictureType(base64)
    if (type) return { mime_type: type, image_base64: base64 }
  }
  const picture = await shrinkToFit(file, limits)
  if (!picture) throw new Error('This QR picture is still too large after shrinking. Try a simpler one.')
  return picture
}

/** Always redrawn, which also drops hidden details such as where a photo was taken. */
export async function prepareFeeProof(file: File, limits = isDemoMode ? DEMO_PROOF_LIMITS : PROOF_LIMITS): Promise<FeePicture> {
  checkPhotoFile(file)
  const picture = await shrinkToFit(file, limits)
  if (!picture) throw new Error('This screenshot is still too large after shrinking. Crop it to the receipt and try again.')
  return picture
}

export function feePictureSrc(picture: FeePicture) {
  return `data:${picture.mime_type};base64,${picture.image_base64}`
}

const FILE_EXTENSION: Record<FeePictureType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }

function toFile(picture: FeePicture, name: string) {
  const bytes = Uint8Array.from(atob(picture.image_base64), (char) => char.charCodeAt(0))
  return new File([bytes], `${name}.${FILE_EXTENSION[picture.mime_type]}`, { type: picture.mime_type })
}

// Only Apple's share sheet has "Save Image"; elsewhere a download reaches the phone's pictures more surely.
function isAppleTouchDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
}

export async function saveFeePicture(picture: FeePicture, name: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = toFile(picture, name)
  if (isAppleTouchDevice() && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return 'shared'
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
    }
  }
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.append(link)
  link.click()
  link.remove()
  // Some browsers start reading the blob only after the click has returned.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return 'downloaded'
}

/** The codes the submit functions raise themselves: another try with the same details gives the same answer. */
const REFUSALS = new Set(['22023', '23505', '23514', '42501', 'P0002', '28000'])

/** Whether leaving the screenshot out could get a failed payment through. */
export function canSendWithoutProof(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
  if (code === '23505') return false
  if (/picture|screenshot|proof|image/i.test(String(message ?? ''))) return true
  return !REFUSALS.has(String(code ?? ''))
}
