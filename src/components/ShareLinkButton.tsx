import { useEffect, useState } from 'react'
import { Check, Copy, Share2 } from 'lucide-react'
import { canNativeShare, copyLinkToClipboard, shareEventLink } from '../lib/shareLink'

export function ShareLinkButton({
  url,
  title,
  text,
  compact = false,
}: {
  url: string
  title: string
  text?: string
  compact?: boolean
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'shared' | 'failed'>('idle')
  const showNativeShare = canNativeShare()

  useEffect(() => {
    if (status === 'idle') return
    const timer = window.setTimeout(() => setStatus('idle'), 3000)
    return () => window.clearTimeout(timer)
  }, [status])

  async function handleCopy() {
    const ok = await copyLinkToClipboard(url)
    setStatus(ok ? 'copied' : 'failed')
  }

  async function handleShare() {
    const result = await shareEventLink({ title, text, url })
    if (result === 'cancelled') return
    setStatus(result)
  }

  const btnClass = compact ? 'btn-compact gap-1.5 min-h-12' : 'btn-secondary gap-1.5 min-h-13'

  return (
    <div className="flex flex-wrap items-center gap-2">
      {showNativeShare ? (
        <button
          type="button"
          className={btnClass}
          onClick={() => void handleShare()}
          aria-label={`Share link for ${title}`}
        >
          <Share2 size={16} aria-hidden />
          {status === 'shared' ? 'Shared' : 'Share'}
        </button>
      ) : null}
      <button
        type="button"
        className={btnClass}
        onClick={() => void handleCopy()}
        aria-label={`Copy link for ${title}`}
      >
        {status === 'copied' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
        {status === 'copied' ? 'Link copied' : 'Copy link'}
      </button>
      <span
        role="status"
        className={status === 'failed' ? 'basis-full text-body font-semibold text-red-700' : 'sr-only'}
      >
        {status === 'copied'
          ? 'Link copied to clipboard.'
          : status === 'shared'
            ? 'Share sheet opened.'
            : status === 'failed'
              ? `Could not copy automatically. Link: ${url}`
              : ''}
      </span>
    </div>
  )
}
