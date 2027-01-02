import { afterEach, describe, expect, it, vi } from 'vitest'
import { MIN_FORM_FILL_MS, captchaEnabled, elapsedSince, submittedTooFast, turnstileSiteKey } from './botProtection'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('CAPTCHA configuration', () => {
  it('is off when no Turnstile site key is set', () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '')
    expect(turnstileSiteKey()).toBe('')
    expect(captchaEnabled(false)).toBe(false)
  })

  it('is off in demo mode even with a site key', () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '0x-test-site-key')
    expect(captchaEnabled(true)).toBe(false)
  })

  it('is on in live mode when a site key is set', () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', ' 0x-test-site-key ')
    expect(turnstileSiteKey()).toBe('0x-test-site-key')
    expect(captchaEnabled(false)).toBe(true)
  })
})

describe('minimum time on a form', () => {
  it('treats a form sent in under 3 seconds as too fast', () => {
    expect(submittedTooFast(1_000, 1_000 + MIN_FORM_FILL_MS - 1)).toBe(true)
    expect(submittedTooFast(1_000, 1_000 + MIN_FORM_FILL_MS)).toBe(false)
  })

  it('never reports a negative time', () => {
    expect(elapsedSince(5_000, 4_000)).toBe(0)
  })
})
