import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from '../context/AuthProvider'
import * as csv from '../lib/csv'
import { api } from '../lib/api'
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

    // Public watch board renders without login, masks full surnames, and hides skill ratings
    demoStore.logout()
    const publicSnapshot = await api.publicRallyWatch('rally-point-gensan', op.id)
    expect(publicSnapshot).not.toBeNull()
    expect(publicSnapshot!.players.length).toBeGreaterThan(0)
    expect(publicSnapshot!.players.every((p) => p.skill_rating === null)).toBe(true)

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

  it('runs Open Play live side-out scoring with 1/2 server indicator, undo, finalize, and full ranking columns', async () => {
    const user = userEvent.setup()
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Live Side-Out Night',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })
    for (const name of ['Ana Reyes', 'Ben Cruz', 'Cara Diaz', 'Dan Lim']) {
      demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: name, payment_method: 'comped' })
    }
    const started = demoStore.startOrUpdateRally(op.id, {
      mode: 'fair_rotation',
      team_size: 2,
      scoring_target: 11,
      kotc_streak_cap: 3,
      skill_balanced: false,
      counts_for_rating: false,
      court_ids: [],
    })
    demoStore.createRallyMatches(op.id, [
      {
        court_name: 'Court 1',
        team_a_player_ids: [started.players[0].id, started.players[1].id],
        team_b_player_ids: [started.players[2].id, started.players[3].id],
      },
    ])

    const runnerView = render(
      <MemoryRouter initialEntries={[`/open-play/${op.id}/rally`]}>
        <AuthProvider>
          <Routes>
            <Route path="/open-play/:openPlayId/rally" element={<RallyRunnerPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    // Verify all confirmed ranking summary columns in order
    for (const col of ['Wins', 'Losses', 'Scored', 'Allowed', 'Diff', 'Ratio']) {
      expect(await screen.findByRole('columnheader', { name: col })).toBeInTheDocument()
    }

    // Start live side-out doubles -> server starts on #2 under Team A's score
    await user.click(await screen.findByRole('button', { name: 'Live score' }))
    await user.click(await screen.findByRole('button', { name: /Start live scoring/i }))
    expect(await screen.findByTestId('rally-server-a')).toHaveTextContent('2')
    expect(screen.getByTestId('rally-live-score-a')).toHaveTextContent('0')

    // Serving Team A wins 2 rallies -> 2–0, still server 2
    await user.click(screen.getByRole('button', { name: /\+1 Ana Reyes \/ Ben Cruz/i }))
    await user.click(screen.getByRole('button', { name: /\+1 Ana Reyes \/ Ben Cruz/i }))
    expect(screen.getByTestId('rally-live-score-a')).toHaveTextContent('2')
    expect(screen.getByTestId('rally-server-a')).toHaveTextContent('2')

    // Team B wins rally -> side-out to Team B Server 1
    await user.click(screen.getByRole('button', { name: /Rally won · Cara Diaz \/ Dan Lim/i }))
    expect(await screen.findByTestId('rally-server-b')).toHaveTextContent('1')
    expect(screen.getByTestId('rally-live-score-b')).toHaveTextContent('0')

    // Team A wins rally -> advances Team B to Server 2
    await user.click(screen.getByRole('button', { name: /Rally won · Ana Reyes \/ Ben Cruz/i }))
    expect(await screen.findByTestId('rally-server-b')).toHaveTextContent('2')

    // Undo brings Team B back to Server 1
    await user.click(screen.getByRole('button', { name: /Undo/i }))
    expect(await screen.findByTestId('rally-server-b')).toHaveTextContent('1')

    // Team B scores 1 point -> 2–1
    await user.click(screen.getByRole('button', { name: /\+1 Cara Diaz \/ Dan Lim/i }))
    expect(screen.getByTestId('rally-live-score-b')).toHaveTextContent('1')

    // Close modal and verify Watch board shows live score and server #1 under Team B's score
    await user.click(screen.getByRole('button', { name: /Close live scorekeeper/i }))
    runnerView.unmount()

    const watchView = render(
      <MemoryRouter initialEntries={[`/clubs/rally-point-gensan/open-play/${op.id}/watch`]}>
        <AuthProvider>
          <Routes>
            <Route path="/clubs/:slug/open-play/:openPlayId/watch" element={<RallyWatchPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('watch-server-b')).toHaveTextContent('1')
    for (const col of ['Wins', 'Losses', 'Scored', 'Allowed', 'Diff', 'Ratio']) {
      expect(screen.getByRole('columnheader', { name: col })).toBeInTheDocument()
    }
    watchView.unmount()

    // Finalize early (2–1 < target 11) requires explicit endedEarly=true and updates standings & ratio 2.00
    const liveMatchId = demoStore.getRallyState(op.id).matches[0].id
    expect(() => demoStore.finalizeRallyLiveMatch(liveMatchId)).toThrow(/Ended early/i)
    const finished = demoStore.finalizeRallyLiveMatch(liveMatchId, true)
    expect(finished.matches[0].status).toBe('completed')
    expect(finished.matches[0].ended_early).toBe(true)
    expect(finished.players[0].points_for).toBe(2)
    expect(finished.players[0].points_against).toBe(1)
    expect(finished.players[0].score_diff).toBe(1)
    expect(finished.players[0].point_ratio).toBe(2)
  })

  it('switches RallyWatchPage to Big screen court wall with privacy-safe names, server badge, waiting strip, and standings toggle', async () => {
    const user = userEvent.setup()
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Friday LED Wall',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })
    for (const name of ['Ana Reyes', 'Ben Cruz', 'Cara Diaz', 'Dan Lim', 'Eva Ramos']) {
      demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: name, payment_method: 'comped' })
    }
    const started = demoStore.startOrUpdateRally(op.id, {
      mode: 'fair_rotation',
      team_size: 2,
      scoring_target: 11,
      kotc_streak_cap: 3,
      skill_balanced: false,
      counts_for_rating: false,
      court_ids: [],
    })
    const withMatch = demoStore.createRallyMatches(op.id, [
      {
        court_name: 'Court 1',
        team_a_player_ids: [started.players[0].id, started.players[1].id],
        team_b_player_ids: [started.players[2].id, started.players[3].id],
      },
    ])
    const matchId = withMatch.matches[0].id
    demoStore.startRallyLiveScoring(matchId, { scoring_mode: 'side_out', win_by_two: true, serving_side: 'a' })
    demoStore.recordRallyLivePoint(matchId, 'rally_a')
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

    await user.click(await screen.findByRole('button', { name: 'Big screen' }))
    expect(await screen.findByLabelText('Big screen live court wall')).toBeInTheDocument()
    expect(screen.getByText('Court 1')).toBeInTheDocument()
    expect(screen.getByTestId('watch-server-a')).toHaveTextContent('Server 2')
    expect(screen.getByLabelText('Score call 1–0–2')).toBeInTheDocument()
    expect(screen.getByText(/Ana R\./)).toBeInTheDocument()
    expect(screen.queryByText(/Ana Reyes/)).not.toBeInTheDocument()
    expect(screen.getByLabelText(/Up next \(1\)/i)).toHaveTextContent('Eva R.')
    expect(screen.queryByRole('heading', { name: 'Standings' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Standings' }))
    expect(screen.getByRole('heading', { name: 'Standings' })).toBeInTheDocument()

    expect(screen.getByLabelText('Big screen live court wall')).toHaveAttribute('data-wall-theme', 'night')
    await user.click(screen.getByRole('button', { name: 'Day mode' }))
    expect(screen.getByLabelText('Big screen live court wall')).toHaveAttribute('data-wall-theme', 'day')
    await user.click(screen.getByRole('button', { name: 'Night mode' }))
    expect(screen.getByLabelText('Big screen live court wall')).toHaveAttribute('data-wall-theme', 'night')

    await user.click(screen.getByRole('button', { name: 'Standard view' }))
    expect(await screen.findByRole('button', { name: 'Big screen' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Big screen live court wall')).not.toBeInTheDocument()
  })

  it('pops a privacy-safe winner spotlight on RallyWatchPage Big screen when a match finishes', async () => {
    const user = userEvent.setup()
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Friday Spotlight Night',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })
    for (const name of ['Ana Reyes', 'Ben Cruz', 'Cara Diaz', 'Dan Lim']) {
      demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: name, payment_method: 'comped' })
    }
    const started = demoStore.startOrUpdateRally(op.id, {
      mode: 'fair_rotation',
      team_size: 2,
      scoring_target: 11,
      kotc_streak_cap: 3,
      skill_balanced: false,
      counts_for_rating: false,
      court_ids: [],
    })
    const withMatch = demoStore.createRallyMatches(op.id, [
      {
        court_id: started.available_courts[0]?.id ?? null,
        court_name: 'Court 1',
        team_a_player_ids: [started.players[0].id, started.players[1].id],
        team_b_player_ids: [started.players[2].id, started.players[3].id],
      },
    ])
    const matchId = withMatch.matches[0].id
    demoStore.startRallyLiveScoring(matchId, { scoring_mode: 'side_out', win_by_two: true, serving_side: 'a' })

    const intervalCallbacks: (() => void)[] = []
    vi.spyOn(window, 'setInterval').mockImplementation(((cb: TimerHandler) => {
      if (typeof cb === 'function') intervalCallbacks.push(cb as () => void)
      return intervalCallbacks.length as unknown as number
    }) as typeof window.setInterval)

    render(
      <MemoryRouter initialEntries={[`/clubs/rally-point-gensan/open-play/${op.id}/watch?view=wall`]}>
        <AuthProvider>
          <Routes>
            <Route path="/clubs/:slug/open-play/:openPlayId/watch" element={<RallyWatchPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    expect(await screen.findByLabelText('Big screen live court wall')).toBeInTheDocument()
    const liveCourts = screen.getByLabelText('Live courts')
    expect(await within(liveCourts).findByText(/Gensan Main|Rally Point Gensan|Rally Point Lagao/i)).toBeInTheDocument()
    expect(screen.queryByTestId('big-screen-winner-spotlight')).not.toBeInTheDocument()

    demoStore.recordRallyScore(matchId, 11, 7)

    await act(async () => {
      for (const cb of intervalCallbacks) cb()
    })

    const spotlight = await screen.findByTestId('big-screen-winner-spotlight')
    expect(within(spotlight).getByText('Court 1')).toBeInTheDocument()
    expect(within(spotlight).getByText(/Gensan Main|Rally Point Gensan|Rally Point Lagao/i)).toBeInTheDocument()
    expect(within(spotlight).getByText(/Ana R\./)).toBeInTheDocument()
    expect(within(spotlight).queryByText(/Ana Reyes/)).not.toBeInTheDocument()
    expect(within(spotlight).getByText('11')).toBeInTheDocument()
    expect(within(spotlight).getByText('7')).toBeInTheDocument()

    await user.click(within(spotlight).getByRole('button', { name: 'Dismiss winner announcement' }))
    expect(screen.queryByTestId('big-screen-winner-spotlight')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Last winner' }))
    expect(screen.getByTestId('big-screen-winner-spotlight')).toBeInTheDocument()
  })

  it('locks Open Play live scoring buttons once configured target points are won and unlocks on Undo', async () => {
    const user = userEvent.setup()
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Target Lock Night',
      start_at: start,
      end_at: end,
      capacity: 8,
      fee: 0,
      skill_level: 'all',
    })
    for (const name of ['Ana Reyes', 'Ben Cruz', 'Cara Diaz', 'Dan Lim']) {
      demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: name, payment_method: 'comped' })
    }
    const started = demoStore.startOrUpdateRally(op.id, {
      mode: 'fair_rotation',
      team_size: 2,
      scoring_target: 11,
      kotc_streak_cap: 3,
      skill_balanced: false,
      counts_for_rating: false,
      court_ids: [],
    })
    const withMatch = demoStore.createRallyMatches(op.id, [
      {
        court_name: 'Court 1',
        team_a_player_ids: [started.players[0].id, started.players[1].id],
        team_b_player_ids: [started.players[2].id, started.players[3].id],
      },
    ])
    const matchId = withMatch.matches[0].id
    demoStore.startRallyLiveScoring(matchId, { scoring_mode: 'rally', win_by_two: true, serving_side: 'a' })
    for (let i = 0; i < 10; i += 1) demoStore.recordRallyLivePoint(matchId, 'rally_a')
    for (let i = 0; i < 9; i += 1) demoStore.recordRallyLivePoint(matchId, 'rally_b')

    render(
      <MemoryRouter initialEntries={[`/open-play/${op.id}/rally`]}>
        <AuthProvider>
          <Routes>
            <Route path="/open-play/:openPlayId/rally" element={<RallyRunnerPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: /Live score/i }))
    const scoreA = await screen.findByRole('button', { name: /\+1 Ana Reyes \/ Ben Cruz/i })
    const scoreB = screen.getByRole('button', { name: /\+1 Cara Diaz \/ Dan Lim/i })
    const switchBtn = screen.getByRole('button', { name: /Switch serve/i })
    expect(scoreA).toBeEnabled()

    // 11–9 reaches target 11 with win-by-2 -> locks scoring buttons
    await user.click(scoreA)
    expect(await screen.findByRole('status')).toHaveTextContent(/Game point reached/i)
    expect(scoreA).toBeDisabled()
    expect(scoreB).toBeDisabled()
    expect(switchBtn).toBeDisabled()
    expect(screen.getByRole('button', { name: /Finish & save game/i })).toBeEnabled()

    // Undo drops back to 10–9 -> re-enables scoring buttons
    await user.click(screen.getByRole('button', { name: /^Undo$/i }))
    await user.hover(scoreA)
    expect(scoreA).toBeEnabled()
    expect(scoreB).toBeEnabled()
    expect(switchBtn).toBeEnabled()
  })

  it('uses Random Rotation label, configures custom target points and win-by rules once, and handles Ended early', async () => {
    const user = userEvent.setup()
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Rally Rules Night',
      start_at: start,
      end_at: end,
      capacity: 12,
      fee: 0,
      skill_level: 'all',
    })
    for (const name of ['Ana Reyes', 'Ben Cruz', 'Cara Diaz', 'Dan Lim', 'Eva Ramos', 'Fay Tan', 'Gus Go', 'Han Yu']) {
      demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: name, payment_method: 'comped' })
    }

    render(
      <MemoryRouter initialEntries={[`/open-play/${op.id}/rally`]}>
        <AuthProvider>
          <Routes>
            <Route path="/open-play/:openPlayId/rally" element={<RallyRunnerPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    // Renamed label
    const modeSelect = await screen.findByLabelText('Format')
    expect(within(modeSelect).getByRole('option', { name: 'Random Rotation' })).toBeInTheDocument()
    expect(within(modeSelect).queryByRole('option', { name: /Fair rotation/i })).not.toBeInTheDocument()

    // Configure 11 points, Win by 2, Side-out, 1 court (pick first named court, then Open floor)
    const decreaseBtn = screen.getByRole('button', { name: 'Decrease number of courts' })
    const increaseBtn = screen.getByRole('button', { name: 'Increase number of courts' })
    const countValue = screen.getByTestId('rally-court-count-value')
    const venueCourts = demoStore.getRallyState(op.id).available_courts
    const openFloorBox = screen.getByRole('checkbox', { name: /Open floor/i })
    // Open floor at a venue with listed courts is still capped at venueCourts.length
    expect(openFloorBox).toBeChecked()
    expect(countValue).toHaveTextContent('1')
    expect(decreaseBtn).toBeDisabled()
    for (let i = 1; i < venueCourts.length; i += 1) {
      await user.click(increaseBtn)
    }
    expect(countValue).toHaveTextContent(String(venueCourts.length))
    expect(increaseBtn).toBeDisabled()
    while (Number(countValue.textContent) > 1) {
      await user.click(decreaseBtn)
    }
    expect(countValue).toHaveTextContent('1')
    expect(decreaseBtn).toBeDisabled()

    // Selecting a named venue court leaves Open floor and stays capped at venue court count
    await user.click(screen.getByRole('checkbox', { name: venueCourts[0].name }))
    expect(openFloorBox).not.toBeChecked()
    expect(countValue).toHaveTextContent('1')
    for (let i = 1; i < venueCourts.length; i += 1) {
      await user.click(increaseBtn)
    }
    expect(countValue).toHaveTextContent(String(venueCourts.length))
    expect(increaseBtn).toBeDisabled()
    while (Number(countValue.textContent) > 1) {
      await user.click(decreaseBtn)
    }
    expect(countValue).toHaveTextContent('1')
    expect(decreaseBtn).toBeDisabled()

    // Switch back to Open floor and verify 1 generic court still works
    await user.click(openFloorBox)
    expect(openFloorBox).toBeChecked()
    await user.selectOptions(screen.getByLabelText('Scoring type'), 'side_out')
    await user.selectOptions(screen.getByLabelText('Points to win'), '11')
    await user.selectOptions(screen.getByLabelText('Winning condition'), '2')
    await user.click(screen.getByRole('button', { name: 'Start Rally' }))

    // Create first game (snapshots Side-out · To 11 · Win by 2)
    await user.click(await screen.findByRole('button', { name: /Auto-make next games/i }))
    expect(await screen.findByText('Side-out · To 11 · Win by 2')).toBeInTheDocument()

    // Live scorekeeper modal shows read-only rules, no per-game Scoring style / Win by 2 inputs
    await user.click(screen.getByRole('button', { name: 'Live score' }))
    const liveDialog = await screen.findByRole('dialog')
    expect(within(liveDialog).getByText('Side-out · To 11 · Win by 2')).toBeInTheDocument()
    expect(within(liveDialog).queryByText(/Scoring style/i)).not.toBeInTheDocument()
    expect(within(liveDialog).queryByLabelText(/Win by 2 points/i)).not.toBeInTheDocument()
    await user.click(within(liveDialog).getByRole('button', { name: /Close live scorekeeper/i }))

    // Change session setup mid-night to Other = 7, Rally, Win by 1, 2 courts
    await user.selectOptions(screen.getByLabelText('Scoring type'), 'rally')
    await user.selectOptions(screen.getByLabelText('Points to win'), 'other')
    const customInput = await screen.findByLabelText(/Custom points/i)
    await user.clear(customInput)
    await user.type(customInput, '7')
    await user.selectOptions(screen.getByLabelText('Winning condition'), '1')
    await user.click(screen.getByRole('button', { name: 'Increase number of courts' }))
    expect(screen.getByTestId('rally-court-count-value')).toHaveTextContent('2')
    await user.click(screen.getByRole('button', { name: 'Update settings' }))

    // Running first game keeps its starting rules
    expect(screen.getByText('Side-out · To 11 · Win by 2')).toBeInTheDocument()

    // Next generated game snapshots the updated rules
    await user.click(screen.getByRole('button', { name: /Auto-make next games/i }))
    expect(await screen.findByText('Rally · To 7 · Win by 1')).toBeInTheDocument()

    // Entering 11-10 on the Win-by-2 game warns and requires Save as Ended early
    const match1Card = screen.getByText('Side-out · To 11 · Win by 2').closest('article')!
    await user.type(within(match1Card).getByLabelText(/Team A score/i), '11')
    await user.type(within(match1Card).getByLabelText(/Team B score/i), '10')
    await user.click(within(match1Card).getByRole('button', { name: 'Finish game' }))

    expect(await within(match1Card).findByRole('alert')).toHaveTextContent(/Win by 2/i)
    const match1State = demoStore.getRallyState(op.id).matches.find((m) => m.target_points === 11)
    expect(match1State?.status).toBe('playing')
    await user.click(within(match1Card).getByRole('button', { name: 'Save as Ended early' }))

    expect(await screen.findByText('Ended early')).toBeInTheDocument()
    const afterFirst = demoStore.getRallyState(op.id)
    const firstDone = afterFirst.matches.find((m) => m.target_points === 11)
    expect(firstDone?.ended_early).toBe(true)
    expect(firstDone?.winner_side).toBe('a')

    // On the Win-by-1 custom-target game (To 7), 7-6 finishes immediately without warning
    const match2Card = screen.getByText('Rally · To 7 · Win by 1').closest('article')!
    await user.type(within(match2Card).getByLabelText(/Team A score/i), '7')
    await user.type(within(match2Card).getByLabelText(/Team B score/i), '6')
    await user.click(within(match2Card).getByRole('button', { name: 'Finish game' }))

    expect(await screen.findByRole('status')).toHaveTextContent(/Score recorded/i)
    const afterSecond = demoStore.getRallyState(op.id)
    const secondMatch = afterSecond.matches.find((m) => m.target_points === 7)
    expect(secondMatch?.status).toBe('completed')
    expect(secondMatch?.ended_early).toBe(false)
    expect(secondMatch?.winner_side).toBe('a')
  })

  it('supports Number of courts with virtual labels when venue has no courts listed', async () => {
    const user = userEvent.setup()
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Pop-up Court Night',
      start_at: start,
      end_at: end,
      capacity: 12,
      fee: 0,
      skill_level: 'all',
    })
    for (const name of ['Ana Reyes', 'Ben Cruz', 'Cara Diaz', 'Dan Lim', 'Eva Ramos', 'Fay Tan', 'Gus Go', 'Han Yu']) {
      demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: name, payment_method: 'comped' })
    }

    const origGet = api.getRallyState.bind(api)
    const origStart = api.startOrUpdateRally.bind(api)
    const origCreate = api.createRallyMatches.bind(api)
    vi.spyOn(api, 'getRallyState').mockImplementation(async (id) => ({
      ...(await origGet(id)),
      available_courts: [],
      open_play_court_ids: [],
    }))
    vi.spyOn(api, 'startOrUpdateRally').mockImplementation(async (id, input) => ({
      ...(await origStart(id, input)),
      available_courts: [],
      open_play_court_ids: [],
    }))
    vi.spyOn(api, 'createRallyMatches').mockImplementation(async (id, drafts) => ({
      ...(await origCreate(id, drafts)),
      available_courts: [],
      open_play_court_ids: [],
    }))

    render(
      <MemoryRouter initialEntries={[`/open-play/${op.id}/rally`]}>
        <AuthProvider>
          <Routes>
            <Route path="/open-play/:openPlayId/rally" element={<RallyRunnerPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    expect(await screen.findByText(/No courts listed in Brinely for this venue/i)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Open floor/i })).not.toBeInTheDocument()

    expect(screen.getByTestId('rally-court-count-value')).toHaveTextContent('1')
    expect(screen.getByRole('button', { name: 'Decrease number of courts' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Increase number of courts' }))
    expect(screen.getByTestId('rally-court-count-value')).toHaveTextContent('2')
    expect(screen.getByText(/Court 1 – Court 2/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Start Rally' }))
    await user.click(await screen.findByRole('button', { name: /Auto-make next games/i }))

    expect(await screen.findByText('Court 1')).toBeInTheDocument()
    expect(screen.getByText('Court 2')).toBeInTheDocument()
  })

  it('syncs Door Desk and Rally attendance, excludes Offline players, and supports mid-session add/edit/remove/swap', async () => {
    const user = userEvent.setup()
    demoStore.login('admin@brinely.info', 'admin123')
    const start = new Date(Date.now() + 86400000).toISOString()
    const end = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const op = demoStore.saveOpenPlay({
      title: 'Attendance & Swap Night',
      start_at: start,
      end_at: end,
      capacity: 12,
      fee: 150,
      skill_level: 'all',
    })

    // Add 2 paid/checked-in walk-ins and 1 unchecked-in (late) player via Door Desk
    const regAna = demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: 'Ana Paid', payment_method: 'cash', amount: 150 })
    demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: 'Ben Ready', payment_method: 'comped' })
    const regCara = demoStore.addOpenPlayWalkIn({ open_play_id: op.id, guest_name: 'Cara Late', payment_method: 'comped' })
    // Mark Cara unchecked-in at the door before Rally starts
    demoStore.toggleOpenPlayCheckIn(regCara.id, false)

    const started = demoStore.startOrUpdateRally(op.id, {
      mode: 'fair_rotation',
      team_size: 1,
      scoring_mode: 'rally',
      scoring_target: 11,
      win_by_two: false,
      kotc_streak_cap: 3,
      skill_balanced: false,
      counts_for_rating: false,
      court_count: 2,
      court_ids: [],
    })

    const ana = started.players.find((p) => p.display_name === 'Ana Paid')!
    const ben = started.players.find((p) => p.display_name === 'Ben Ready')!
    const cara = started.players.find((p) => p.display_name === 'Cara Late')!

    expect(ana.attendance_status).toBe('checked_in')
    expect(ana.has_paid).toBe(true)
    expect(cara.attendance_status).toBe('offline')
    expect(cara.is_active).toBe(false)

    // Guardrail: Offline player cannot be placed in a new game
    expect(() =>
      demoStore.createRallyMatches(op.id, [
        { court_name: 'Court 1', team_a_player_ids: [ana.id], team_b_player_ids: [cara.id] },
      ]),
    ).toThrow(/Offline or removed players cannot be placed in a new game/i)

    // Start Court 1: Ana vs Ben
    const withMatch = demoStore.createRallyMatches(op.id, [
      { court_name: 'Court 1', team_a_player_ids: [ana.id], team_b_player_ids: [ben.id] },
    ])
    const match1 = withMatch.matches[0]

    // Door Desk check-in for Cara auto-syncs into Rally
    demoStore.toggleOpenPlayCheckIn(regCara.id, true)
    const afterDoorCheckIn = demoStore.getRallyState(op.id)
    expect(afterDoorCheckIn.players.find((p) => p.id === cara.id)?.attendance_status).toBe('checked_in')

    // Guardrail: Cannot double-book Ana (already playing on Court 1)
    expect(() =>
      demoStore.createRallyMatches(op.id, [
        { court_name: 'Court 2', team_a_player_ids: [ana.id], team_b_player_ids: [cara.id] },
      ]),
    ).toThrow(/already in an active game/i)

    // Render RallyRunnerPage and exercise mid-session UI:
    // 1) Swap Ana out for Cara (marking Ana Offline)
    render(
      <MemoryRouter initialEntries={[`/open-play/${op.id}/rally`]}>
        <AuthProvider>
          <Routes>
            <Route path="/open-play/:openPlayId/rally" element={<RallyRunnerPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    expect(await screen.findByText(/Players & attendance/i)).toBeInTheDocument()
    // No "Resting" status exists
    expect(screen.queryByText('Resting')).not.toBeInTheDocument()

    // Swap player on Court 1
    await user.click(screen.getByRole('button', { name: /Swap/i }))
    await user.selectOptions(screen.getByLabelText('Player going out'), ana.id)
    await user.selectOptions(screen.getByLabelText('Replacement player'), cara.id)
    await user.click(screen.getByLabelText(/Also mark outgoing player Offline/i))
    await user.click(screen.getByRole('button', { name: 'Confirm swap' }))

    expect(await screen.findByText(/Player swapped in the active game/i)).toBeInTheDocument()
    // Door Desk reflects Ana is now unchecked-in!
    const doorRegsAfterSwap = demoStore.listOpenPlays(true).find((s) => s.id === op.id)?.registrations ?? []
    expect(doorRegsAfterSwap.find((r) => r.id === regAna.id)?.checked_in_at).toBeNull()

    // 2) Add a new player mid-session via UI
    await user.click(screen.getByRole('button', { name: /Add player/i }))
    await user.type(screen.getByLabelText('Guest name'), 'Dan Mid')
    await user.click(screen.getByRole('button', { name: 'Save player' }))
    expect(await screen.findByText(/Player added and checked in/i)).toBeInTheDocument()
    expect(screen.getAllByText('Dan Mid').length).toBeGreaterThan(0)

    // 3) Edit guest name mid-session
    await user.click(screen.getByRole('button', { name: 'Edit Dan Mid' }))
    const editInput = screen.getByLabelText('Edit name for Dan Mid')
    await user.clear(editInput)
    await user.type(editInput, 'Dan Updated')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/Player name updated/i)).toBeInTheDocument()
    expect((demoStore.listOpenPlays(true).find((s) => s.id === op.id)?.registrations ?? []).some((r) => r.guest_name === 'Dan Updated')).toBe(true)

    // 4) Remove paid player Ana -> shows manual refund warning, removes from roster
    await user.click(screen.getByRole('button', { name: 'Remove Ana Paid' }))
    expect(await screen.findByText(/will not issue an automatic refund/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Confirm remove' }))
    expect(await screen.findByText(/handle any refund manually at the desk/i)).toBeInTheDocument()

    // Finish match1 (Cara vs Ben) and verify standings stay after removing Cara
    demoStore.recordRallyScore(match1.id, 11, 4)
    const afterRemoveCara = demoStore.removeRallyPlayer(cara.id, 'Left early')
    const caraAfter = afterRemoveCara.players.find((p) => p.id === cara.id)!
    expect(caraAfter.attendance_status).toBe('removed')
    expect(caraAfter.wins).toBe(1)
    expect((afterRemoveCara.audit_log ?? []).length).toBeGreaterThanOrEqual(4)
  })
})
