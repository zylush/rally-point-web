import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api, deskError } from './api'
import { setActiveClubId } from './clubContext'

// The live branch of the desk (rent, add member, extend, end), with Supabase replaced by a
// fake that answers every function call with whatever the test sets.
const live = vi.hoisted(() => {
  const clubId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const rpc = vi.fn(async (_name: string, _args?: Record<string, unknown>) => ({ data: null as unknown, error: null as unknown }))
  return { clubId, rpc }
})

vi.mock('./supabase', () => ({
  isDemoMode: false,
  supabase: { rpc: live.rpc },
}))

const UNAVAILABLE = 'Court rentals at the desk are not available yet. Please try again later.'
const session = { id: 'session-1', court_id: 'court-1', status: 'playing', amount: 500 }

describe('desk calls on the live database', () => {
  beforeEach(() => {
    live.rpc.mockReset()
    setActiveClubId(live.clubId)
  })

  it('sends the active club with a rental and returns the session', async () => {
    live.rpc.mockResolvedValueOnce({ data: session, error: null })
    await expect(api.createRental({ court_id: 'court-1', venue_id: 'venue-1', hours: 2 })).resolves.toEqual(session)
    expect(live.rpc).toHaveBeenCalledWith('create_desk_rental', {
      p_club_id: live.clubId, p_venue_id: 'venue-1', p_court_id: 'court-1', p_member_id: null, p_guest_name: null, p_hours: 2,
    })
  })

  it('shows "not available yet" while a desk function is still paused', async () => {
    const paused = { code: '42501', message: 'permission denied for function end_desk_session' }
    for (const call of [
      () => api.createRental({ court_id: 'court-1', hours: 1 }),
      () => api.addMemberToSession('session-1', 'member-1'),
      () => api.extendSession('session-1', 1),
      () => api.endSession('session-1'),
    ]) {
      live.rpc.mockResolvedValueOnce({ data: null, error: paused })
      await expect(call()).rejects.toThrow(UNAVAILABLE)
    }
  })

  it('keeps the desk function\'s own message, so staff see why it was refused', async () => {
    live.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: '23P01', message: 'This court is already booked for part of that time. Pick another court or fewer hours.' },
    })
    await expect(api.createRental({ court_id: 'court-1', hours: 1 }))
      .rejects.toThrow('This court is already booked for part of that time. Pick another court or fewer hours.')
    live.rpc.mockResolvedValueOnce({ data: null, error: { code: '55000', message: 'This session has already ended' } })
    await expect(api.endSession('session-1')).rejects.toThrow('This session has already ended')
    live.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'Only club staff at this location can start a court rental' } })
    await expect(api.extendSession('session-1', 1)).rejects.toThrow('Only club staff at this location can start a court rental')
  })

  it('maps a missing function and a dropped connection to plain words', () => {
    expect(deskError({ code: 'PGRST202', message: 'Could not find the function' }).message).toBe(UNAVAILABLE)
    expect(deskError({ message: 'TypeError: Failed to fetch' }).message).toBe('Could not reach bRineLy. Check your connection and try again.')
    expect(deskError({ code: '23P01', message: '' }).message).toBe('That court is already booked for part of that time.')
    expect(deskError(null).message).toBe('Something went wrong. Please try again.')
    const err = new Error('already an error')
    expect(deskError(err)).toBe(err)
  })
})
