import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const profile = { id: 'player', email: 'player@example.com', full_name: 'Player', role: 'member' }
const callback = '#access_token=test-access&refresh_token=test-refresh&expires_in=3600&token_type=bearer&type=recovery'
const update = vi.fn()
let dispose: (() => Promise<void>) | undefined

vi.mock('../lib/api', () => ({
  api: {
    claimOwnerClubs: async () => [],
    myClubs: async () => [{ club_id: 'club', name: 'Club', role: 'member' }],
    platformAccess: async () => null,
    processDueReminders: async () => {},
  },
}))
vi.mock('./Clubs', () => ({ ClubDirectory: () => <p>Player home</p>, ClubDetailPage: () => null }))
vi.mock('./Welcome', () => ({ WelcomePage: () => <p>Welcome</p> }))

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  update.mockReset()
  vi.stubEnv('VITE_SUPABASE_URL', 'https://test.invalid')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'test-key')
  vi.stubGlobal('BroadcastChannel', undefined)
  // Exercise the installed implicit-flow client, with all HTTP handled in memory.
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (String(url).includes('/rest/v1/profiles')) return Response.json([profile])
    if (String(url).endsWith('/auth/v1/user')) {
      if (init.method === 'PUT') return update(JSON.parse(String(init.body)))
      return Response.json(profile)
    }
    throw new Error('Unexpected request')
  }))
})

afterEach(async () => {
  cleanup()
  await dispose?.()
  dispose = undefined
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

async function openLink(fragment: string, late = false) {
  await dispose?.()
  vi.resetModules()
  window.history.replaceState(null, '', '/rally-point-web/' + fragment)
  const { supabase } = await import('../lib/supabase')
  dispose = supabase ? () => supabase.auth.dispose() : undefined
  if (late) {
    await supabase!.auth.initialize()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const { AppRoot } = await import('../AppRoot')
  return render(<AppRoot />)
}

async function openForm(late = false) {
  const view = await openLink('?recovery=1' + callback, late)
  await screen.findByRole('heading', { name: 'Set a new password' })
  expect(window.location.pathname + window.location.search + window.location.hash)
    .toBe('/rally-point-web/#/reset-password')
  return view
}

it('survives a late listener and a reload, then clears recovery when leaving', { timeout: 15000 }, async () => {
  const view = await openForm(true)
  const route = window.location.hash
  view.unmount()
  await openLink(route)
  expect(await screen.findByLabelText('New password')).toHaveAttribute('type', 'password')
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await screen.findByText('Player home')
  cleanup()
  await openLink(route)
  expect(await screen.findByRole('alert')).toHaveTextContent(/expired/i)
})

it('checks length and matching fields before sending anything and toggles visibility', async () => {
  await openForm()
  const user = userEvent.setup()
  const password = screen.getByLabelText('New password')
  const repeat = screen.getByLabelText('Repeat new password')
  const save = screen.getByRole('button', { name: 'Save password' })
  await user.type(password, 'short')
  await user.click(screen.getByRole('button', { name: 'Show password' }))
  expect(password).toHaveAttribute('type', 'text')
  await user.click(screen.getByRole('button', { name: 'Hide password' }))
  expect(password).toHaveAttribute('type', 'password')
  await user.click(save)
  expect(password).toHaveFocus()
  expect(password).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByRole('alert')).toHaveTextContent(/6 characters/)
  await user.type(password, '6')
  await user.type(repeat, 'different')
  await user.keyboard('{Enter}')
  expect(repeat).toHaveFocus()
  expect(repeat).toHaveAccessibleDescription(/match/i)
  expect(update).not.toHaveBeenCalled()
})

it('handles refusal, prevents duplicate requests and continues to the player home on success', async () => {
  await openForm()
  const user = userEvent.setup()
  update.mockResolvedValueOnce(Response.json({ message: 'private detail' }, { status: 422 }))
  await user.type(screen.getByLabelText('New password'), 'abcdef')
  await user.type(screen.getByLabelText('Repeat new password'), 'abcdef')
  const save = screen.getByRole('button', { name: 'Save password' })
  await user.click(save)
  expect(await screen.findByRole('alert')).not.toHaveTextContent('private detail')
  expect(update).toHaveBeenCalledWith({ password: 'abcdef', code_challenge: null, code_challenge_method: null })
  let finish!: (result: Response) => void
  update.mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve }))
  await user.click(save)
  expect(save).toBeDisabled()
  expect(save).toHaveAttribute('aria-busy', 'true')
  fireEvent.submit(save.closest('form')!)
  finish(Response.json(profile))
  expect(await screen.findByRole('status')).toHaveTextContent(/password.*changed/i)
  expect(update).toHaveBeenCalledTimes(2)
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText('Player home')
  cleanup()
  await openLink('#/reset-password')
  expect(await screen.findByRole('alert')).toHaveTextContent(/expired/i)
})

it.each([
  '?recovery=1#error=access_denied&error_code=otp_expired&error_description=Expired',
  '?recovery=1&error=access_denied&error_description=Used',
  '#type=recovery&access_token=incomplete',
])('offers another email for a failed link %s even with a previous session', async (link) => {
  const view = await openForm()
  view.unmount()
  await openLink(link)
  expect(await screen.findByRole('alert')).toHaveTextContent(/expired/i)
  expect(window.location.href).not.toMatch(/access_token|error_description/)
  expect(screen.queryByLabelText('New password')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Request a new email' }))
  expect(await screen.findByRole('button', { name: 'Send reset link' })).toBeEnabled()
})

it('does not call an expired sign-up link a password reset', async () => {
  await openLink('#error=access_denied&error_code=otp_expired&error_description=Expired', true)
  await waitFor(() => expect(document.body.textContent).toMatch(/Welcome|page/i))
  expect(screen.queryByText(/reset link/i)).toBeNull()
})

it('leaves an ordinary implicit sign-in on its usual route', async () => {
  await openLink(callback.replace('type=recovery', 'type=signup'), true)
  await screen.findByText('Welcome')
  expect(screen.queryByLabelText('New password')).toBeNull()
})

it('discards recovery tokens even if the link opens in the demo', async () => {
  vi.stubEnv('VITE_SUPABASE_URL', '')
  await openLink(callback)
  expect(window.location.href).not.toMatch(/test-access|test-refresh/)
  expect(await screen.findByRole('alert')).toHaveTextContent(/expired/i)
})

it('offers a fresh email if the session expires while the form is open', async () => {
  await openForm()
  update.mockResolvedValueOnce(Response.json({ message: 'Session expired' }, { status: 401 }))
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('New password'), 'abcdef')
  await user.type(screen.getByLabelText('Repeat new password'), 'abcdef{Enter}')
  expect(await screen.findByRole('button', { name: 'Request a new email' })).toBeEnabled()
  expect(screen.queryByLabelText('New password')).toBeNull()
})

it('scrubs the grant while validation is pending and waits for Auth before routing', async () => {
  let finish!: (result: Response) => void
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve }))
  await openLink(callback)
  expect(window.location.href).not.toMatch(/test-access|test-refresh/)
  expect(screen.queryByText('Welcome')).toBeNull()
  finish(Response.json(profile))
  await screen.findByLabelText('New password')
  window.location.hash = '#/clubs'
  await screen.findByText('Player home')
  window.location.hash = '#/reset-password'
  expect(await screen.findByRole('alert')).toHaveTextContent(/expired/i)
})
