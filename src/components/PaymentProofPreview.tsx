import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Image as ImageIcon, Loader2, X } from 'lucide-react'
import { resolvePaymentProofUrl } from '../lib/photos'
import { useModalDialog } from '../lib/useModalDialog'

/**
 * Displays a compact link/button for an attached payment receipt screenshot and opens
 * an accessible lightbox modal to inspect the full image clearly.
 */
export function PaymentProofPreview({
  path,
  label = 'Payment receipt',
}: {
  path?: string | null
  label?: string
}) {
  const [url, setUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setUrl(null)
    setFailed(false)
    setOpen(false)
    if (!path) return
    if (path.startsWith('data:')) {
      setUrl(path)
      return
    }
    let active = true
    setLoading(true)
    resolvePaymentProofUrl(path)
      .then((resolved) => {
        if (!active) return
        if (resolved) setUrl(resolved)
        else setFailed(true)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [path])

  useModalDialog(open, {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: () => setOpen(false),
    lockScroll: true,
  })

  if (!path) return null

  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      {loading ? (
        <span className="inline-flex min-h-12 items-center gap-1.5 text-body text-muted">
          <Loader2 size={16} className="animate-spin" aria-hidden />
          Loading receipt…
        </span>
      ) : failed || !url ? (
        <span className="text-body text-muted">Receipt attached (unavailable to preview).</span>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="btn-secondary min-h-12 gap-2"
        >
          <img
            src={url}
            alt=""
            className="h-7 w-7 rounded object-cover border border-line"
            aria-hidden
          />
          <ImageIcon size={16} className="shrink-0" aria-hidden />
          View receipt
        </button>
      )}

      {open && url ? createPortal(
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/70 sm:items-center sm:p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false)
          }}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            tabIndex={-1}
            className="play-dialog rounded-t-3xl sm:rounded-2xl max-w-xl"
          >
            <div className="play-dialog-head">
              <h2 className="text-title font-bold text-ink">{label}</h2>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close receipt preview"
                className="control-feedback inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink"
              >
                <X size={20} aria-hidden />
              </button>
            </div>
            <div className="play-dialog-body flex items-center justify-center bg-slate-50 rounded-xl p-2">
              <img
                src={url}
                alt={label}
                className="max-h-[70vh] w-auto max-w-full rounded-lg object-contain"
              />
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  )
}
