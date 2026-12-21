import type { ReactNode } from 'react'

// Small form pieces shared by the business profile cards.

export function SectionTitle({ id, hint, children }: { id: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      {/* Focusable from code, so focus has somewhere to land when the item it was on is removed. */}
      <h2 id={id} className="scroll-mt-36 text-title font-semibold text-ink" tabIndex={-1}>{children}</h2>
      {hint ? <p className="text-body text-muted">{hint}</p> : null}
    </div>
  )
}

/** Waits while any save is running; shows "Saving…" only on the one that is. */
export function SaveButton({ busy, name, children }: { busy: string | null; name: string; children: ReactNode }) {
  const mine = busy === name
  return (
    <button type="submit" className="btn-primary max-sm:w-full" disabled={busy !== null} aria-busy={mine}>
      {mine ? 'Saving…' : children}
    </button>
  )
}

export function TextField({
  id, label, value, onChange, type = 'text', placeholder, max, required, inputMode, list,
}: {
  id: string
  label: string
  value: string | null
  onChange: (value: string | null) => void
  type?: 'text' | 'tel' | 'email' | 'url' | 'number'
  placeholder?: string
  max?: number
  required?: boolean
  inputMode?: 'decimal' | 'tel' | 'email' | 'url' | 'text'
  list?: string
}) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input"
        type={type}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        maxLength={type === 'number' ? undefined : max}
        required={required}
        inputMode={inputMode}
        list={list}
        {...(type === 'number' ? { min: 0, max: 100000, step: '0.01' } : {})}
      />
    </div>
  )
}

export function TextArea({
  id, label, value, onChange, max, rows = 4, placeholder, hint,
}: {
  id: string
  label: string
  value: string | null
  onChange: (value: string | null) => void
  max: number
  rows?: number
  placeholder?: string
  /** A short line under the label, read out with the field. */
  hint?: string
}) {
  const length = (value ?? '').length
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      {hint ? <p id={`${id}-hint`} className="mb-1 text-body text-muted">{hint}</p> : null}
      <textarea
        id={id}
        className="input"
        rows={rows}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
        maxLength={max}
        placeholder={placeholder}
        aria-describedby={hint ? `${id}-hint ${id}-count` : `${id}-count`}
      />
      <p id={`${id}-count`} className="mt-1 text-status text-muted">{length.toLocaleString()} of {max.toLocaleString()} characters</p>
    </div>
  )
}

export function ActiveToggle({ id, checked, onChange, hint }: { id: string; checked: boolean; onChange: (value: boolean) => void; hint: string }) {
  return (
    <label htmlFor={id} className="flex min-h-12 max-w-[440px] items-center gap-3 py-1 text-body">
      <input id={id} type="checkbox" className="h-5 w-5" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="flex-1">
        <span className="font-semibold">Show on club page</span>
        <span className="block text-muted">{hint}</span>
      </span>
    </label>
  )
}

export function FormButtons({ saving, onCancel, label }: { saving: boolean; onCancel: () => void; label: string }) {
  return (
    <div className="action-row">
      <button type="submit" className="btn-primary max-sm:flex-1" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : label}</button>
      <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>Cancel</button>
    </div>
  )
}

/** One thing the club lists, with its actions beside it (or on the line below, on a phone). */
export function ManageRow({ media, title, shown, meta, children }: {
  media?: ReactNode
  title: string
  shown: boolean
  /** Short facts under the name; empty ones are left out. */
  meta: (string | null | undefined)[]
  children: ReactNode
}) {
  const facts = meta.filter(Boolean)
  return (
    <div className="manage-row">
      <div className="manage-row-text">
        {media}
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 text-subtitle font-semibold text-ink wrap-anywhere">
            {title} <HiddenPill shown={shown} />
          </p>
          {facts.length ? <p className="text-body text-slate-700 wrap-anywhere">{facts.join(' · ')}</p> : null}
        </div>
      </div>
      <div className="manage-row-actions">{children}</div>
    </div>
  )
}

export function HiddenPill({ shown }: { shown: boolean }) {
  return shown ? null : <span className="pill pill-warn whitespace-nowrap">Hidden</span>
}
