import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManageCourtOption, ManagedBooking } from '../types'
import { ymdLocal } from '../types'

vi.mock('../lib/bookingManageApi', () => ({
  bookingManageApi: {
    options: vi.fn(),
    bookings: vi.fn(),
    findMembers: vi.fn(async () => [{ member_id: 'm1', full_name: 'Mia Member', member_code: 'RP-1', status: 'active' }]),
    create: vi.fn(async () => 'new-id'),
    markPaid: vi.fn(async () => undefined),
    move: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined),
  },
}))

import { bookingManageApi } from '../lib/bookingManageApi'
import { ManageBookings } from './ManageBookings'

const court: ManageCourtOption = {
  venue_id: 'v1', venue_name: 'Main', timezone: 'Asia/Manila', open_hour: 6, close_hour: 22,
  court_id: 'c1', court_name: 'Court A', court_status: 'available', hourly_rate: 500, member_rate: null,
}
const start = new Date(Date.now() + 2 * 86400000)
const base: ManagedBooking = {
  id: 'b1', venue_id: 'v1', venue_name: 'Main', court_id: 'c1', court_name: 'Court A', member_id: 'm1', member_name: 'Mia Member',
  start_at: start.toISOString(), end_at: new Date(start.getTime() + 3600000).toISOString(), hours: 1, amount: 515, service_fee: 15,
  status: 'pending_payment', payment_reference: '1234567890', payment_submitted_at: new Date(Date.now() - 80 * 3600000).toISOString(),
  confirm_by: new Date(Date.now() - 8 * 3600000).toISOString(), hold_expires_at: null, checked_in: false, created_at: new Date().toISOString(),
}

