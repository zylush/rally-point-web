/**
 * Bot protection for the public forms (sign-in, sign-up, password reset, owner call requests).
 *
 * CAPTCHA: Cloudflare Turnstile, shown only when VITE_TURNSTILE_SITE_KEY is set. Without the
 * key nothing is loaded or shown, and sign-in and the forms work exactly as before. The
 * matching secret lives only in the Supabase Auth settings (and, for the owner form, in the
 * owner-call-request Edge Function); it never goes in the site.
 */

export const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

/** The shortest time a person needs to fill in a public form, in milliseconds. */
export const MIN_FORM_FILL_MS = 3000

export const CAPTCHA_REQUIRED_MESSAGE = 'Please complete the security check, then try again.'
export const CAPTCHA_FAILED_MESSAGE = 'The security check did not work. Please try it again.'
export const TOO_FAST_MESSAGE = 'That was sent very quickly. Please check your details and send it again.'

export function turnstileSiteKey(): string {
  const key = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined
  return typeof key === 'string' ? key.trim() : ''
}

/** CAPTCHA is on only when a site key is configured and the app talks to a real backend. */
export function captchaEnabled(isDemo: boolean): boolean {
  return !isDemo && turnstileSiteKey() !== ''
}

/** Milliseconds since the form opened, never negative. */
export function elapsedSince(openedAt: number, now = Date.now()): number {
  return Math.max(0, Math.round(now - openedAt))
}

export function submittedTooFast(openedAt: number, now = Date.now()): boolean {
  return elapsedSince(openedAt, now) < MIN_FORM_FILL_MS
}

interface TurnstileApi {
  render: (container: HTMLElement, options: Record<string, unknown>) => string
  reset: (widgetId?: string) => void
  remove: (widgetId: string) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null

/** Loads the Turnstile script once. Resolves with the Turnstile API. */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (scriptPromise) return scriptPromise
  scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT_URL
    script.async = true
    script.defer = true
    script.onload = () => {
      if (window.turnstile) resolve(window.turnstile)
      else reject(new Error(CAPTCHA_FAILED_MESSAGE))
    }
    script.onerror = () => {
      scriptPromise = null
      script.remove()
      reject(new Error(CAPTCHA_FAILED_MESSAGE))
    }
    document.head.appendChild(script)
  })
  return scriptPromise
}
