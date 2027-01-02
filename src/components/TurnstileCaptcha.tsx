import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { isDemoMode } from '../lib/supabase'
import {
  CAPTCHA_FAILED_MESSAGE,
  captchaEnabled,
  loadTurnstile,
  turnstileSiteKey,
} from '../lib/botProtection'

export interface CaptchaHandle {
  /** Clears the used token and asks for a new check. Tokens work only once. */
  reset: () => void
}

interface Props {
  onToken: (token: string | null) => void
  /** What the check protects, for the label read by screen readers. */
  action: 'signin' | 'signup' | 'reset' | 'owner_call'
}

/**
 * Cloudflare Turnstile check. Renders nothing unless VITE_TURNSTILE_SITE_KEY is set
 * (and the app is not in demo mode), so the pages are unchanged until the key exists.
 */
export const TurnstileCaptcha = forwardRef<CaptchaHandle, Props>(function TurnstileCaptcha({ onToken, action }, ref) {
  const enabled = captchaEnabled(isDemoMode)
  const containerRef = useRef<HTMLDivElement>(null)
  const widgetId = useRef<string | null>(null)
  const onTokenRef = useRef(onToken)
  const [problem, setProblem] = useState<string | null>(null)
  onTokenRef.current = onToken

  useImperativeHandle(ref, () => ({
    reset: () => {
      onTokenRef.current(null)
      if (widgetId.current !== null) window.turnstile?.reset(widgetId.current)
    },
  }), [])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !containerRef.current) return
        widgetId.current = turnstile.render(containerRef.current, {
          sitekey: turnstileSiteKey(),
          action,
          theme: 'light',
          size: 'flexible',
          callback: (token: string) => {
            setProblem(null)
            onTokenRef.current(token)
          },
          'expired-callback': () => onTokenRef.current(null),
          'timeout-callback': () => onTokenRef.current(null),
          'error-callback': () => {
            onTokenRef.current(null)
            setProblem(CAPTCHA_FAILED_MESSAGE)
          },
        })
      })
      .catch(() => {
        if (!cancelled) setProblem(CAPTCHA_FAILED_MESSAGE)
      })
    return () => {
      cancelled = true
      if (widgetId.current !== null) {
        window.turnstile?.remove(widgetId.current)
        widgetId.current = null
      }
      onTokenRef.current(null)
    }
  }, [enabled, action])

  if (!enabled) return null
  return (
    <div className="space-y-1">
      <div ref={containerRef} aria-label="Security check" role="group" />
      {problem ? <p role="alert" className="text-body font-semibold text-danger">{problem}</p> : null}
    </div>
  )
})
