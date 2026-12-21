import { supabase } from './supabase'

/**
 * The public Storage bucket for club logos (see the club_logos migration). Each club writes only
 * in its own `<club id>/` folder; anyone holding a link can view a logo, as with court photos.
 */
export const CLUB_LOGO_BUCKET = 'club-logos'

/** File types a club admin can pick. */
export const CLUB_LOGO_ACCEPT = 'image/png,image/jpeg,image/webp'
const ACCEPTED_TYPES = CLUB_LOGO_ACCEPT.split(',')

/** Matches the bucket's file size limit. */
export const CLUB_LOGO_MAX_BYTES = 1024 * 1024
/** The saved logo is a square this many pixels on a side. */
export const CLUB_LOGO_SIZE = 512
/** The picked picture must be at least this big on its shorter side, so it stays sharp. */
export const CLUB_LOGO_MIN_SIDE = 128
const MAX_INPUT_BYTES = 20 * 1024 * 1024

export interface PreparedClubLogo {
  blob: Blob
  type: 'image/webp' | 'image/jpeg'
  ext: 'webp' | 'jpg'
}

/** The public link for a stored logo. Demo logos are already data links. */
export function clubLogoUrl(path: string): string {
  if (!supabase || path.startsWith('data:')) return path
  return supabase.storage.from(CLUB_LOGO_BUCKET).getPublicUrl(path).data.publicUrl
}

/** Checks the file as picked, before anything is decoded. */
export function checkClubLogoFile(file: File) {
  if (!ACCEPTED_TYPES.includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP picture')
  if (file.size > MAX_INPUT_BYTES) throw new Error('This picture is too large. Choose one under 20 MB.')
}

async function decode(file: File): Promise<CanvasImageSource & { width: number; height: number }> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
      /* fall back to an <img> below */
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return img
  } catch {
    throw new Error('This picture could not be opened. Try another one.')
  } finally {
    URL.revokeObjectURL(url)
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))
}

/**
 * Makes the picked picture a club logo: cropped to a square around its centre, resized to
 * 512 x 512 and saved as WebP (or JPEG where WebP is not available), so it is always square and
 * well under the 1 MB limit. A rectangle is trimmed, not stretched. Redrawing also drops hidden
 * details such as a phone's GPS location.
 */
export async function prepareClubLogo(file: File): Promise<PreparedClubLogo> {
  checkClubLogoFile(file)
  const image = await decode(file)
  const side = Math.min(image.width, image.height)
  if (side < CLUB_LOGO_MIN_SIDE) {
    if ('close' in image && typeof image.close === 'function') image.close()
    throw new Error(`This picture is too small. Choose one at least ${CLUB_LOGO_MIN_SIDE} pixels wide and tall.`)
  }
  const canvas = document.createElement('canvas')
  const target = Math.min(CLUB_LOGO_SIZE, side)
  canvas.width = target
  canvas.height = target
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot prepare pictures. Try another browser.')
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, target, target)
  if ('close' in image && typeof image.close === 'function') image.close()

  const webp = await toBlob(canvas, 'image/webp', 0.9)
  let prepared: PreparedClubLogo | null = webp?.type === 'image/webp' ? { blob: webp, type: 'image/webp', ext: 'webp' } : null
  if (!prepared) {
    // JPEG has no see-through pixels: a logo with a transparent background gets a white one.
    const flat = document.createElement('canvas')
    flat.width = target
    flat.height = target
    const flatContext = flat.getContext('2d')
    if (flatContext) {
      flatContext.fillStyle = '#ffffff'
      flatContext.fillRect(0, 0, target, target)
      flatContext.drawImage(canvas, 0, 0)
    }
    const jpeg = await toBlob(flatContext ? flat : canvas, 'image/jpeg', 0.9)
    if (jpeg) prepared = { blob: jpeg, type: 'image/jpeg', ext: 'jpg' }
  }
  if (!prepared) throw new Error('This picture could not be prepared. Try another one.')
  if (prepared.blob.size > CLUB_LOGO_MAX_BYTES) throw new Error('This picture is still over 1 MB after shrinking. Try a simpler one.')
  return prepared
}

/** The prepared logo as a data link, for the browser demo, which keeps pictures in local storage. */
export async function prepareClubLogoDataUrl(file: File): Promise<string> {
  const { blob } = await prepareClubLogo(file)
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('This picture could not be prepared. Try another one.'))
    reader.readAsDataURL(blob)
  })
}
