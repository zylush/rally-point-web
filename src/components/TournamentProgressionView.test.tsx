import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TournamentProgressionView } from './TournamentProgressionView'
import type { TournamentDetail } from '../types'

const sampleDetail: TournamentDetail = {
  club: { id: 'c1', slug: 'rally-point-gensan', name: 'Rally Point Gensan' },
  tournament: {
    id: 't1',
    club_id: 'c1',
    event_id: 'e1',
    category_id: 'cat1',
    category_name: "Men's Doubles",
    category_order: 1,
    division_label: '3.5 Intermediate',
    division_order: 1,
    title: "GenSan Open — Men's Doubles · 3.5 Intermediate",
    format: 'pools_knockout',
    team_size: 2,
    status: 'completed',
    counts_for_leaderboard: true,
    created_at: '2027-01-02T00:00:00.000Z',
    player_count: 8,
    team_count: 4,
    active_matches: 0,
    completed_matches: 5,
    total_matches: 5,
    champion_label: 'Team Alpha',
  },
  players: [],
  teams: [],
  standings: [],
  matches: [
    {
      id: 'm1',
      tournament_id: 't1',
      round_number: 1,
      round_label: 'Pool A · R1',
      match_order: 1,
      stage: 'pool',
      pool_label: 'A',
      status: 'completed',
      team_a_name: 'Team Alpha',
      team_b_name: 'Team Bravo',
      team_a_players: [],
      team_b_players: [],
      winner_side: 'a',
      score_a: 11,
      score_b: 5,
      created_at: '2027-01-02T00:00:00.000Z',
    },
    {
      id: 'm2',
      tournament_id: 't1',
      round_number: 101,
      round_label: 'Final',
      match_order: 1,
      stage: 'main',
      status: 'completed',
      team_a_name: 'Team Alpha',
      team_b_name: 'Team Charlie',
      team_a_players: [],
      team_b_players: [],
      winner_side: 'a',
      score_a: 11,
      score_b: 8,
      created_at: '2027-01-02T00:10:00.000Z',
    },
  ],
}

describe('TournamentProgressionView', () => {
  it('renders stage pipeline, category/division pill, round-by-round advancers, and champion spotlight', () => {
    render(<TournamentProgressionView detail={sampleDetail} />)
    expect(screen.getByText('Stage progression')).toBeInTheDocument()
    expect(screen.getByText("Men's Doubles · 3.5 Intermediate")).toBeInTheDocument()
    expect(screen.getByLabelText('Division champion')).toHaveTextContent('Team Alpha')
    expect(screen.getByText('Pool A · R1')).toBeInTheDocument()
    expect(screen.getByText('Final')).toBeInTheDocument()
    expect(screen.getAllByText(/Team Alpha/).length).toBeGreaterThanOrEqual(2)
  })
})
