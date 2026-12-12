import { beforeEach, describe, expect, it } from 'vitest'
import type { Booking } from '../../types'
import { localRangeISO, ymdLocal } from '../../types'
import { api } from '../api'
import { setActiveClubId } from '../clubContext'
import { demoStore } from '../demoStore'
import { load, save } from './persistence'

const DAY = ymdLocal(new Date(Date.now() + 5 * 86400000))
const minutes = (count: number) => new Date(Date.now() + count * 60000).toISOString()

describe('demo day schedule', () => {
  beforeEach(() => {
    localStorage.clear()
    setActiveClubId(null)
    demoStore.login('staff@brinely.info', 'staff123')
    const db = load()
    const court = db.courts.find((row) => row.id === 'court_1')!
    const add = (id: string, hour: number, extra: Partial<Booking>) => db.bookings.push({
      id, club_id: court.club_id, venue_id: court.venue_id, court_id: court.id, member_id: 'mem_001',
      ...localRangeISO(DAY, hour, 1), hours: 1, amount: 500, status: 'pending_payment', session_id: null,
      payment_method: null, payment_ref: null, created_at: minutes(0), ...extra,
    })
    add('test-paying', 1, { hold_expires_at: minutes(10) })
    add('test-sent', 2, { hold_expires_at: minutes(-10), payment_submitted_at: minutes(-20), payment_reference: 'REF-77', confirm_by: minutes(600) })
    add('test-lapsed', 3, { hold_expires_at: minutes(-10) })
    add('test-cancelled', 4, { status: 'cancelled' })
    add('test-confirmed', 5, { status: 'confirmed' })
    save(db)
  })

  it('shows held hours apart from booked ones and drops lapsed and cancelled ones', () => {
    const blocks = demoStore.daySchedule(DAY).filter((block) => block.id.startsWith('test-'))
    expect(blocks.map((block) => [block.id, block.status, block.subtitle])).toEqual([
      ['test-paying', 'pending_payment', 'Held while the player pays'],
      ['test-sent', 'pending_payment', 'Payment sent · waiting for the club'],
      ['test-confirmed', 'confirmed', 'online booking'],
    ])
  })

  it('tells the public board only that the hours are reserved', async () => {
    const blocks = (await api.publicDaySchedule(DAY)).filter((block) => block.id.startsWith('test-'))
    expect(blocks.map((block) => block.title)).toEqual(['Reserved', 'Reserved', 'Reserved'])
    expect(JSON.stringify(blocks)).not.toMatch(/Mia|REF-77/)
  })
})
