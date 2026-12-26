import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from '../context/AuthProvider'
import * as csv from '../lib/csv'
import { RallyRunnerPage } from './RallyRunner'
import { RallyWatchPage } from './RallyWatch'
import { demoStore } from '../lib/demoStore'

describe('Phase 4 Rally runner & public Watch board', () => {
  beforeEach(() => {
    demoStore.reset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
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

  it('rejects voided match scoring, duplicate/ended-session matches, and blank score submission in RallyRunnerPage', async () => {
    const user = userEvent.setup()
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Validation Night',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })
    for (const name of ['Ana Reyes', 'Ben Cruz']) {
      demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: name, payment_method: 'comped' })
    }
    const started = demoStore.startOrUpdateRally(op.id, {
      mode: 'fair_rotation',
      team_size: 1,
      scoring_target: 11,
      kotc_streak_cap: 3,
      skill_balanced: false,
      counts_for_rating: false,
      court_ids: [],
    })
    expect(() => demoStore.createRallyMatches(op.id, [
      {
        court_name: 'Court 1',
        team_a_player_ids: [started.players[0].id],
        team_b_player_ids: [started.players[0].id],
      },
    ])).toThrow(/twice/i)

    const withMatch = demoStore.createRallyMatches(op.id, [
      {
        court_name: 'Court 1',
        team_a_player_ids: [started.players[0].id],
        team_b_player_ids: [started.players[1].id],
      },
    ])
    const matchId = withMatch.matches[0].id

    render(
      <MemoryRouter initialEntries={[`/open-play/${op.id}/rally`]}>
        <AuthProvider>
          <Routes>
            <Route path="/open-play/:openPlayId/rally" element={<RallyRunnerPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    const finishBtn = await screen.findByRole('button', { name: 'Finish game' })
    await user.click(finishBtn)
    expect(await screen.findByRole('alert')).toHaveTextContent(/Enter both final scores/i)
    expect(demoStore.getRallyState(op.id).matches[0].status).toBe('playing')

    const downloadSpy = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {})
    await user.click(screen.getByRole('button', { name: /Export CSV/i }))
    expect(downloadSpy).toHaveBeenCalledWith(
      'brinely-rally-point-gensan-rally-validation-night.csv',
      expect.any(String),
    )

    demoStore.voidRallyMatch(matchId)
    expect(() => demoStore.recordRallyScore(matchId, 11, 5)).toThrow(/voided/i)

    demoStore.endRallySession(op.id)
    expect(() => demoStore.createRallyMatches(op.id, [
      {
        court_name: 'Court 1',
        team_a_player_ids: [started.players[0].id],
        team_b_player_ids: [started.players[1].id],
      },
    ])).toThrow(/ended/i)
  })
})
