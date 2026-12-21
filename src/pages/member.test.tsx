import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Profile, Transaction } from '../types'
import { api } from '../lib/api'
import { MemberNotifications, MemberTransactions } from './member'

const memberUser = {
  id: 'u-member',
  email: 'member@brinely.info',
  full_name: 'Jamie Player',
  phone: null,
  role: 'member',
  created_at: '2026-01-01T00:00:00.000Z',
} satisfies Profile
let currentMemberUser: Profile = memberUser
const auth = vi.hoisted(() => ({
  signOut: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: currentMemberUser,
    loading: false,
    demo: true,
    signIn: vi.fn(),
    signUpMember: vi.fn(),
    signOut: auth.signOut,
    refresh: vi.fn(),
  }),
}))

vi.mock('../lib/api', () => ({
  api: {
    memberForUser: vi.fn(),
    notifications: vi.fn(),
    transactions: vi.fn(),
    payMembership: vi.fn(),
    markNotifRead: vi.fn(),
  },
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('MemberNotifications loading', () => {
  const notice = { id: 'notice-1', user_id: memberUser.id, title: 'Court ready', body: 'See you soon', read: false, created_at: '2026-09-19T00:00:00.000Z' }

  beforeEach(() => {
    currentMemberUser = memberUser
    vi.mocked(api.notifications).mockReset()
    vi.mocked(api.notifications).mockResolvedValue([])
    vi.mocked(api.markNotifRead).mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    currentMemberUser = memberUser
  })

  it('shows loading, reports a failed load and retries to an empty inbox', async () => {
    const user = userEvent.setup()
    vi.mocked(api.notifications).mockRejectedValueOnce(new Error('offline'))
    render(<MemoryRouter><MemberNotifications /></MemoryRouter>)

    expect(screen.getByRole('status')).toHaveTextContent(/loading your notifications/i)
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load your notifications/i)
    expect(screen.queryByText(/no notifications/i)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/no notifications yet/i)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(api.notifications).toHaveBeenCalledTimes(2)
  })

  it('keeps a failed mark unread and lets the player try the same notification again', async () => {
    const user = userEvent.setup()
    vi.mocked(api.notifications).mockResolvedValueOnce([notice]).mockResolvedValue([{ ...notice, read: true }])
    vi.mocked(api.markNotifRead).mockRejectedValueOnce(new Error('offline'))
    render(<MemoryRouter><MemberNotifications /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: /Court ready/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not mark.*as read/i)
    expect(screen.getByText('New')).toBeInTheDocument()
    expect(api.notifications).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: /Court ready/ }))
    await waitFor(() => expect(screen.queryByText('New')).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('sends one mark per unread notification and retries only the failed refresh', async () => {
    const user = userEvent.setup()
    const mark = deferred<void>()
    vi.mocked(api.markNotifRead).mockReturnValueOnce(mark.promise)
    vi.mocked(api.notifications)
      .mockResolvedValueOnce([notice, { ...notice, id: 'old', title: 'Earlier', read: true }])
      .mockRejectedValueOnce(new Error('offline'))
    render(<MemoryRouter><MemberNotifications /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: /Earlier/ }))
    expect(api.markNotifRead).not.toHaveBeenCalled()
    const button = screen.getByRole('button', { name: /Court ready/ })
    await user.dblClick(button)
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(api.markNotifRead).toHaveBeenCalledTimes(1)
    await act(async () => mark.resolve())
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/may be out of date/i)
    expect(alert).not.toHaveTextContent(/mark.*as read/i)
    expect(screen.getByText('Court ready')).toBeInTheDocument()
    expect(screen.queryByText('New')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/no notifications yet/i)).toBeInTheDocument()
    expect(api.markNotifRead).toHaveBeenCalledTimes(1)
  })

  it('clears the previous inbox and ignores a late mark after the player changes', async () => {
    const user = userEvent.setup()
    const mark = deferred<void>()
    vi.mocked(api.markNotifRead).mockReturnValueOnce(mark.promise)
    vi.mocked(api.notifications).mockResolvedValueOnce([notice])
    const view = render(<MemoryRouter><MemberNotifications /></MemoryRouter>)
    await user.click(await screen.findByRole('button', { name: /Court ready/ }))

    currentMemberUser = { ...memberUser, id: 'another-member' }
    view.rerender(<MemoryRouter><MemberNotifications /></MemoryRouter>)
    expect(screen.queryByText('Court ready')).not.toBeInTheDocument()
    await act(async () => mark.resolve())
    expect(api.notifications).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/no notifications yet/i)).toBeInTheDocument()
  })

  it('does not refetch for a new profile object with the same user ID, but refetches for a different ID', async () => {
    const view = render(
      <MemoryRouter>
        <MemberNotifications />
      </MemoryRouter>,
    )
    await waitFor(() => expect(api.notifications).toHaveBeenCalledTimes(1))

    currentMemberUser = { ...memberUser }
    await act(async () => view.rerender(
      <MemoryRouter>
        <MemberNotifications />
      </MemoryRouter>,
    ))
    expect(api.notifications).toHaveBeenCalledTimes(1)

    currentMemberUser = { ...memberUser, id: 'another-member' }
    await act(async () => view.rerender(
      <MemoryRouter>
        <MemberNotifications />
      </MemoryRouter>,
    ))
    expect(api.notifications).toHaveBeenCalledWith('another-member')
  })

  it('marks an unread message as read and refreshes its state', async () => {
    const user = userEvent.setup()
    vi.mocked(api.notifications).mockResolvedValueOnce([notice]).mockResolvedValue([{ ...notice, read: true }])
    render(<MemoryRouter><MemberNotifications /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: /Court ready/ }))
    expect(api.markNotifRead).toHaveBeenCalledWith('notice-1')
    await waitFor(() => expect(screen.queryByText('New')).not.toBeInTheDocument())
    expect(api.notifications).toHaveBeenCalledTimes(2)
  })
})

