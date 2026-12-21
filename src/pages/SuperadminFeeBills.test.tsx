import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformFeeBillRow } from '../types'
import { SuperadminPage } from './Superadmin'
import { SuperadminFeeBills } from './SuperadminFeeBills'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'superadmin', full_name: 'Morgan', role: 'superadmin' }, clubs: [], signOut: vi.fn() }),
}))

vi.mock('../lib/api', () => ({
  api: {
    platformClubs: async () => [], platformLedger: async () => [], platformRecentActions: async () => [],
    mySupportSessions: async () => [], platformOwnerCallRequests: async () => [], clubLogoLinks: async () => ({}),
  },
}))

vi.mock('../lib/platformFeeApi', () => ({
  platformFeeApi: {
    allBills: vi.fn(), payTo: vi.fn(), setPayTo: vi.fn(async () => undefined), decidePayment: vi.fn(async () => undefined),
  },
}))

import { platformFeeApi } from '../lib/platformFeeApi'

const bill: PlatformFeeBillRow = {
  id: 'bill-1', club_id: 'club-1', club_name: 'Club One', week_start: '2026-11-30', week_end: '2026-12-06',
  due_on: '2026-12-12', amount: 30, booking_count: 2, status: 'payment_sent', is_closed: false, closed_at: null,
  close_reason: null, is_overdue: false, payment_id: 'pay-1', payment_status: 'pending', payment_reference: '1234',
  payment_submitted_at: null, payment_decision_reason: null, payment_note: null,
}
const emptyDetails = {
  pay_to_method: null, pay_to_name: null, pay_to_account: null, qr_image_url: null, instructions: null, updated_at: null,
}

