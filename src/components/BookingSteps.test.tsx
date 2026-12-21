import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { BookingSteps } from './BookingSteps'

function stepTexts() {
  return within(screen.getByRole('list', { name: 'Booking steps' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)
}

describe('BookingSteps', () => {
  it('shows a visitor the log-in step, ticks finished steps and marks the current step', () => {
    render(<BookingSteps current="login" visitor />)
    // Finished steps show a tick instead of their number.
    expect(stepTexts()).toEqual(['Choose a time(done)', '2Log in', '3Pay', '4Confirmed'])
    const current = screen.getByText('Log in').closest('li')
    expect(current).toHaveAttribute('aria-current', 'step')
    expect(screen.getAllByRole('listitem').filter((item) => item.getAttribute('aria-current') === 'step')).toHaveLength(1)
    expect(screen.getByText('Choose a time').closest('li')!.querySelector('svg')).not.toBeNull()
  })

  it('leaves the log-in step out for a signed-in player', () => {
    render(<BookingSteps current="pay" visitor={false} />)
    expect(stepTexts()).toEqual(['Choose a time(done)', '2Pay', '3Confirmed'])
    expect(screen.queryByText('Log in')).not.toBeInTheDocument()
    expect(screen.getByText('Pay').closest('li')).toHaveAttribute('aria-current', 'step')
  })

  it('shows the same steps at every width, with a screen reader line naming the step', () => {
    const { rerender } = render(<BookingSteps current="login" visitor />)
    expect(screen.getByText('Step 2 of 4: Log in')).toHaveClass('sr-only')
    rerender(<BookingSteps current="choose" visitor={false} />)
    expect(screen.getByText('Step 1 of 3: Choose a time')).toBeInTheDocument()
    // No phone-only or desktop-only version any more: the circles show everywhere.
    expect(screen.getByRole('list', { name: 'Booking steps' })).not.toHaveClass('hidden')
  })

  it('keeps counting 4 steps for a visitor who logged in partway', () => {
    render(<BookingSteps current="pay" visitor />)
    expect(stepTexts()).toEqual(['Choose a time(done)', 'Log in(done)', '3Pay', '4Confirmed'])
    expect(screen.getByText('Step 3 of 4: Pay')).toBeInTheDocument()
  })

  it('starts on choosing a time and ends on confirmed', () => {
    const { rerender } = render(<BookingSteps current="choose" visitor={false} />)
    expect(screen.getByText('Choose a time').closest('li')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByText('Confirmed').closest('li')).not.toHaveAttribute('aria-current')

    rerender(<BookingSteps current="confirmed" visitor={false} />)
    expect(screen.getByText('Confirmed').closest('li')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByText('Choose a time').closest('li')).not.toHaveAttribute('aria-current')
  })
})