describe('ManageBookings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(bookingManageApi.options).mockResolvedValue([court])
    vi.mocked(bookingManageApi.bookings).mockResolvedValue([base, { ...base, id: 'b2', status: 'confirmed', payment_reference: null, payment_submitted_at: null, confirm_by: null }])
  })

  it('shows an unanswered payment as overdue (still waiting, not cancelled) and marks it paid', async () => {
    const user = userEvent.setup()
    render(<ManageBookings clubId="club-1" mode="admin" />)
    expect(await screen.findByText('1 payment overdue for the club')).toBeInTheDocument()
    expect(screen.getByText(/Payment sent · overdue for the club/)).toBeInTheDocument()
    expect(bookingManageApi.bookings).toHaveBeenCalledWith('club-1', null, ymdLocal(new Date()), 7)
    const [overdueRow] = screen.getAllByRole('listitem')
    await user.click(within(overdueRow).getByRole('button', { name: 'Mark as paid' }))
    await user.click(within(overdueRow).getByRole('button', { name: 'Yes, mark as paid' }))
    expect(bookingManageApi.markPaid).toHaveBeenCalledWith('b1')
    expect(await screen.findByText('Marked paid. The booking is confirmed.')).toBeInTheDocument()
  })

  it('asks before marking paid, naming the booking and the amount it will record', async () => {
    const user = userEvent.setup()
    render(<ManageBookings clubId="club-1" mode="platform" />)
    await screen.findByText('Booked')
    const row = within(screen.getAllByRole('listitem')[0])
    await user.click(row.getByRole('button', { name: 'Mark as paid' }))
    expect(bookingManageApi.markPaid).not.toHaveBeenCalled()

    const question = within(row.getByRole('group', { name: 'Mark this booking as paid?' }))
    expect(question.getByRole('heading', { name: 'Mark this booking as paid?' })).toHaveFocus()
    expect(question.getByText('Mia Member')).toBeInTheDocument()
    expect(question.getByText('Main · Court A')).toBeInTheDocument()
    expect(question.getByText(/ · 1 hour$/)).toBeInTheDocument()
    // The database records the booking's whole amount, service fee included.
    expect(question.getByText('Php 515.00')).toBeInTheDocument()
    expect(question.getByText(/Php 15\.00 service fee/)).toBeInTheDocument()
    expect(question.getByText('1234567890')).toBeInTheDocument()

    await user.click(question.getByRole('button', { name: 'Not yet' }))
    expect(row.queryByRole('group', { name: 'Mark this booking as paid?' })).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Mark as paid' })).toHaveFocus()
    expect(bookingManageApi.markPaid).not.toHaveBeenCalled()
  })

  it('sends one mark-as-paid request, and keeps the question with the reason when it fails', async () => {
    const user = userEvent.setup()
    let fail!: (reason: unknown) => void
    vi.mocked(bookingManageApi.markPaid).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    render(<ManageBookings clubId="club-1" mode="admin" />)
    await screen.findByText('Booked')
    const row = within(screen.getAllByRole('listitem')[0])
    await user.click(row.getByRole('button', { name: 'Mark as paid' }))
    const yes = row.getByRole('button', { name: 'Yes, mark as paid' })
    act(() => { yes.click(); yes.click() })
    expect(bookingManageApi.markPaid).toHaveBeenCalledTimes(1)
    expect(row.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(row.getByRole('button', { name: 'Not yet' })).toBeDisabled()

    await act(async () => fail(new Error('Network is offline.')))
    expect(row.getByRole('alert')).toHaveTextContent('Network is offline.')
    expect(row.getByText(/Payment sent · overdue for the club/)).toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Yes, mark as paid' })).toBeEnabled()

    await user.click(row.getByRole('button', { name: 'Yes, mark as paid' }))
    expect(await screen.findByText('Marked paid. The booking is confirmed.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Manage bookings' })).toHaveFocus()
  })

  it('cancels a confirmed booking with a reason', async () => {
    const user = userEvent.setup()
    render(<ManageBookings clubId="club-1" mode="admin" />)
    await screen.findByText('Booked')
    const confirmedRow = screen.getAllByRole('listitem')[1]
    expect(within(confirmedRow).queryByRole('button', { name: 'Mark as paid' })).not.toBeInTheDocument()
    await user.click(within(confirmedRow).getByRole('button', { name: 'Cancel booking' }))
    await user.type(screen.getByLabelText('Reason (the player sees it)'), 'Court repairs')
    await user.click(within(confirmedRow).getByRole('button', { name: 'Cancel booking' }))
    expect(bookingManageApi.cancel).toHaveBeenCalledWith('b2', 'Court repairs')
  })

  it('names the booking before cancelling, says no money is sent back, and lets the desk keep it', async () => {
    const user = userEvent.setup()
    render(<ManageBookings clubId="club-1" mode="admin" />)
    await screen.findByText('Booked')
    const row = within(screen.getAllByRole('listitem')[1])
    await user.click(row.getByRole('button', { name: 'Cancel booking' }))

    const form = within(row.getByRole('form', { name: 'Cancel this booking?' }))
    expect(form.getByText('Mia Member')).toBeInTheDocument()
    expect(form.getByText(/Main · Court A/)).toBeInTheDocument()
    expect(form.getByText(/Cancelling does not send a refund/)).toBeInTheDocument()
    expect(form.getByLabelText('Reason (the player sees it)')).toHaveFocus()
    // The reason is still required, and there is only one way to cancel on the row.
    expect(row.getAllByRole('button', { name: 'Cancel booking' })).toHaveLength(1)
    expect(form.getByRole('button', { name: 'Cancel booking' })).toBeDisabled()

    await user.click(form.getByRole('button', { name: 'Keep booking' }))
    expect(row.queryByRole('form')).not.toBeInTheDocument()
    expect(bookingManageApi.cancel).not.toHaveBeenCalled()
    expect(row.getByRole('button', { name: 'Cancel booking' })).toHaveFocus()
  })

  it('books a customer who called in and marks it paid in one step', async () => {
    const user = userEvent.setup()
    render(<ManageBookings clubId="club-9" mode="platform" />)
    expect(await screen.findByText(/Every change is written to the platform audit log/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /New phone booking/ }))
    await user.type(screen.getByLabelText('Member (name or code)'), 'Mia')
    await user.click(screen.getByRole('button', { name: 'Find' }))
    await waitFor(() => expect(bookingManageApi.findMembers).toHaveBeenCalledWith('club-9', 'Mia'))
    await user.selectOptions(await screen.findByLabelText('Book for'), 'm1')
    await user.selectOptions(screen.getByLabelText('Start'), '9')
    await user.click(screen.getByRole('checkbox', { name: /The customer already paid/ }))
    await user.click(screen.getByRole('button', { name: 'Book and mark paid' }))
    expect(bookingManageApi.create).toHaveBeenCalledWith({
      club_id: 'club-9', court_id: 'c1', member_id: 'm1', date: ymdLocal(new Date()), start_hour: 9, hours: 1, mark_paid: true, note: null,
    })
    expect(await screen.findByText('Booked and marked paid.')).toBeInTheDocument()
  })

  it('never picks the customer or the payment for the desk, and shows the booking before saving', async () => {
    const user = userEvent.setup()
    vi.mocked(bookingManageApi.options).mockResolvedValue([{ ...court, member_rate: 400 }])
    vi.mocked(bookingManageApi.findMembers)
      .mockResolvedValueOnce([{ member_id: 'm1', full_name: 'Mia Member', member_code: 'RP-1', status: 'active' }])
      .mockResolvedValueOnce([{ member_id: 'm2', full_name: 'Jonah Cruz', member_code: 'RP-2', status: 'active' }])
    render(<ManageBookings clubId="club-9" mode="admin" />)
    await screen.findByText('Booked')
    await user.click(screen.getByRole('button', { name: /New phone booking/ }))
    expect(screen.getByRole('checkbox', { name: /The customer already paid/ })).not.toBeChecked()
    await user.selectOptions(screen.getByLabelText('Start'), '9')
    await user.selectOptions(screen.getByLabelText('Hours'), '2')

    const search = screen.getByLabelText('Member (name or code)')
    await user.type(search, 'Mia')
    await user.click(screen.getByRole('button', { name: 'Find' }))
    const pick = await screen.findByLabelText('Book for')
    expect(pick).toHaveValue('')
    const book = screen.getByRole('button', { name: 'Book (not paid yet)' })
    expect(book).toBeDisabled()

    await user.selectOptions(pick, 'm1')
    const summary = within(screen.getByRole('group', { name: 'Check before you book' }))
    expect(summary.getByText('Mia Member · RP-1')).toBeInTheDocument()
    expect(summary.getByText('Main · Court A')).toBeInTheDocument()
    expect(summary.getByText(/9:00 AM – 11:00 AM · 2 hours/)).toBeInTheDocument()
    // The search does not say whether the member rate applies, so both totals are shown.
    expect(summary.getByText('Php 1,000.00')).toBeInTheDocument()
    expect(summary.getByText(/Php 800\.00 with an active membership/)).toBeInTheDocument()
    expect(book).toBeEnabled()

    // A new search clears the old pick.
    await user.clear(search)
    await user.type(search, 'Jonah')
    await user.click(screen.getByRole('button', { name: 'Find' }))
    await screen.findByRole('option', { name: /Jonah Cruz/ })
    expect(screen.getByLabelText('Book for')).toHaveValue('')
    expect(book).toBeDisabled()

    await user.selectOptions(screen.getByLabelText('Book for'), 'm2')
    await user.click(book)
    expect(bookingManageApi.create).toHaveBeenCalledWith(expect.objectContaining({ member_id: 'm2', hours: 2, mark_paid: false }))
  })

  it('refuses a booking that would end after the court closes, in plain words', async () => {
    const user = userEvent.setup()
    render(<ManageBookings clubId="club-9" mode="admin" />)
    await screen.findByText('Booked')
    await user.click(screen.getByRole('button', { name: /New phone booking/ }))
    await user.type(screen.getByLabelText('Member (name or code)'), 'Mia')
    await user.click(screen.getByRole('button', { name: 'Find' }))
    await user.selectOptions(await screen.findByLabelText('Book for'), 'm1')
    await user.selectOptions(screen.getByLabelText('Start'), '21')
    await user.selectOptions(screen.getByLabelText('Hours'), '2')
    expect(screen.getByRole('alert')).toHaveTextContent('Main closes at 10:00 PM. Pick fewer hours or an earlier start.')
    expect(screen.getByRole('button', { name: 'Book (not paid yet)' })).toBeDisabled()
  })

  it('loads the list again after a payment was decided above it', async () => {
    const view = render(<ManageBookings clubId="club-1" mode="admin" reloadKey={0} />)
    await screen.findByText('Booked')
    expect(bookingManageApi.bookings).toHaveBeenCalledTimes(1)
    view.rerender(<ManageBookings clubId="club-1" mode="admin" reloadKey={1} />)
    await waitFor(() => expect(bookingManageApi.bookings).toHaveBeenCalledTimes(2))
  })

  it('does not say the week is empty when bookings could not load', async () => {
    vi.mocked(bookingManageApi.bookings).mockRejectedValue(new Error('Network is offline.'))
    render(<ManageBookings clubId="club-1" mode="admin" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Network is offline.')
    expect(screen.queryByText('No bookings this week.')).not.toBeInTheDocument()
  })
})
