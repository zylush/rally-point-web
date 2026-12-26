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
})
