import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from '../context/AuthProvider'
import { RallyWatchPage } from './RallyWatch'
import { demoStore } from '../lib/demoStore'

describe('Phase 4 Rally runner & public Watch board', () => {
  beforeEach(() => {
    demoStore.reset()
  })

  it('syncs roster, creates matches, updates standings on score, and exposes privacy-safe watch board', async () => {
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Rally Night',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })

    // Add 4 walk-in guests
    for (const name of ['Ana Reyes', 'Ben Cruz', 'Cara Diaz', 'Dan Lim']) {
      demoStore.addOpenPlayWalkIn({
        open_play_id: op.id,
        guest_name: name,
        payment_method: 'comped',
      })
    }

    const started = demoStore.startOrUpdateRally(op.id, {
      mode: 'fair_rotation',
      team_size: 2,
      scoring_target: 11,
      kotc_streak_cap: 3,
      skill_balanced: false,
      counts_for_rating: true,
      court_ids: [],
    })
    expect(started.players).toHaveLength(4)

    const withMatch = demoStore.createRallyMatches(op.id, [
      {
        court_name: 'Court 1',
        team_a_player_ids: [started.players[0].id, started.players[1].id],
        team_b_player_ids: [started.players[2].id, started.players[3].id],
      },
    ])
    expect(withMatch.matches).toHaveLength(1)

    const scored = demoStore.recordRallyScore(withMatch.matches[0].id, 11, 6)
    expect(scored.players[0].wins).toBe(1)
    expect(scored.players[0].score_diff).toBe(5)

    // Public watch board renders without login and masks full surnames
    demoStore.logout()
    render(
      <MemoryRouter initialEntries={[`/clubs/rally-point-gensan/open-play/${op.id}/watch`]}>
        <AuthProvider>
          <Routes>
            <Route path="/clubs/:slug/open-play/:openPlayId/watch" element={<RallyWatchPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'Rally Night' })).toBeInTheDocument()
    expect(screen.getAllByText('Ana R.').length).toBeGreaterThan(0)
    expect(screen.queryByText('Ana Reyes')).not.toBeInTheDocument()
  })
})
