import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from '../context/AuthProvider'
import { PlayerProfilePage } from './PlayerProfile'
import { demoStore } from '../lib/demoStore'
import { load } from '../lib/demo/persistence'
import { applyRatedMatchOutcomeInDemo } from '../lib/demo/playerStats'
import { save } from '../lib/demo/persistence'

describe('Phase 5 Player profile, quarterly season rating, streaks, badges & privacy', () => {
  beforeEach(() => {
    demoStore.reset()
  })

  it('tracks provisional rating until 10 games, awards badges, and respects privacy toggles', async () => {
    demoStore.login('member@brinely.info', 'member123')
    demoStore.updateMyPlayerProfile('user_member', {
      self_skill_level: 'intermediate',
      skill_rating_label: '3.5',
      bio: 'Love dinking at the kitchen line.',
      show_rating_publicly: true,
      show_match_history_publicly: true,
    })

    // Simulate 10 rated games so player becomes officially rated + earns badges
    const db = load()
    for (let i = 0; i < 10; i += 1) {
      applyRatedMatchOutcomeInDemo(db, ['user_member'], ['user_admin'], 'a', i === 0)
    }
    save(db)

    const stats = demoStore.getMyPlayerStats()
    expect(stats.current_season?.games_played).toBe(10)
    expect(stats.current_season?.is_rated).toBe(true)
    expect(stats.current_season?.current_win_streak).toBe(10)
    expect(stats.badges.some((b) => b.badge_code === 'rated_10')).toBe(true)
    expect(stats.badges.some((b) => b.badge_code === 'hot_streak_5')).toBe(true)
    expect(stats.badges.some((b) => b.badge_code === 'kotc_winner')).toBe(true)

    // Render public profile while rating is visible
    demoStore.logout()
    const { unmount } = render(
      <MemoryRouter initialEntries={['/players/user_member']}>
        <AuthProvider>
          <Routes>
            <Route path="/players/:userId" element={<PlayerProfilePage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'Mia M.' })).toBeInTheDocument()
    expect(screen.getByText(/Rated ·/i)).toBeInTheDocument()
    expect(screen.getByText('Officially Rated')).toBeInTheDocument()
    unmount()

    // Hide rating publicly -> public view masks it
    demoStore.login('member@brinely.info', 'member123')
    demoStore.updateMyPlayerProfile('user_member', {
      self_skill_level: 'intermediate',
      skill_rating_label: '3.5',
      bio: 'Love dinking at the kitchen line.',
      show_rating_publicly: false,
      show_match_history_publicly: false,
    })
    demoStore.logout()

    render(
      <MemoryRouter initialEntries={['/players/user_member']}>
        <AuthProvider>
          <Routes>
            <Route path="/players/:userId" element={<PlayerProfilePage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByText(/keeps their season rating private/i)).toBeInTheDocument()
  })

  it('hides platform superadmin profiles and masks bio when open play visibility is hidden', () => {
    expect(demoStore.getPublicPlayerProfile('user_superadmin')).toBeNull()

    demoStore.login('member@brinely.info', 'member123')
    demoStore.updateMyPlayerProfile('user_member', {
      self_skill_level: 'intermediate',
      skill_rating_label: '3.5',
      bio: 'Private bio text',
      show_rating_publicly: true,
      show_match_history_publicly: true,
    })
    demoStore.setMyOpenPlayPrivacy('user_member', 'hidden')
    demoStore.logout()

    const hiddenProfile = demoStore.getPublicPlayerProfile('user_member')
    expect(hiddenProfile?.is_anonymous).toBe(true)
    expect(hiddenProfile?.display_name).toBe('Anonymous player')
    expect(hiddenProfile?.bio).toBeNull()
  })
})
