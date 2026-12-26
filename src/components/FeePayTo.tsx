import { useEffect, useState } from 'react'
import { Check, Copy, Download } from 'lucide-react'
import { feePictureSrc, saveFeePicture } from '../lib/feePictures'
import type { FeeLoad } from '../lib/useFeeLoad'
import type { PlatformFeePayTo, PlatformFeeQr } from '../types'
import { QrLoadNotice } from './FeeLoadNotice'

function CopyLine({ label, value, copyText = value, numeric = false }: { label: string; value: string; copyText?: string; numeric?: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state !== 'copied') return
    const timer = window.setTimeout(() => setState('idle'), 4000)
    return () => window.clearTimeout(timer)
  }, [state])

  async function copy() {
    try {
      await navigator.clipboard.writeText(copyText)
      setState('copied')
    } catch {
      setState('failed')
    }
  }

  return (
    <div>
      <dt className="text-body text-muted">{label}</dt>
      <dd className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className={`min-w-0 flex-1 basis-40 wrap-anywhere font-bold text-ink ${numeric ? 'text-title tabular-nums' : 'text-subtitle'}`}>{value}</span>
        <button type="button" className="btn-compact" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => void copy()}>
          {state === 'copied' ? <Check size={18} aria-hidden /> : <Copy size={18} aria-hidden />}
          {state === 'copied' ? 'Copied' : 'Copy'}
        </button>
        <span role="status" className={state === 'failed' ? 'basis-full text-body font-semibold text-red-700' : 'sr-only'}>
          {state === 'copied' ? `${label} copied.` : state === 'failed' ? 'Copying did not work here. Type it into your payment app instead.' : ''}
        </span>
      </dd>
    </div>
  )
}

const qrStyle = 'mx-auto h-auto max-h-[70dvh] w-full max-w-80 rounded-xl border border-line bg-white object-contain p-2'

function UploadedQr({ qr }: { qr: PlatformFeeQr }) {
  // Tied to the picture, so a refreshed QR starts clean without remounting a focused button.
  const [brokenId, setBrokenId] = useState<string | null>(null)
  const [saved, setSaved] = useState<{ id: string; text: string } | null>(null)
  const message = saved?.id === qr.id ? saved.text : null
  const setMessage = (text: string) => setSaved({ id: qr.id, text })

  async function save() {
    setSaved(null)
    try {
      const result = await saveFeePicture(qr, 'brinely-payment-qr')
      if (result === 'downloaded') setMessage('QR picture saved. Look in your downloads or photos.')
    } catch {
      setMessage('The QR picture could not be saved. Take a screenshot of it instead.')
    }
  }

  if (brokenId === qr.id) return <p className="notice notice-warn font-semibold">The QR picture could not be shown. Use the account details instead.</p>
  return (
    <div className="space-y-2">
      <img src={feePictureSrc(qr)} alt="Brinely’s payment QR code" className={qrStyle} onError={() => setBrokenId(qr.id)} />
      <button type="button" className="btn-secondary mx-auto" onClick={() => void save()}>
        <Download size={18} aria-hidden /> Save QR picture
      </button>
      <p className="text-center text-body text-muted">On this phone? Save the picture, then choose it from your photos in your payment app.</p>
      <p role="status" className="text-center text-body font-semibold text-ink">{message}</p>
    </div>
  )
}

/** The link used before QR pictures were uploaded. The site's security policy may block showing it here. */
function LinkedQr({ url }: { url: string }) {
  const [broken, setBroken] = useState(false)
  if (!broken) return <img src={url} alt="Brinely’s payment QR code" className={qrStyle} onError={() => setBroken(true)} />
  return (
    <p className="notice notice-warn">
      The QR picture did not load here.{' '}
      <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-h-12 items-center font-semibold underline">Open the QR picture</a>
    </p>
  )
}

/** The account comes before the QR: nobody can scan the screen of the phone they are holding. */
export function PayToDetails({ payTo, qr }: { payTo: PlatformFeePayTo; qr: FeeLoad<PlatformFeeQr | null> }) {
  const picture = qr.loading || qr.error ? null : qr.data
  return (
    <div className="max-w-md space-y-4">
      <div className="space-y-2">
        {payTo.pay_to_method ? <p className="text-body"><span className="text-muted">Pay with: </span><b>{payTo.pay_to_method}</b></p> : null}
        {payTo.pay_to_name || payTo.pay_to_account ? (
          <dl className="space-y-2">
            {payTo.pay_to_name ? <CopyLine label="Account name" value={payTo.pay_to_name} /> : null}
            {payTo.pay_to_account ? (
              <CopyLine label="Account number" value={payTo.pay_to_account} copyText={payTo.pay_to_account.replace(/\s+/g, '')} numeric />
            ) : null}
          </dl>
        ) : null}
        {payTo.instructions ? <p className="text-body wrap-anywhere text-slate-600">{payTo.instructions}</p> : null}
      </div>
      <QrLoadNotice load={qr} />
      {picture ? <UploadedQr qr={picture} /> : null}
      {qr.data === null && !qr.loading && !qr.error && payTo.qr_image_url ? <LinkedQr url={payTo.qr_image_url} /> : null}
    </div>
  )
}
