import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
    qr: vi.fn(), proofIds: vi.fn(), proof: vi.fn(),
  },
}))

vi.mock('../lib/feePictures', async (original) => ({
  ...(await original<typeof import('../lib/feePictures')>()), prepareFeeProof: vi.fn(), saveFeePicture: vi.fn(async () => 'downloaded'),
}))

import { api } from '../lib/api'
import { prepareFeeProof, saveFeePicture } from '../lib/feePictures'
import { platformFeeApi } from '../lib/platformFeeApi'

const unpaid: PlatformFeeBill = {
  id: 'bill-1', week_start: '2026-11-30', week_end: '2026-12-06', due_on: '2026-12-12', amount: 30, booking_count: 2,
  status: 'unpaid', is_closed: false, closed_at: null, close_reason: null, is_overdue: false,
  payment_id: null, payment_status: null, payment_reference: null, payment_submitted_at: null, payment_decision_reason: null,
}

const shot = { mime_type: 'image/png' as const, image_base64: 'iVBORw0KGgo=' }
const qr = { ...shot, id: 'qr-1', updated_at: '2026-12-01T00:00:00.000Z' }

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
    vi.mocked(platformFeeApi.submitPayment).mockReset().mockResolvedValue('pay-1')
    vi.mocked(platformFeeApi.qr).mockReset().mockResolvedValue(null)
    vi.mocked(platformFeeApi.proofIds).mockReset().mockResolvedValue([])
    vi.mocked(platformFeeApi.proof).mockReset()
    vi.mocked(prepareFeeProof).mockReset().mockResolvedValue(shot)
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
    const ready = { pay_to_method: 'Online payment', pay_to_name: 'Brinely', pay_to_account: '0000 000 0000', qr_image_url: 'https://example.test/qr.png', instructions: null, updated_at: null }
    vi.mocked(platformFeeApi.payTo).mockResolvedValueOnce(ready).mockResolvedValueOnce(ready)
    const owed = renderPage()
    const card = within(await screen.findByRole('region', { name: 'Pay Brinely' }))
    expect(await card.findByRole('img', { name: 'Brinely’s payment QR code' })).toBeVisible()
    expect(card.queryByText(/nothing to pay/i)).not.toBeInTheDocument()
    owed.unmount()

    vi.mocked(platformFeeApi.bills).mockResolvedValue([{ ...unpaid, status: 'paid', is_closed: true }])
    renderPage()
    const summary = await screen.findByText('Nothing to pay. See how to pay Brinely')
    expect(await screen.findByAltText('Brinely’s payment QR code')).not.toBeVisible()
    await userEvent.click(summary)
    expect(screen.getByAltText('Brinely’s payment QR code')).toBeVisible()
  })

  it('sends the payment reference for an unpaid week', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Pay this week' }))
    const dialog = screen.getByRole('dialog')
    expect(await within(dialog).findByText(/not set up yet/i)).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Payment reference number'), 'GC12345678')
    await user.click(within(dialog).getByRole('button', { name: 'Send reference' }))
    await waitFor(() => expect(platformFeeApi.submitPayment).toHaveBeenCalledWith('bill-1', 'GC12345678', '', null))
    expect(await screen.findByText(/^Payment reference sent/)).toHaveFocus()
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
    vi.mocked(platformFeeApi.payTo).mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce(new Error('Offline'))
    renderPage()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/could not load .*payment details/i)
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.queryByText(/being set up|QR code will appear/i)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Pay this week' }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.queryByText(/not set up yet/i)).not.toBeInTheDocument()
    expect(await dialog.findByRole('alert')).toHaveTextContent(/could not load .*payment details/i)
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

  async function openPay(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: 'Pay this week' }))
    return screen.getByRole('dialog')
  }

  async function addScreenshot(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
    await user.upload(within(dialog).getByLabelText(/add screenshot/i), new File(['x'], 'receipt.png', { type: 'image/png' }))
    await within(dialog).findByAltText('Your payment screenshot')
  }

  it('counts the uploaded QR as set up, and lets it be saved', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.qr).mockResolvedValue(qr)
    renderPage()
    const card = within(await screen.findByRole('region', { name: 'Pay Brinely' }))
    expect(card.getByAltText('Brinely’s payment QR code')).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=')
    expect(screen.queryByText(/being set up/i)).not.toBeInTheDocument()
    await user.click(card.getByRole('button', { name: 'Save QR picture' }))
    expect(saveFeePicture).toHaveBeenCalledWith(qr, 'brinely-payment-qr')
    expect(await card.findByText(/QR picture saved/)).toBeInTheDocument()
  })

  it('prefers the uploaded QR over the older link, and keeps the account usable when the QR fails to load', async () => {
    const user = userEvent.setup()
    const details = { pay_to_method: null, pay_to_name: 'Sample', pay_to_account: '0000 000 0000', qr_image_url: 'https://example.test/old.png', instructions: null, updated_at: null }
    vi.mocked(platformFeeApi.payTo).mockResolvedValueOnce(details)
    vi.mocked(platformFeeApi.qr).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(qr)
    renderPage()
    const card = within(await screen.findByRole('region', { name: 'Pay Brinely' }))
    expect(await card.findByRole('alert')).toHaveTextContent(/could not load .*QR picture/i)
    expect(card.queryByRole('img')).not.toBeInTheDocument()
    await user.click(card.getByRole('button', { name: 'Copy account number' }))
    expect(await navigator.clipboard.readText()).toBe('00000000000')
    await user.click(card.getByRole('button', { name: 'Try again' }))
    expect(await card.findByAltText('Brinely’s payment QR code')).toHaveAttribute('src', expect.stringMatching(/^data:image\/png/))
  })

  it('does not call the account missing when only the QR could not be read', async () => {
    vi.mocked(platformFeeApi.qr).mockRejectedValue(new Error('Offline'))
    renderPage()
    expect(await screen.findByText(/could not load .*QR picture/i)).toBeInTheDocument()
    expect(screen.queryByText(/being set up/i)).not.toBeInTheDocument()
  })

  it('opens on the amount, not the reference field, and says one transfer for each bill', async () => {
    const user = userEvent.setup()
    renderPage()
    const dialog = await openPay(user)
    expect(within(dialog).getByRole('heading', { name: /^Pay Php\s30\.00$/ })).toHaveFocus()
    expect(within(dialog).getByText(/one transfer for this week’s bill only/i)).toBeInTheDocument()
    await user.tab({ shift: true })
    expect(within(dialog).getByRole('button', { name: 'Send reference' })).toHaveFocus()
  })

  it('sends, replaces and removes the optional screenshot, and needs the reference', async () => {
    const user = userEvent.setup()
    renderPage()
    const dialog = await openPay(user)
    await addScreenshot(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: 'Send reference' }))
    expect(platformFeeApi.submitPayment).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Remove screenshot' }))
    expect(within(dialog).queryByAltText('Your payment screenshot')).not.toBeInTheDocument()
    await addScreenshot(user, dialog)
    await user.type(within(dialog).getByLabelText('Payment reference number'), 'OP12345678')
    await user.click(within(dialog).getByRole('button', { name: 'Send reference' }))
    await waitFor(() => expect(platformFeeApi.submitPayment).toHaveBeenCalledWith('bill-1', 'OP12345678', '', shot))
  })

  it('keeps everything typed when a screenshot fails, and can send without it', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.submitPayment).mockRejectedValueOnce(new Error('Could not reach bRineLy.'))
    renderPage()
    const dialog = await openPay(user)
    await user.type(within(dialog).getByLabelText('Payment reference number'), 'OP12345678')
    await user.type(within(dialog).getByLabelText('Note (optional)'), 'From Ana')
    await addScreenshot(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: 'Send reference' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not reach bRineLy.')
    expect(within(dialog).getByLabelText('Payment reference number')).toHaveValue('OP12345678')
    expect(within(dialog).getByAltText('Your payment screenshot')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Send without screenshot' }))
    await waitFor(() => expect(platformFeeApi.submitPayment).toHaveBeenLastCalledWith('bill-1', 'OP12345678', 'From Ana', null))
    expect(await screen.findByText(/^Payment reference sent/)).toBeInTheDocument()
  })

  it('does not offer sending without the screenshot for a reused reference', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.submitPayment).mockRejectedValueOnce(
      Object.assign(new Error('This reference number was already used for another payment. Check it and try again.'), { code: '23505' }))
    renderPage()
    const dialog = await openPay(user)
    await user.type(within(dialog).getByLabelText('Payment reference number'), 'OP12345678')
    await addScreenshot(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: 'Send reference' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already used')
    expect(within(dialog).queryByRole('button', { name: 'Send without screenshot' })).not.toBeInTheDocument()
  })

  it('reports success when the payment was saved but its answer was lost', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.submitPayment).mockRejectedValueOnce(new Error('Could not reach bRineLy.'))
    renderPage()
    const dialog = await openPay(user)
    vi.mocked(platformFeeApi.bills).mockResolvedValue([{ ...unpaid, status: 'payment_sent', payment_id: 'pay-1', payment_reference: 'OP12345678' }])
    await user.type(within(dialog).getByLabelText('Payment reference number'), 'OP12345678')
    await user.click(within(dialog).getByRole('button', { name: 'Send reference' }))
    expect(await screen.findByText(/^Payment reference sent/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('says why a screenshot could not be used, and keeps a typed reference after a tap outside', async () => {
    const user = userEvent.setup()
    vi.mocked(prepareFeeProof).mockRejectedValueOnce(new Error('This screenshot is still too large after shrinking.'))
    renderPage()
    const dialog = await openPay(user)
    await user.upload(within(dialog).getByLabelText(/add screenshot/i), new File(['x'], 'receipt.png', { type: 'image/png' }))
    expect(await within(dialog).findByText(/still too large/)).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Payment reference number'), 'OP12')
    await user.click(dialog.parentElement!)
    expect(within(dialog).getByLabelText('Payment reference number')).toHaveValue('OP12')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('shows the paid date, and fetches the sent screenshot only when it is opened', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.bills).mockResolvedValue([{ ...unpaid, status: 'paid', is_closed: true, closed_at: '2026-12-08T03:00:00.000Z', payment_id: 'pay-1', payment_reference: 'OP1' }])
    vi.mocked(platformFeeApi.proofIds).mockResolvedValue(['pay-1'])
    vi.mocked(platformFeeApi.proof).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(shot)
    renderPage()
    expect(await screen.findByText('Paid Dec 8, 2026')).toBeInTheDocument()
    const view = await screen.findByRole('button', { name: /View your screenshot/ })
    expect(platformFeeApi.proof).not.toHaveBeenCalled()
    await user.click(view)
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Try again' }))
    expect(await screen.findByAltText('Screenshot sent with the payment')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(view).toHaveFocus()
  })

  it('promises notices and reminders in the app only', async () => {
    vi.mocked(api.notifications).mockResolvedValueOnce([{ id: 'n1', user_id: 'admin-1', title: 'Platform fee paid', body: 'Thank you', read: false, created_at: '2026-12-08T03:00:00.000Z' }])
    renderPage()
    expect(await screen.findByText('Recent notices')).toBeInTheDocument()
    expect(await screen.findByText('My payment reminder')).toBeInTheDocument()
    expect(screen.queryByText(/email/i)).not.toBeInTheDocument()
  })

  const comeBack = () => fireEvent(document, new Event('visibilitychange'))
  const newQr = { ...qr, id: 'qr-2', image_base64: 'iVBORw0KGgoAAA==' }
  const newSrc = 'data:image/png;base64,iVBORw0KGgoAAA=='

  function holdNextQr() {
    let finish!: (value: typeof qr) => void
    let fail!: (error: Error) => void
    vi.mocked(platformFeeApi.qr).mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject }))
    return { finish: (value: typeof qr) => act(async () => finish(value)), fail: () => act(async () => fail(new Error('Offline'))) }
  }

  it('keeps the open pay card and its focus on screen while it refreshes on return', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.bills).mockResolvedValue([])
    vi.mocked(platformFeeApi.qr).mockResolvedValue(qr)
    renderPage()
    await user.click(await screen.findByText('Nothing to pay. See how to pay Brinely'))
    const save = screen.getByRole('button', { name: 'Save QR picture' })
    save.focus()
    const next = holdNextQr()
    comeBack()
    await waitFor(() => expect(platformFeeApi.qr).toHaveBeenCalledTimes(2))
    expect(save).toBeVisible()
    expect(screen.queryByText(/loading/i)).not.toBeInTheDocument()
    await next.finish(newQr)
    expect(screen.getByAltText('Brinely’s payment QR code')).toHaveAttribute('src', newSrc)
    expect(save).toBeVisible()
    expect(save).toHaveFocus()
  })

  it('hides the old QR when the pay window opens, until the fresh one arrives', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.qr).mockResolvedValue(qr)
    renderPage()
    await screen.findByAltText('Brinely’s payment QR code')
    const next = holdNextQr()
    const dialog = await openPay(user)
    expect(await within(dialog).findByText('Loading the QR picture…')).toBeInTheDocument()
    expect(screen.queryByAltText('Brinely’s payment QR code')).not.toBeInTheDocument()
    await next.finish(newQr)
    expect(within(dialog).getByAltText('Brinely’s payment QR code')).toHaveAttribute('src', newSrc)
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('refreshes an open pay window quietly, and says so only when the details changed', async () => {
    const user = userEvent.setup()
    vi.mocked(platformFeeApi.qr).mockResolvedValue(qr)
    renderPage()
    const dialog = await openPay(user)
    const picture = await within(dialog).findByAltText('Brinely’s payment QR code')
    const reference = within(dialog).getByLabelText('Payment reference number')
    await user.type(reference, 'OP12345678')

    const failing = holdNextQr()
    comeBack()
    await failing.fail()
    comeBack()
    await waitFor(() => expect(platformFeeApi.qr).toHaveBeenCalledTimes(4))
    expect(picture).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()

    const next = holdNextQr()
    comeBack()
    await waitFor(() => expect(platformFeeApi.qr).toHaveBeenCalledTimes(5))
    expect(picture).toBeInTheDocument()
    await next.finish(newQr)
    expect(within(dialog).getByRole('alert')).toHaveTextContent('The payment details changed. Use the new QR.')
    expect(within(dialog).getByAltText('Brinely’s payment QR code')).toHaveAttribute('src', newSrc)
    expect(reference).toHaveValue('OP12345678')
    expect(reference).toHaveFocus()
  })

  it('says when only the account changed while the pay window was open', async () => {
    const user = userEvent.setup()
    const details = { pay_to_method: null, pay_to_name: 'Sample', pay_to_account: '1', qr_image_url: null, instructions: null, updated_at: null }
    vi.mocked(platformFeeApi.payTo).mockResolvedValueOnce(details).mockResolvedValueOnce(details).mockResolvedValueOnce({ ...details, pay_to_account: '2' })
    renderPage()
    const dialog = await openPay(user)
    await within(dialog).findByText('1')
    comeBack()
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The payment details changed. Check them before you pay.')
    expect(within(dialog).getByText('2')).toBeInTheDocument()
  })

  it('announces progress in one mounted live region and keeps focus while preparing and sending', async () => {
    const user = userEvent.setup()
    let prepared!: (picture: typeof shot) => void
    let fail!: (error: Error) => void
    vi.mocked(prepareFeeProof).mockReturnValueOnce(new Promise((resolve) => { prepared = resolve }))
    vi.mocked(platformFeeApi.submitPayment).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    renderPage()
    const dialog = await openPay(user)
    await within(dialog).findByText(/not set up yet/i)
    const status = within(dialog).getByRole('status')
    expect(status).toBeEmptyDOMElement()
    await user.type(within(dialog).getByLabelText('Payment reference number'), 'OP12345678')
    const picker = within(dialog).getByLabelText(/add screenshot/i)
    await user.upload(picker, new File(['x'], 'receipt.png', { type: 'image/png' }))
    expect(status).toHaveTextContent('Preparing the screenshot…')
    expect(picker).toHaveFocus()
    expect(picker).toHaveAttribute('aria-disabled', 'true')
    expect(picker).toBeEnabled()
    expect(dialog.querySelector('label[for="' + picker.id + '"]')).toHaveAttribute('aria-disabled', 'true')
    expect(fireEvent.click(picker)).toBe(false)
    const send = within(dialog).getByRole('button', { name: 'Send reference' })
    await user.click(send)
    expect(platformFeeApi.submitPayment).not.toHaveBeenCalled()
    await act(async () => prepared(shot))
    expect(status).toHaveTextContent('Screenshot added.')

    await user.click(send)
    expect(status).toHaveTextContent('Sending…')
    expect(send).toHaveFocus()
    await user.click(send)
    await user.keyboard('{Escape}')
    expect(platformFeeApi.submitPayment).toHaveBeenCalledTimes(1)
    await act(async () => fail(new Error('Could not reach bRineLy.')))
    expect(send).toHaveFocus()
    await user.click(within(dialog).getByRole('button', { name: 'Remove screenshot' }))
    expect(within(dialog).getByLabelText(/add screenshot/i)).toHaveFocus()
    expect(status).toBeInTheDocument()
  })
})
