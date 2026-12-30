import { afterEach, describe, expect, it, vi } from 'vitest'
import { openPlayShareUrl, shareEventLink, tournamentShareUrl } from './shareLink'

describe('shareLink helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('builds hash-router URLs for open play and tournaments', () => {
    const opUrl = openPlayShareUrl('rally-point-gensan', 'op-123')
    const tourUrl = tournamentShareUrl('rally-point-gensan', 'tour-456')
    expect(opUrl).toContain('#/clubs/rally-point-gensan/open-play/op-123')
    expect(tourUrl).toContain('#/clubs/rally-point-gensan/tournaments/tour-456')
  })

  it('uses navigator.share when available and returns shared', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'share', { value: shareMock, configurable: true })

    const outcome = await shareEventLink({ title: 'Evening Play', url: 'https://example.com/#/op' })
    expect(outcome).toBe('shared')
    expect(shareMock).toHaveBeenCalledWith({
      title: 'Evening Play',
      text: undefined,
      url: 'https://example.com/#/op',
    })
  })

  it('falls back to clipboard when navigator.share is unavailable', async () => {
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    const outcome = await shareEventLink({ title: 'Cup', url: 'https://example.com/#/cup' })
    expect(outcome).toBe('copied')
    expect(writeText).toHaveBeenCalledWith('https://example.com/#/cup')
  })
})
