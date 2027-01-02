import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TurnstileCaptcha } from './TurnstileCaptcha'

vi.mock('../lib/supabase', () => ({ isDemoMode: false }))

afterEach(() => {
  vi.unstubAllEnvs()
  document.querySelectorAll('script[src*="challenges.cloudflare.com"]').forEach((node) => node.remove())
})

describe('TurnstileCaptcha', () => {
  it('renders nothing and loads no script when no site key is set', () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '')
    const { container } = render(<TurnstileCaptcha onToken={vi.fn()} action="signin" />)
    expect(container).toBeEmptyDOMElement()
    expect(document.querySelector('script[src*="challenges.cloudflare.com"]')).toBeNull()
  })

  it('shows the check and loads Turnstile when a site key is set', () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '0x-test-site-key')
    render(<TurnstileCaptcha onToken={vi.fn()} action="signin" />)
    expect(screen.getByRole('group', { name: 'Security check' })).toBeInTheDocument()
    expect(document.querySelector('script[src*="challenges.cloudflare.com"]')).not.toBeNull()
  })
})
