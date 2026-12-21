import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Eye, EyeOff } from 'lucide-react'
import { PublicFrame } from '../components/PublicFrame'
import { LoadingBlock } from '../components/Shell'
import { useAuth } from '../context/AuthContext'
import { homeFor } from '../lib/roleHome'

export function ResetPasswordPage() {
  const { user, loading, canResetPassword, updatePassword, endRecovery } = useAuth()
  const navigate = useNavigate()
  const password = useRef<HTMLInputElement>(null)
  const repeat = useRef<HTMLInputElement>(null)
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<{ field: 'password' | 'repeat'; message: string } | null>(null)

  useEffect(() => () => {
    // Header links and browser navigation also leave the form. A remount on
    // the same route (including switching clubs) is still recovery.
    if (window.location.hash !== '#/reset-password') endRecovery()
  }, [endRecovery])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || !password.current || !repeat.current) return
    const value = password.current.value
    if (value.length < 6) {
      setError({ field: 'password', message: 'Use at least 6 characters.' })
      password.current.focus()
      return
    }
    if (value !== repeat.current.value) {
      setError({ field: 'repeat', message: 'The passwords do not match. Please repeat your new password.' })
      repeat.current.focus()
      return
    }
    setError(null)
    setBusy(true)
    try {
      await updatePassword(value)
      setSaved(true)
    } catch {
      setError({ field: 'password', message: 'We could not save your password. Try a different password or try again later.' })
    } finally {
      setBusy(false)
    }
  }

  function leave() {
    endRecovery()
    navigate(user ? homeFor(user.role) : '/login', { replace: true })
  }

  if (loading) return <LoadingBlock label="Checking your reset link…" />
  return (
    <PublicFrame title="Set a new password" accountLinks="none" width="narrow">
      <div className="max-w-[440px] space-y-3.5">
        {saved ? (
          <>
            <p role="status" className="notice text-body font-semibold">Your password has been changed.</p>
            <button className="btn-primary" onClick={leave}>Continue</button>
          </>
        ) : !canResetPassword ? (
          <>
            <p role="alert" className="notice notice-error text-body font-semibold">
              This reset link has expired, has already been used or is invalid.
            </p>
            <button
              className="btn-primary"
              onClick={() => {
                endRecovery()
                navigate('/login', { replace: true, state: { mode: 'reset' } })
              }}
            >
              Request a new email
            </button>
          </>
        ) : (
          <form onSubmit={save} onInput={() => setError(null)} noValidate className="space-y-3.5">
            <div>
              <label className="label" htmlFor="password">New password</label>
              <div className="relative">
                <input
                  id="password"
                  ref={password}
                  className="input pr-14!"
                  type={visible ? 'text' : 'password'}
                  autoComplete="new-password"
                  minLength={6}
                  required
                  readOnly={busy}
                  aria-invalid={error?.field === 'password'}
                  aria-describedby={error?.field === 'password' ? 'reset-error' : 'password-rule'}
                />
                <button
                  type="button"
                  className="absolute inset-y-0 right-0 inline-flex min-h-12 min-w-12 cursor-pointer items-center justify-center rounded-[10px] text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
                  onClick={() => setVisible(!visible)}
                  aria-label={visible ? 'Hide password' : 'Show password'}
                  aria-pressed={visible}
                >
                  {visible ? <EyeOff size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
                </button>
              </div>
              <p id="password-rule" className="mt-1.5 text-body text-muted">At least 6 characters.</p>
            </div>
            <div>
              <label className="label" htmlFor="repeat">Repeat new password</label>
              <input
                id="repeat"
                ref={repeat}
                className="input"
                type={visible ? 'text' : 'password'}
                autoComplete="new-password"
                required
                readOnly={busy}
                aria-invalid={error?.field === 'repeat'}
                aria-describedby={error?.field === 'repeat' ? 'reset-error' : undefined}
              />
            </div>
            {error ? (
              <p id="reset-error" role="alert" className="notice notice-error text-body font-semibold">
                {error.message}
              </p>
            ) : null}
            <button className="btn-primary max-sm:w-full" type="submit" disabled={busy} aria-busy={busy}>
              {busy ? 'Saving…' : 'Save password'}
            </button>
            <button className="btn-secondary" type="button" disabled={busy} onClick={leave}>Cancel</button>
          </form>
        )}
      </div>
    </PublicFrame>
  )
}
