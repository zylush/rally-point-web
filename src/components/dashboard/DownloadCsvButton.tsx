import { Download } from 'lucide-react'

export interface DownloadCsvButtonProps {
  /** Builds the file when clicked, so nothing is computed until someone asks. */
  onDownload: () => void
  disabled?: boolean
  label?: string
}

/** "Download CSV" next to the period switch. */
export function DownloadCsvButton({ onDownload, disabled = false, label = 'Download CSV' }: DownloadCsvButtonProps) {
  return (
    <button type="button" className="btn-secondary inline-flex items-center gap-2" onClick={onDownload} disabled={disabled}>
      <Download size={18} aria-hidden />
      {label}
    </button>
  )
}
