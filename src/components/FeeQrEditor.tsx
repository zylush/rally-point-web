import { useRef, useState } from 'react'
import { feePictureSrc, prepareFeeQr } from '../lib/feePictures'
import { platformFeeApi } from '../lib/platformFeeApi'
import { errorText, type FeeLoad } from '../lib/useFeeLoad'
import { PickPhotos } from '../pages/AdminPhotos'
import type { FeePicture, PlatformFeeQr } from '../types'
import { fmtDateTime } from '../types'
import { QrLoadNotice } from './FeeLoadNotice'

const pictureStyle = 'h-auto w-full max-w-72 rounded-xl border border-line bg-white object-contain p-2'

/** The superadmin's QR picture, saved on its own so the account details form cannot change it. */
export function FeeQrEditor({
  qr,
  hasOlderLink,
  hasAccount,
  onChanged,
}: {
  qr: FeeLoad<PlatformFeeQr | null>
  hasOlderLink: boolean
  hasAccount: boolean
  /** Runs after the QR is saved or removed, to read it and the payment details again. */
  onChanged: () => void
}) {
  const titleRef = useRef<HTMLHeadingElement>(null)
  const [draft, setDraft] = useState<FeePicture | null>(null)
  const [draftBroken, setDraftBroken] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const current = qr.loading || qr.error ? null : qr.data

  async function run(label: string, action: () => Promise<string | null>) {
    if (busy) return
    setBusy(label)
    setNotice(null)
    try {
      const text = await action()
      if (text) setNotice({ tone: 'ok', text })
    } catch (error) {
      setNotice({ tone: 'error', text: errorText(error, 'That did not work. Please try again.') })
    } finally {
      setBusy(null)
    }
  }

  const pick = (files: File[]) => run('Preparing the picture…', async () => {
    const picture = await prepareFeeQr(files[0])
    setDraftBroken(false)
    setDraft(picture)
    return null
  })

  const save = (picture: FeePicture) => run('Saving the QR picture…', async () => {
    await platformFeeApi.setQr(picture)
    setDraft(null)
    titleRef.current?.focus()
    onChanged()
    return 'QR picture saved. Club admins see it now.'
  })

  function remove() {
    if (busy) return
    const after = hasAccount ? 'Club admins will see only the account details.' : 'Club admins will not see where to pay until you add an account or a new QR.'
    if (!window.confirm(`Remove Brinely’s QR picture? ${after}`)) return
    void run('Removing the QR picture…', async () => {
      await platformFeeApi.setQr(null)
      titleRef.current?.focus()
      onChanged()
      return 'QR picture removed.'
    })
  }

  return (
    <section aria-labelledby="fee-qr-title" className="mt-4 space-y-3 border-t border-line pt-4">
      <h3 id="fee-qr-title" ref={titleRef} tabIndex={-1} className="outline-none text-subtitle font-bold text-ink">QR picture</h3>
      <QrLoadNotice load={qr} />
      {draft ? (
        <div className="space-y-3">
          <p className="flex flex-wrap items-center gap-2 text-body font-semibold text-ink">
            <span className="pill pill-warn">Not saved yet</span> Scan this with your phone to check it before you save.
          </p>
          {draftBroken ? (
            <p role="alert" className="text-body font-semibold text-red-800">This picture could not be opened. Choose another one.</p>
          ) : (
            <img src={feePictureSrc(draft)} alt="New QR picture, not saved yet" className={pictureStyle} onError={() => setDraftBroken(true)} />
          )}
          <div className="action-row">
            <button type="button" className="btn-primary" disabled={draftBroken} aria-disabled={busy !== null} onClick={() => void save(draft)}>Save this QR picture</button>
            <button type="button" className="btn-secondary" aria-disabled={busy !== null} onClick={() => { if (!busy) setDraft(null) }}>Cancel</button>
          </div>
        </div>
      ) : current ? (
        <div className="space-y-2">
          <img src={feePictureSrc(current)} alt="Brinely’s current QR picture" className={pictureStyle} />
          <p className="text-body text-muted">Saved {fmtDateTime(current.updated_at)}</p>
        </div>
      ) : qr.data === null && !qr.loading && !qr.error ? (
        <p className="text-body text-slate-700">
          {hasOlderLink ? 'No picture uploaded. Club admins see an older QR link until you upload one.' : 'No QR picture yet.'}
        </p>
      ) : null}
      <div className="action-row">
        <PickPhotos label={draft ? 'Choose another picture' : current ? 'Replace QR picture' : 'Upload QR picture'} busy={busy !== null} onPick={(files) => void pick(files)} />
        {current && !draft ? (
          <button type="button" className="btn-compact btn-compact-danger" aria-disabled={busy !== null} onClick={remove}>Remove QR picture</button>
        ) : null}
      </div>
      <p className="text-body text-muted">Use the original QR picture from your payment app. It is never cropped.</p>
      <p role="status" className="text-body font-semibold text-brand-800">{busy}</p>
      {notice ? (
        <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`rounded-2xl p-3 text-body font-semibold ${notice.tone === 'error' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'}`}>
          {notice.text}
        </p>
      ) : null}
    </section>
  )
}
