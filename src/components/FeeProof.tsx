import { useCallback, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { feePictureSrc } from '../lib/feePictures'
import { platformFeeApi } from '../lib/platformFeeApi'
import { useFeeLoad, type FeeLoad } from '../lib/useFeeLoad'
import { useModalDialog } from '../lib/useModalDialog'

/** Opens a payment's screenshot, or says there is none. The picture is fetched only once opened. */
export function FeeProof({
  proofIds,
  paymentId,
  label,
  forLabel,
  noneText,
  children,
}: {
  proofIds: FeeLoad<string[]>
  paymentId: string
  label: string
  /** Tells apart the buttons of a list for screen readers, such as the week or club. */
  forLabel: string
  noneText?: string
  /** What to compare the screenshot with: amount, reference. */
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  if (proofIds.data?.includes(paymentId)) {
    return (
      <>
        <button type="button" className="btn-secondary" aria-label={`${label}, ${forLabel}`} onClick={() => setOpen(true)}>{label}</button>
        {open ? <ProofDialog paymentId={paymentId} onClose={() => setOpen(false)}>{children}</ProofDialog> : null}
      </>
    )
  }
  if (proofIds.loading) return noneText ? <p className="text-body text-muted">Checking for a screenshot…</p> : null
  if (proofIds.error) {
    return (
      <>
        <p className="text-body text-muted">Could not check for a screenshot.</p>
        <button type="button" className="btn-compact" aria-label={`Check again for a screenshot, ${forLabel}`} onClick={proofIds.retry}>Check again</button>
      </>
    )
  }
  return noneText ? <p className="text-body text-muted">{noneText}</p> : null
}

function ProofDialog({ paymentId, onClose, children }: { paymentId: string; onClose: () => void; children?: ReactNode }) {
  const read = useCallback(() => platformFeeApi.proof(paymentId), [paymentId])
  const load = useFeeLoad(read)
  const [broken, setBroken] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  useModalDialog(true, { dialogRef, initialFocusRef: closeRef, onEscape: onClose, lockScroll: true })

  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-end bg-slate-900/40 sm:place-items-center" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="fee-proof-title"
        className="flex max-h-[92dvh] w-full max-w-lg flex-col rounded-t-3xl bg-white sm:rounded-3xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line p-4">
          <div className="min-w-0">
            <h2 id="fee-proof-title" className="text-subtitle font-bold text-ink">Payment screenshot</h2>
            {children}
          </div>
          <button ref={closeRef} type="button" className="btn-compact shrink-0" onClick={onClose}>Close</button>
        </div>
        {/* Focusable so the arrow keys can scroll a tall screenshot. */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4" tabIndex={0} role="group" aria-label="Screenshot">
          {load.error ? (
            <div role="alert" className="space-y-3 rounded-2xl bg-red-50 p-4 text-body font-semibold text-red-800">
              <p>Could not open the screenshot. {load.error}</p>
              <button type="button" className="btn-secondary" onClick={load.retry}>Try again</button>
            </div>
          ) : load.loading ? (
            <p role="status" className="text-body">Opening the screenshot…</p>
          ) : !load.data || broken ? (
            <p role="alert" className="text-body font-semibold text-red-800">{broken ? 'This screenshot cannot be shown.' : 'There is no screenshot for this payment.'}</p>
          ) : (
            <img src={feePictureSrc(load.data)} alt="Screenshot sent with the payment" className="h-auto w-full rounded-lg border border-line bg-white" onError={() => setBroken(true)} />
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