describe('SuperadminFeeBills', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(platformFeeApi.allBills).mockReset().mockResolvedValue([bill])
    vi.mocked(platformFeeApi.payTo).mockReset().mockResolvedValue({ ...emptyDetails, pay_to_name: 'Saved name' })
  })

  it('only shows the empty list after a failed first load succeeds on retry', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.allBills).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([])
    render(<SuperadminFeeBills />)
    expect(screen.getByText(/loading the fee bills/i)).toHaveAttribute('role', 'status')
    const alert = await screen.findByRole('alert')
    expect(screen.queryByText('No bills here yet.')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Account name')).toHaveValue('Saved name')
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No bills here yet.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the list and draft when the header refresh fails, then retries the list', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><SuperadminPage section="fees" /></MemoryRouter>)
    await screen.findByText('Club One')
    await user.type(screen.getByLabelText('Account name'), ' draft')
    vi.mocked(platformFeeApi.allBills).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([])
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/may be out of date/i)
    expect(screen.getByText('Club One')).toBeInTheDocument()
    expect(screen.getByLabelText('Account name')).toHaveValue('Saved name draft')
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No bills here yet.')).toBeInTheDocument()
    expect(screen.getByLabelText('Account name')).toHaveValue('Saved name draft')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('locks editing and submission while details are pending or failed, then loads saved values on retry', async () => {
    const user = userEvent.setup()
    let reject!: (reason: Error) => void
    vi.mocked(platformFeeApi.payTo).mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
    render(<SuperadminFeeBills />)
    const save = screen.getByRole('button', { name: 'Save payment details' })
    expect(save).toBeDisabled()
    for (const field of screen.getAllByRole('textbox')) expect(field).toBeDisabled()
    fireEvent.submit(save.closest('form')!)
    expect(await screen.findByText('Club One')).toBeInTheDocument()
    reject(new Error('Offline'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/could not load .*payment details/i)
    expect(save).toBeDisabled()
    for (const field of screen.getAllByRole('textbox')) expect(field).toBeDisabled()
    fireEvent.submit(save.closest('form')!)
    expect(platformFeeApi.setPayTo).not.toHaveBeenCalled()
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByDisplayValue('Saved name')).toBeEnabled()
    expect(save).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('allows editing and saving after a successful empty details response', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.payTo).mockResolvedValue(emptyDetails)
    render(<SuperadminFeeBills />)
    await screen.findByText('Club One')
    await user.type(screen.getByLabelText('Account name'), 'First name')
    await user.click(screen.getByRole('button', { name: 'Save payment details' }))
    expect(platformFeeApi.setPayTo).toHaveBeenCalledWith(expect.objectContaining({ pay_to_name: 'First name' }))
  })

  it('lists the bills first and keeps what was typed when the payment details are closed', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.payTo).mockResolvedValue({ ...emptyDetails, pay_to_name: 'Saved name', pay_to_account: '0917' })
    render(<SuperadminFeeBills />)
    const summary = await screen.findByText('Change payment details')
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Weekly bills', "Brinely's payment details"])
    const name = screen.getByLabelText('Account name')
    expect(name).not.toBeVisible()
    await user.click(summary)
    await user.type(name, ' draft')
    expect(screen.getByText('Not saved yet')).toBeInTheDocument()
    await user.click(summary)
    expect(name).not.toBeVisible()
    await user.click(summary)
    expect(name).toHaveValue('Saved name draft')
    await user.click(screen.getByRole('button', { name: 'Save payment details' }))
    expect(await screen.findByText('Brinely’s payment details saved.')).toBeInTheDocument()
    expect(screen.queryByText('Not saved yet')).not.toBeInTheDocument()
  })

  it('says clubs cannot pay yet, and opens the form from there', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.payTo).mockResolvedValue(emptyDetails)
    render(<SuperadminFeeBills />)
    await user.click(await screen.findByRole('button', { name: 'Set up payment' }))
    expect(screen.getByLabelText('Online payment method')).toBeVisible()
    expect(screen.getByLabelText('Online payment method')).toHaveFocus()
  })

  it('preserves typing through a bill action and hides previous rows and counts if another filter fails', async () => {
    const user = userEvent.setup()
    render(<SuperadminFeeBills />)
    await screen.findByText('Club One')
    await user.type(screen.getByLabelText('Account name'), ' draft')
    vi.mocked(platformFeeApi.allBills).mockResolvedValueOnce([{ ...bill, club_name: 'Club Two' }])
    await user.click(screen.getByRole('button', { name: 'Approve, mark Paid' }))
    await screen.findByText('Club Two')
    expect(screen.getByLabelText('Account name')).toHaveValue('Saved name draft')
    vi.mocked(platformFeeApi.allBills).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([])
    await user.selectOptions(screen.getByLabelText('Show'), 'paid')
    const alert = await screen.findByRole('alert')
    expect(screen.queryByText(/Club Two|payment waits|no bills here yet/i)).not.toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(platformFeeApi.allBills).toHaveBeenLastCalledWith('paid')
    expect(await screen.findByText('No bills here yet.')).toBeInTheDocument()
    expect(screen.getByLabelText('Account name')).toHaveValue('Saved name draft')
  })

  it('hides rows immediately on filter change and ignores a late answer for the earlier filter', async () => {
    const user = userEvent.setup()
    render(<SuperadminFeeBills />)
    await screen.findByText('Club One')
    let finish!: (rows: PlatformFeeBillRow[]) => void
    vi.mocked(platformFeeApi.allBills).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce([{ ...bill, club_name: 'Paid Club', status: 'paid' }])
    const filter = screen.getByLabelText('Show')
    await user.selectOptions(filter, 'unpaid')
    expect(screen.queryByText('Club One')).not.toBeInTheDocument()
    expect(screen.queryByText('No bills here yet.')).not.toBeInTheDocument()
    await user.selectOptions(filter, 'paid')
    expect(await screen.findByText('Paid Club')).toBeInTheDocument()
    await act(async () => finish([{ ...bill, club_name: 'Late Club', status: 'unpaid' }]))
    expect(screen.getByText('Paid Club')).toBeInTheDocument()
    expect(screen.queryByText('Late Club')).not.toBeInTheDocument()
  })
})
