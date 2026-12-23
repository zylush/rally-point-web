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
    qr: vi.fn(), setQr: vi.fn(), proofIds: vi.fn(), proof: vi.fn(),
  },
}))

vi.mock('../lib/feePictures', async (original) => ({
  ...(await original<typeof import('../lib/feePictures')>()), prepareFeeQr: vi.fn(),
}))

import { prepareFeeQr } from '../lib/feePictures'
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

const picture = { mime_type: 'image/png' as const, image_base64: 'iVBORw0KGgo=' }
const savedQr = { ...picture, id: 'qr-1', updated_at: '2026-12-01T00:00:00.000Z' }

describe('SuperadminFeeBills', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(platformFeeApi.allBills).mockReset().mockResolvedValue([bill])
    vi.mocked(platformFeeApi.payTo).mockReset().mockResolvedValue({ ...emptyDetails, pay_to_name: 'Saved name' })
    vi.mocked(platformFeeApi.qr).mockReset().mockResolvedValue(null)
    vi.mocked(platformFeeApi.setQr).mockReset().mockResolvedValue(undefined)
    vi.mocked(platformFeeApi.proofIds).mockReset().mockResolvedValue([])
    vi.mocked(platformFeeApi.proof).mockReset().mockResolvedValue(picture)
    vi.mocked(prepareFeeQr).mockReset().mockResolvedValue(picture)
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
    let failed = false
    vi.mocked(platformFeeApi.allBills).mockImplementation(async (status) => {
      if (status === 'paid' && !failed) {
        failed = true
        throw new Error('Offline')
      }
      return []
    })
    await user.selectOptions(screen.getByLabelText('Show'), 'paid')
    const alert = await screen.findByRole('alert')
    expect(screen.queryByText(/Club Two|no bills here yet/i)).not.toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(vi.mocked(platformFeeApi.allBills).mock.calls.filter(([status]) => status === 'paid')).toHaveLength(2)
    expect(await screen.findByText('No bills here yet.')).toBeInTheDocument()
    expect(screen.getByLabelText('Account name')).toHaveValue('Saved name draft')
  })

  it('hides rows immediately on filter change and ignores a late answer for the earlier filter', async () => {
    const user = userEvent.setup()
    render(<SuperadminFeeBills />)
    await screen.findByText('Club One')
    let finish!: (rows: PlatformFeeBillRow[]) => void
    vi.mocked(platformFeeApi.allBills).mockImplementation((status) => {
      if (status === 'unpaid') return new Promise((resolve) => { finish = resolve })
      return Promise.resolve(status === 'paid' ? [{ ...bill, club_name: 'Paid Club', status: 'paid' }] : [bill])
    })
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

  it('counts waiting payments under every filter', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.allBills).mockImplementation(async (status) => (status === 'paid' ? [] : [bill]))
    render(<SuperadminFeeBills />)
    expect(await screen.findByText('1 payment waits for you to check.')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Show'), 'paid')
    expect(await screen.findByText('No bills here yet.')).toBeInTheDocument()
    expect(screen.getByText('1 payment waits for you to check.')).toBeInTheDocument()
    expect(platformFeeApi.allBills).toHaveBeenCalledWith(null)
  })

  it('opens the proof beside Approve and Reject, or says there is none', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.allBills).mockResolvedValue([bill, { ...bill, id: 'bill-2', club_name: 'Club Two', payment_id: 'pay-2' }])
    vi.mocked(platformFeeApi.proofIds).mockResolvedValue(['pay-1'])
    render(<SuperadminFeeBills />)
    const view = await screen.findByRole('button', { name: /^View proof, Club One/ })
    expect(screen.getAllByText('No screenshot sent')).toHaveLength(1)
    expect(platformFeeApi.proof).not.toHaveBeenCalled()
    await user.click(view)
    const dialog = within(screen.getByRole('dialog'))
    expect(await dialog.findByAltText('Screenshot sent with the payment')).toBeInTheDocument()
    expect(dialog.getByText('1234')).toBeInTheDocument()
    expect(platformFeeApi.proof).toHaveBeenCalledWith('pay-1')
  })

  it('does not claim there is no screenshot when the check failed', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.proofIds).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(['pay-1'])
    render(<SuperadminFeeBills />)
    const again = await screen.findByRole('button', { name: /^Check again for a screenshot/ })
    expect(screen.getByText('Could not check for a screenshot.')).toBeInTheDocument()
    expect(screen.queryByText('No screenshot sent')).not.toBeInTheDocument()
    await user.click(again)
    expect(await screen.findByRole('button', { name: /^View proof/ })).toBeInTheDocument()
  })

  it('previews a QR before saving it, and keeps the preview when saving fails', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.payTo).mockResolvedValue(emptyDetails)
    render(<SuperadminFeeBills />)
    await user.click(await screen.findByRole('button', { name: 'Set up payment' }))
    await user.upload(screen.getByLabelText('Upload QR picture'), new File(['x'], 'qr.png', { type: 'image/png' }))
    expect(await screen.findByAltText('New QR picture, not saved yet')).toBeInTheDocument()
    expect(screen.getByText(/Scan this with your phone to check it before you save/)).toBeInTheDocument()
    expect(platformFeeApi.setQr).not.toHaveBeenCalled()

    let fail!: (error: Error) => void
    vi.mocked(platformFeeApi.setQr).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await user.click(screen.getByRole('button', { name: 'Save this QR picture' }))
    const picker = screen.getByLabelText('Choose another picture')
    expect(picker).toHaveAttribute('aria-disabled', 'true')
    expect(picker).toBeEnabled()
    expect(fireEvent.click(picker)).toBe(false)
    await act(async () => fail(new Error('Offline')))
    expect(picker).not.toHaveAttribute('aria-disabled')
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline')
    expect(screen.getByAltText('New QR picture, not saved yet')).toBeInTheDocument()

    vi.mocked(platformFeeApi.qr).mockResolvedValue(savedQr)
    await user.click(screen.getByRole('button', { name: 'Save this QR picture' }))
    expect(platformFeeApi.setQr).toHaveBeenLastCalledWith(picture)
    expect(await screen.findByAltText('Brinely’s current QR picture')).toBeInTheDocument()
    expect(screen.queryByText(/Clubs cannot see where to pay yet/)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Replace QR picture')).toBeInTheDocument()
  })

  it('refuses a picture that cannot be opened', async () => {
    const user = userEvent.setup()
    render(<SuperadminFeeBills />)
    await user.click(await screen.findByText('Set up payment details'))
    await user.upload(screen.getByLabelText('Upload QR picture'), new File(['x'], 'qr.png', { type: 'image/png' }))
    fireEvent.error(await screen.findByAltText('New QR picture, not saved yet'))
    expect(screen.getByRole('alert')).toHaveTextContent('could not be opened')
    expect(screen.getByRole('button', { name: 'Save this QR picture' })).toBeDisabled()
  })

  it('removes the QR only after a confirmation that promises only the account details', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.payTo).mockResolvedValue({ ...emptyDetails, pay_to_account: '1', qr_image_url: 'https://example.test/old.png' })
    vi.mocked(platformFeeApi.qr).mockResolvedValue(savedQr)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    render(<SuperadminFeeBills />)
    await user.click(await screen.findByText('Change payment details'))
    const remove = await screen.findByRole('button', { name: 'Remove QR picture' })
    await user.click(remove)
    expect(platformFeeApi.setQr).not.toHaveBeenCalled()
    expect(confirm).toHaveBeenCalledWith('Remove Brinely’s QR picture? Club admins will see only the account details.')
    await user.click(remove)
    expect(platformFeeApi.setQr).toHaveBeenCalledWith(null)
    confirm.mockRestore()
  })

  it('warns that clubs will have nowhere to pay when the QR is all there is', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.payTo).mockResolvedValue(emptyDetails)
    vi.mocked(platformFeeApi.qr).mockResolvedValue(savedQr)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false)
    render(<SuperadminFeeBills />)
    await user.click(await screen.findByText('Change payment details'))
    await user.click(await screen.findByRole('button', { name: 'Remove QR picture' }))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('will not see where to pay'))
    confirm.mockRestore()
  })

  it('never writes an older link back after a QR upload, and keeps the draft', async () => {
    const user = userEvent.setup()
    const old = { ...emptyDetails, pay_to_account: '1', qr_image_url: 'https://example.test/old.png' }
    vi.mocked(platformFeeApi.payTo).mockResolvedValue(old)
    render(<SuperadminFeeBills />)
    await user.click(await screen.findByText('Change payment details'))
    await user.type(screen.getByLabelText('Account name'), 'New')
    await user.click(screen.getByRole('button', { name: 'Save payment details' }))
    await screen.findByText('Brinely’s payment details saved.')
    await user.type(screen.getByLabelText('Account name'), 'er')
    await user.upload(screen.getByLabelText('Upload QR picture'), new File(['x'], 'qr.png', { type: 'image/png' }))
    vi.mocked(platformFeeApi.payTo).mockClear().mockResolvedValue({ ...old, qr_image_url: null })
    vi.mocked(platformFeeApi.qr).mockResolvedValue(savedQr)
    await user.click(await screen.findByRole('button', { name: 'Save this QR picture' }))
    await screen.findByAltText('Brinely’s current QR picture')
    expect(platformFeeApi.payTo).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: 'QR picture' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Save payment details' }))
    expect(platformFeeApi.setPayTo).toHaveBeenLastCalledWith(expect.objectContaining({ pay_to_name: 'Newer', qr_image_url: null }))
  })

  it('reads the link again before saving, and saves nothing when it cannot', async () => {
    const user = userEvent.setup()
    const old = { ...emptyDetails, pay_to_account: '1', qr_image_url: 'https://example.test/old.png' }
    vi.mocked(platformFeeApi.payTo).mockResolvedValueOnce(old).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue({ ...old, qr_image_url: null })
    render(<SuperadminFeeBills />)
    await user.click(await screen.findByText('Change payment details'))
    await user.click(screen.getByRole('button', { name: 'Save payment details' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline')
    expect(platformFeeApi.setPayTo).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save payment details' }))
    expect(platformFeeApi.setPayTo).toHaveBeenCalledWith(expect.objectContaining({ pay_to_account: '1', qr_image_url: null }))
  })

  it('refreshes all three reads on a filter change, and claims no screenshot is missing until then', async () => {
    const user = userEvent.setup()
    render(<SuperadminFeeBills />)
    expect(await screen.findByText('No screenshot sent')).toBeInTheDocument()
    let finish!: (ids: string[]) => void
    vi.mocked(platformFeeApi.allBills).mockClear().mockResolvedValue([{ ...bill, club_name: 'Club New', payment_id: 'pay-new' }])
    vi.mocked(platformFeeApi.proofIds).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await user.selectOptions(screen.getByLabelText('Show'), 'payment_sent')
    expect(await screen.findByText('Club New')).toBeInTheDocument()
    expect(screen.getByText('Checking for a screenshot…')).toBeInTheDocument()
    expect(screen.queryByText('No screenshot sent')).not.toBeInTheDocument()
    expect(vi.mocked(platformFeeApi.allBills).mock.calls).toEqual([[null], ['payment_sent']])
    await act(async () => finish(['pay-new']))
    expect(screen.getByRole('button', { name: /^View proof, Club New/ })).toBeInTheDocument()
  })

  it('passes a stored QR link through unchanged when saving the account details', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.payTo).mockResolvedValue({ ...emptyDetails, pay_to_account: '1', qr_image_url: 'https://example.test/old.png' })
    render(<SuperadminFeeBills />)
    await user.click(await screen.findByText('Change payment details'))
    await user.type(screen.getByLabelText('Account name'), 'New')
    await user.click(screen.getByRole('button', { name: 'Save payment details' }))
    expect(platformFeeApi.setPayTo).toHaveBeenCalledWith(expect.objectContaining({ pay_to_name: 'New', qr_image_url: 'https://example.test/old.png' }))
    expect(platformFeeApi.setQr).not.toHaveBeenCalled()
    expect(screen.queryByLabelText(/QR picture link/)).not.toBeInTheDocument()
  })
})
