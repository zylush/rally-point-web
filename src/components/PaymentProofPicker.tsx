import { useEffect, useId, useRef, useState } from 'react'
import { ImagePlus, Trash2 } from 'lucide-react'
import { PHOTO_ACCEPT, checkPhotoFile } from '../lib/photos'

/**
 * Optional receipt screenshot picker used on Open Play and Tournament payment hold forms.
 * Validates file type and size client-side and shows a removable preview thumbnail.
 */
export function PaymentProofPicker({
  file,
  onChange,
  disabled = false,
  id,
}: {
  file: File | null
  onChange: (file: File | null) => void
  disabled?: boolean
  id?: string
}) {
  const autoId = useId()
  const inputId = id ?? autoId
  const inputRef = useRef<HTMLInputElement>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  function handleSelect(nextFile: File | null) {
    setError(null)
    if (!nextFile) {
      onChange(null)
      return
    }
    try {
      checkPhotoFile(nextFile)
      onChange(nextFile)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Choose a JPEG, PNG or WebP screenshot.')
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <label className="label mb-0!" htmlFor={inputId}>
          Receipt screenshot (optional)
        </label>
        <span className="text-body text-muted">Helps staff confirm faster</span>
      </div>

      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={PHOTO_ACCEPT}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => handleSelect(event.target.files?.[0] ?? null)}
      />

      {file && previewUrl ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-slate-50 p-2.5">
          <img
            src={previewUrl}
            alt="Selected receipt screenshot preview"
            className="h-16 w-16 shrink-0 rounded-lg border border-line object-cover bg-white"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-body font-semibold text-ink">{file.name}</p>
            <p className="text-body text-muted">Ready to upload with your reference</p>
          </div>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setError(null)
              if (inputRef.current) inputRef.current.value = ''
              onChange(null)
            }}
            className="btn-secondary min-h-12 gap-1.5 shrink-0"
          >
            <Trash2 size={16} aria-hidden />
            Remove
          </button>
        </div>
      ) : (
        <label
          htmlFor={inputId}
          className={`btn-secondary min-h-12 w-full justify-center gap-2 cursor-pointer ${disabled ? 'opacity-60 pointer-events-none' : ''}`}
        >
          <ImagePlus size={18} aria-hidden />
          Attach receipt screenshot
        </label>
      )}

      {error ? (
        <p role="alert" className="text-body font-semibold text-red-700">{error}</p>
      ) : null}
    </div>
  )
}
