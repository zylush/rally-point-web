/** Build shareable HashRouter URLs for Open Play sessions and Tournaments. */
function buildHashUrl(hashPath: string): string {
  const clean = hashPath.startsWith('/') ? hashPath : `/${hashPath}`
  if (typeof window === 'undefined') return `#${clean}`
  const { origin, pathname } = window.location
  return `${origin}${pathname}#${clean}`
}

export function openPlayShareUrl(clubSlug: string | null | undefined, openPlayId: string): string {
  if (!clubSlug) {
    return buildHashUrl(`/open-play/${encodeURIComponent(openPlayId)}`)
  }
  return buildHashUrl(`/clubs/${encodeURIComponent(clubSlug)}/open-play/${encodeURIComponent(openPlayId)}`)
}

export function tournamentShareUrl(clubSlug: string, tournamentId: string): string {
  return buildHashUrl(`/clubs/${encodeURIComponent(clubSlug)}/tournaments/${encodeURIComponent(tournamentId)}`)
}

export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'failed'

export function canNativeShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function'
}

export async function copyLinkToClipboard(url: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false
    await navigator.clipboard.writeText(url)
    return true
  } catch {
    return false
  }
}

export async function shareEventLink(params: {
  title: string
  text?: string
  url: string
}): Promise<ShareOutcome> {
  if (canNativeShare()) {
    try {
      await navigator.share({
        title: params.title,
        text: params.text,
        url: params.url,
      })
      return 'shared'
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
      // Fall through to clipboard copy if share API fails for another reason.
    }
  }
  return (await copyLinkToClipboard(params.url)) ? 'copied' : 'failed'
}
