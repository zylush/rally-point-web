import type { FeeLoad } from '../lib/useFeeLoad'
import { LoadingBlock } from './Shell'

function RetryAlert({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" className="space-y-3 rounded-2xl bg-red-50 p-4 text-base font-semibold text-red-800">
      <p>{message}</p>
      <button type="button" className="btn-secondary" onClick={retry}>Try again</button>
    </div>
  )
}

export function BillLoadNotice({ load, label }: { load: FeeLoad; label: string }) {
  if (load.error) {
    const message = load.data ? 'These bills may be out of date.' : 'Could not load the fee bills.'
    return <RetryAlert message={`${message} ${load.error}`} retry={load.retry} />
  }
  if (!load.loading) return null
  return load.data ? <p role="status" className="p-4 text-body">Updating bills…</p> : <LoadingBlock label={label} />
}

export function PayToLoadNotice({ load }: { load: FeeLoad }) {
  if (load.error) return <RetryAlert message="Could not load Brinely’s payment details." retry={load.retry} />
  return load.loading ? <p role="status" className="p-4 text-body">Loading payment details…</p> : null
}

export function QrLoadNotice({ load }: { load: FeeLoad }) {
  if (load.error) return <RetryAlert message="Could not load Brinely’s QR picture." retry={load.retry} />
  return load.loading ? <p role="status" className="p-4 text-body">Loading the QR picture…</p> : null
}