describe('MemberTransactions', () => {
  const charge: Transaction = {
    id: 'tx-1', amount: 2500, type: 'court_rental', description: 'Court A rental',
    created_at: '2026-09-19T00:00:00.000Z',
  }

  afterEach(() => {
    currentMemberUser = memberUser
    vi.mocked(api.transactions).mockReset()
  })

  it('reports a failed load and supports keyboard retry to an empty history', async () => {
    const user = userEvent.setup()
    vi.mocked(api.transactions).mockRejectedValueOnce(new Error('offline')).mockResolvedValue([])
    render(<MemoryRouter><MemberTransactions /></MemoryRouter>)

    expect(screen.getByRole('status')).toHaveTextContent(/loading your transactions/i)
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load your transactions/i)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    screen.getByRole('button', { name: 'Try again' }).focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText(/no transactions yet/i)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(api.transactions).toHaveBeenCalledTimes(2)
  })

  it('keeps rows on a failed refresh until a retry succeeds', async () => {
    const user = userEvent.setup()
    vi.mocked(api.transactions).mockResolvedValueOnce([charge]).mockRejectedValueOnce(new Error('offline')).mockResolvedValue([])
    const view = render(<MemoryRouter><MemberTransactions /></MemoryRouter>)
    expect(await screen.findByText('Court A rental')).toBeInTheDocument()

    currentMemberUser = { ...memberUser }
    view.rerender(<MemoryRouter><MemberTransactions /></MemoryRouter>)
    expect(await screen.findByRole('alert')).toHaveTextContent(/may be out of date/i)
    expect(screen.getByText('Court A rental')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/no transactions yet/i)).toBeInTheDocument()
    expect(screen.queryByText('Court A rental')).not.toBeInTheDocument()
  })

  it('hides previous charges immediately and ignores a late refresh for another player', async () => {
    const refresh = deferred<Transaction[]>()
    vi.mocked(api.transactions).mockResolvedValueOnce([charge]).mockReturnValueOnce(refresh.promise).mockResolvedValue([])
    const view = render(<MemoryRouter><MemberTransactions /></MemoryRouter>)
    expect(await screen.findByText('Court A rental')).toBeInTheDocument()
    currentMemberUser = { ...memberUser }
    view.rerender(<MemoryRouter><MemberTransactions /></MemoryRouter>)
    currentMemberUser = { ...memberUser, id: 'another-member' }
    view.rerender(<MemoryRouter><MemberTransactions /></MemoryRouter>)
    expect(screen.queryByText('Court A rental')).not.toBeInTheDocument()
    await act(async () => refresh.resolve([charge]))
    expect(screen.queryByText('Court A rental')).not.toBeInTheDocument()
    expect(screen.getByText(/no transactions yet/i)).toBeInTheDocument()
  })

  it('renders transaction descriptions, types, and amounts', async () => {
    vi.mocked(api.transactions).mockResolvedValue([charge])
    render(<MemoryRouter><MemberTransactions /></MemoryRouter>)

    expect(await screen.findByText('Court A rental')).toBeInTheDocument()
    expect(screen.getByText(/court rental/)).toBeInTheDocument()
    expect(screen.getByText('Php 2,500.00')).toBeInTheDocument()
  })
})
