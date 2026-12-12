import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformFeeBill } from '../types'
import { AdminPlatformFee } from './AdminPlatformFee'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', email: 'admin@example.com', full_name: 'Ada Admin', role: 'admin', created_at: '2026-09-01T00:00:00.000Z' },
    activeClub: { club_id: 'club-1', slug: 'club-one', name: 'Club One', role: 'admin' },
    clubs: [],
    switchClub: vi.fn(),
    signOut: vi.fn(),
  }),
}))

vi.mock('../lib/api', () => ({ api: { notifications: vi.fn(async () => []) } }))

vi.mock('../lib/platformFeeApi', () => ({
  platformFeeApi: {
    bills: vi.fn(),
    currentWeek: vi.fn(async () => ({ week_start: '2026-12-07', week_end: '2026-12-13', due_on: '2026-12-19', amount: 15, booking_count: 1 })),
    payTo: vi.fn(async () => ({ pay_to_method: null, pay_to_name: null, pay_to_account: null, qr_image_url: null, instructions: null, updated_at: null })),
    reminder: vi.fn(async () => null),
    setReminder: vi.fn(async () => undefined),
    submitPayment: vi.fn(async () => 'pay-1'),
  },
}))

import { api } from '../lib/api'
import { platformFeeApi } from '../lib/platformFeeApi'

const unpaid: PlatformFeeBill = {
  id: 'bill-1', week_start: '2026-11-30', week_end: '2026-12-06', due_on: '2026-12-12', amount: 30, booking_count: 2,
  status: 'unpaid', is_closed: false, closed_at: null, close_reason: null, is_overdue: false,
  payment_id: null, payment_status: null, payment_reference: null, payment_submitted_at: null, payment_decision_reason: null,
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AdminPlatformFee />
    </MemoryRouter>,
  )
}

describe('AdminPlatformFee', () => {
  beforeEach(() => {
    vi.mocked(platformFeeApi.bills).mockResolvedValue([
      unpaid,
      { ...unpaid, id: 'bill-0', week_start: '2026-11-23', week_end: '2026-11-29', due_on: '2026-12-05', amount: 45, status: 'paid', is_closed: true },
    ])
    vi.mocked(platformFeeApi.submitPayment).mockClear()
  })

  it('shows what is owed, each week with its status, and a short notice while there is no account to pay', async () => {
    renderPage()
    expect(await screen.findByText('Weekly bills')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'To pay now' }).parentElement).toHaveTextContent('1 unpaid week')
    expect(screen.getByText('Paid')).toBeInTheDocument()
    expect(screen.getByText('Closed')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Pay Brinely' })).toHaveTextContent(/payment account is being set up/i)
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText(/online bookings only/i)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Pay this week' })).toHaveLength(1)
  })

  it('shows the QR large while a week is owed, and behind one row while nothing is', async () => {
    const ready = { pay_to_method: 'GCash', pay_to_name: 'Brinely', pay_to_account: '0917 000 0000', qr_image_url: 'https://example.test/qr.png', instructions: null, updated_at: null }
    vi.mocked(platformFeeApi.payTo).mockResolvedValueOnce(ready).mockResolvedValueOnce(ready)
    const owed = renderPage()
    const card = within(await screen.findByRole('region', { name: 'Pay Brinely' }))
    expect(card.getByRole('img', { name: "Brinely's GCash QR code" })).toBeVisible()
    expect(card.queryByText(/nothing to pay/i)).not.toBeInTheDocument()
    owed.unmount()

    vi.mocked(platformFeeApi.bills).mockResolvedValue([{ ...unpaid, status: 'paid', is_closed: true }])
    renderPage()
    const summary = await screen.findByText('Nothing to pay. See how to pay Brinely')
    expect(screen.getByAltText("Brinely's GCash QR code")).not.toBeVisible()
    await userEvent.click(summary)
    expect(screen.getByAltText("Brinely's GCash QR code")).toBeVisible()
  })

  it('sends the payment reference for an unpaid week', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Pay this week' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/not set up yet/i)).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Payment reference number'), 'GC12345678')
    await user.click(within(dialog).getByRole('button', { name: 'Send reference' }))
    await waitFor(() => expect(platformFeeApi.submitPayment).toHaveBeenCalledWith('bill-1', 'GC12345678', ''))
    expect(await screen.findByRole('status')).toHaveTextContent('Payment reference sent')
  })

  it('shows why a payment was not approved', async () => {
    vi.mocked(platformFeeApi.bills).mockResolvedValue([{ ...unpaid, payment_status: 'rejected', payment_decision_reason: 'Reference not found', is_overdue: true }])
    renderPage()
    expect(await screen.findByText('Not approved: Reference not found')).toBeInTheDocument()
    expect(screen.getByText('Overdue')).toBeInTheDocument()
  })

  it('shows no balance or empty message until a failed first load succeeds on retry', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.bills).mockRejectedValue(new Error('Offline'))
    renderPage()
    expect(screen.getByText(/loading the platform fee/i)).toHaveAttribute('role', 'status')
    expect(screen.queryByText('To pay now')).not.toBeInTheDocument()
    const alert = await screen.findByRole('alert')
    expect(screen.queryByText(/Php |nothing to pay|no bills yet/i)).not.toBeInTheDocument()
    expect(screen.queryByText('To pay now')).not.toBeInTheDocument()

    vi.mocked(platformFeeApi.bills).mockResolvedValue([])
    within(alert).getByRole('button', { name: 'Try again' }).focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Nothing to pay right now.')).toBeInTheDocument()
    expect(screen.getByText('Php 0.00')).toBeInTheDocument()
    expect(screen.getByText(/no bills yet/i)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the last balance and bills when a refresh fails and retries them', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Paid')
    vi.mocked(platformFeeApi.bills).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([])
    await user.click(screen.getByRole('button', { name: 'Save reminder' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/may be out of date/i)
    expect(screen.getByText('To pay now').parentElement).toHaveTextContent('Php 30.00')
    expect(screen.getByText('Paid')).toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/no bills yet/i)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('distinguishes unavailable payment details from an unset account on the page and in the dialog', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.payTo).mockRejectedValueOnce(new Error('Offline'))
    renderPage()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/could not load .*payment details/i)
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.queryByText(/being set up|QR code will appear/i)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Pay this week' }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.queryByText(/not set up yet/i)).not.toBeInTheDocument()
    expect(dialog.getByRole('alert')).toHaveTextContent(/could not load .*payment details/i)
    await user.click(dialog.getByRole('button', { name: 'Try again' }))
    expect(await dialog.findByText(/not set up yet/i)).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText(/being set up/i)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows bills even if the week, reminder and notices fail', async () => {
    vi.mocked(platformFeeApi.currentWeek).mockRejectedValueOnce(new Error('Offline'))
    vi.mocked(platformFeeApi.reminder).mockRejectedValueOnce(new Error('Offline'))
    vi.mocked(api.notifications).mockRejectedValueOnce(new Error('Offline'))
    renderPage()
    expect(await screen.findByRole('button', { name: 'Pay this week' })).toBeInTheDocument()
    expect(screen.queryByText(/this week so far|recent notices/i)).not.toBeInTheDocument()
  })

  it('does not wait for payment details or optional information to show the bills', async () => {
    vi.mocked(platformFeeApi.payTo).mockReturnValueOnce(new Promise(() => {}))
    vi.mocked(platformFeeApi.currentWeek).mockReturnValueOnce(new Promise(() => {}))
    renderPage()
    expect(await screen.findByText('Paid')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/loading .*payment details/i)
    expect(screen.queryByText(/being set up/i)).not.toBeInTheDocument()
  })
})
