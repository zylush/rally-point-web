import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from '../context/AuthProvider'
import { OpenPlayDirectoryPage } from './OpenPlayDirectory'
import { demoStore } from '../lib/demoStore'

describe('OpenPlayDirectoryPage', () => {
  beforeEach(() => {
    demoStore.reset()
  })

  function renderDirectory(path = '/open-play') {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Routes>
            <Route path="/open-play" element={<OpenPlayDirectoryPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it('lists upcoming published sessions across clubs for signed-out visitors with "Who\'s in" preview', async () => {
    renderDirectory()

    expect(await screen.findByRole('heading', { name: 'Open play near you' })).toBeInTheDocument()
    expect(await screen.findByText('Evening Open Play')).toBeInTheDocument()
    expect(screen.getByText('Beginner Mixer')).toBeInTheDocument()
    expect(screen.getByText('Weekend Free Drop-In')).toBeInTheDocument()
    expect(screen.getByText(/Jonah C\./)).toBeInTheDocument()
    expect(screen.getByText(/Rico C\./)).toBeInTheDocument()
  })

  it('filters by city, skill level, and Free only price', async () => {
    const user = userEvent.setup()
    renderDirectory()

    expect(await screen.findByText('Weekend Free Drop-In')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('City'), 'Davao City')
    expect(screen.getByText('Weekend Free Drop-In')).toBeInTheDocument()
    expect(screen.queryByText('Evening Open Play')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByText('Evening Open Play')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Skill level'), 'beginner')
    expect(screen.getByText('Beginner Mixer')).toBeInTheDocument()
    expect(screen.queryByText('Weekend Free Drop-In')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await user.selectOptions(screen.getByLabelText('Price'), 'free')
    expect(screen.getByText('Weekend Free Drop-In')).toBeInTheDocument()
    expect(screen.queryByText('Evening Open Play')).not.toBeInTheDocument()
    expect(screen.queryByText('Beginner Mixer')).not.toBeInTheDocument()
  })

  it('displays and filters multi-select skill levels including Novice and custom Others text', async () => {
    const user = userEvent.setup()
    demoStore.login('admin@brinely.info', 'admin123')
    demoStore.saveOpenPlay({
      title: 'Novice Social Night',
      start_at: new Date(Date.now() + 2 * 86400000).toISOString(),
      end_at: new Date(Date.now() + 2 * 86400000 + 2 * 3600000).toISOString(),
      capacity: 12,
      fee: 150,
      skill_level: 'all',
      skill_levels: ['beginner', 'novice', 'other'],
      skill_level_other: 'DUPR 3.0+',
      is_published: true,
    })

    renderDirectory()
    expect(await screen.findByText('Novice Social Night')).toBeInTheDocument()
    expect(screen.getByText('Beginners · Novice · DUPR 3.0+')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Skill level'), 'novice')
    expect(screen.getByText('Novice Social Night')).toBeInTheDocument()
    expect(screen.queryByText('Beginner Mixer')).not.toBeInTheDocument()
    expect(screen.queryByText('Weekend Free Drop-In')).not.toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Skill level'), 'other')
    expect(screen.getByText('Novice Social Night')).toBeInTheDocument()
    expect(screen.queryByText('Beginner Mixer')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await user.type(screen.getByRole('searchbox', { name: /search/i }), 'DUPR')
    expect(screen.getByText('Novice Social Night')).toBeInTheDocument()
    expect(screen.queryByText('Weekend Free Drop-In')).not.toBeInTheDocument()
  })
})
