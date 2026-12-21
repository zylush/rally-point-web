import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Booking, CourtDayAvailability, Court, Member, MyClub, Profile, PublicClubDetail } from '../types'
import { localRangeISO, ymdLocal } from '../types'
import { MemberBook } from './MemberBook'

const authState = vi.hoisted(() => ({
  user: null as Profile | null,
  activeClub: null as MyClub | null,
  clubs: [] as MyClub[],
  // The same functions on every render, as the real provider gives.
  joinClub: vi.fn(),
  signOut: vi.fn(),
  switchClub: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ ...authState, loading: false, demo: true }),
}))

const apiMock = vi.hoisted(() => ({
  memberForUser: vi.fn(),
  listVenues: vi.fn(),
  availability: vi.fn(),
  myBookings: vi.fn(),
  createBooking: vi.fn(),
  releaseBookingHold: vi.fn(),
  checkoutPaymentMethods: vi.fn(),
  clubBookingFee: vi.fn(),
  submitBookingPayment: vi.fn(),
  myBooking: vi.fn(),
  sendBookingConfirmationEmail: vi.fn(),
  publicClubDetail: vi.fn(),
  publicClubAvailability: vi.fn(),
  publicClubProfile: vi.fn(),
}))
vi.mock('../lib/api', () => ({ api: apiMock }))

const player: Profile = {
  id: 'user_member', email: 'member@brinely.info', full_name: 'Mia Member', role: 'member', phone: null, created_at: '2026-01-01T00:00:00.000Z',
}
const member: Member = {
  id: 'mem_001', user_id: player.id, member_code: 'BR-1001', full_name: 'Mia Member', email: player.email, phone: null,
  membership_type: 'premium', status: 'active', join_date: '2026-01-01', expiry_date: '2099-12-31', notes: null, qr_token: 'QR',
  created_at: '2026-01-01T00:00:00.000Z',
}
const gensan: MyClub = { club_id: 'club-gensan', slug: 'gensan', name: 'Rally Point Gensan', role: 'member' }
const davao: MyClub = { club_id: 'club-davao', slug: 'davao', name: 'Rally Point Davao', role: 'member' }
const courtA: Court = { id: 'court-a', name: 'Court A', status: 'available', hourly_rate: 500 }
const courtB: Court = { id: 'court-b', name: 'Court B', status: 'available', hourly_rate: 500 }
const base = { club_id: 'club-gensan', timezone: 'Asia/Manila', open_hour: 0, close_hour: 24, is_active: true }
const mainVenue = { ...base, id: 'venue-main', slug: 'main', name: 'Gensan Main' }
const annexVenue = { ...base, id: 'venue-annex', slug: 'annex', name: 'Gensan Annex' }

// 8 AM in the Philippines, so the day's later hours are still ahead.
const NOW = new Date('2099-03-10T08:00:00+08:00')
const day = (offset: number) => ymdLocal(new Date(NOW.getTime() + offset * 86400000))
const inMs = (ms: number) => new Date(NOW.getTime() + ms).toISOString()
const TODAY = day(0)
const TOMORROW = day(1)

function booking(id: string, ymd: string, hour: number, more: Partial<Booking> = {}): Booking {
  return {
    id, court_id: courtA.id, member_id: member.id, venue_id: mainVenue.id, ...localRangeISO(ymd, hour, 1), hours: 1, amount: 515, service_fee: 15,
    status: 'confirmed', payment_method: null, payment_ref: null, created_at: '2099-03-01T00:00:00.000Z', court: courtA, ...more,
  }
}
const waiting = (id: string, more: Partial<Booking> = {}) =>
  booking(id, TOMORROW, 18, { status: 'pending_payment', payment_reference: `REF${id}`, payment_submitted_at: inMs(0), ...more })

/** Two courts open from 6 AM to 10 PM; `taken` lists hours somebody has, like "court-a:12". */
function times(taken: string[] = [], courts: Court[] = [courtA, courtB]): CourtDayAvailability[] {
  return courts.map((court) => ({
    court,
    slots: Array.from({ length: 16 }, (_, index) => {
      const free = !taken.includes(`${court.id}:${index + 6}`)
      return { startHour: index + 6, label: `${index + 6}:00`, available: free, ...(free ? {} : { blocked: 'booked' as const }) }
    }),
  }))
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((ok) => { resolve = ok })
  return { promise, resolve }
}

let visibility: DocumentVisibilityState = 'visible'
/** Lets time pass, then lets what it started finish: an answer can lead to the next request. */
async function pass(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  for (let round = 0; round < 3; round += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0) })
}
async function setVisible(state: DocumentVisibilityState) {
  visibility = state
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await pass(0)
}

async function open(path = '/member/book') {
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <Link to="/member/book?view=bookings">Menu: My bookings</Link>
      <Routes>
        <Route path="/member/book" element={<MemberBook />} />
        <Route path="/clubs/:slug/book" element={<MemberBook />} />
      </Routes>
    </MemoryRouter>,
  )
  await pass(0)
  return view
}
const heading = () => screen.getByRole('heading', { name: 'My bookings' })
const list = () => within(heading().closest('section')!)
async function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }))
  await pass(0)
}
async function openFromMenu() {
  fireEvent.click(screen.getByRole('link', { name: 'Menu: My bookings' }))
  await pass(0)
}
async function chooseVenue(id: string) {
  fireEvent.change(screen.getByLabelText('Venue'), { target: { value: id } })
  await pass(0)
}
/** The date lines of the rows on screen, in order. */
const rowDates = () => [...heading().closest('section')!.querySelectorAll('[id$="-when"]')].map((line) => line.textContent)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  sessionStorage.clear()
  authState.user = player
  authState.activeClub = gensan
  authState.clubs = [gensan]
  Object.values(apiMock).forEach((mock) => mock.mockReset())
  apiMock.memberForUser.mockResolvedValue(member)
  apiMock.listVenues.mockResolvedValue([mainVenue, annexVenue])
  apiMock.availability.mockImplementation(async () => times())
  apiMock.myBookings.mockResolvedValue([])
  apiMock.myBooking.mockImplementation(async (id: string) => waiting(id))
  apiMock.checkoutPaymentMethods.mockResolvedValue([{ id: 'p', label: 'GCash', account_name: 'Club', account_number: '0917', qr_url: null }])
  apiMock.clubBookingFee.mockResolvedValue(15)
  apiMock.releaseBookingHold.mockResolvedValue(undefined)
  apiMock.sendBookingConfirmationEmail.mockResolvedValue({ sent: true, preview: 'Receipt' })
  apiMock.publicClubProfile.mockResolvedValue(null)
})
afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
  vi.useRealTimers()
})

describe('My bookings', () => {
  it('shows every booking at both locations, soonest first, and keeps them when the form’s venue changes', async () => {
    // Ten games to come, newest start first as the API sends them, over two locations.
    apiMock.myBookings.mockResolvedValue(Array.from({ length: 10 }, (_, index) =>
      booking(`b${index}`, day(10 - index), 18, { venue_id: index % 2 ? mainVenue.id : annexVenue.id })))
    await open()
    expect(apiMock.myBookings).toHaveBeenCalledWith(member.id)
    expect(rowDates()).toHaveLength(10)
    expect(rowDates()[0]).toBe('Mar 11, 2099 · 6:00–7:00 PM')
    expect(rowDates()[9]).toBe('Mar 20, 2099 · 6:00–7:00 PM')
    expect(list().getAllByText('Gensan Main')).toHaveLength(5)
    expect(list().getAllByText('Gensan Annex')).toHaveLength(5)

    await chooseVenue(annexVenue.id)
    expect(rowDates()).toHaveLength(10)
    expect(apiMock.myBookings).toHaveBeenCalledTimes(1)
  })

  it('puts what needs attention first, then upcoming, then past behind a counted control', async () => {
    apiMock.myBookings.mockResolvedValue([
      booking('far', day(5), 18),
      booking('cancelled', day(4), 18, { status: 'cancelled' }),
      booking('lapsed', day(3), 18, { status: 'pending_payment', hold_expires_at: inMs(-1000) }),
      waiting('wait'),
      booking('near', TOMORROW, 9),
      // Started an hour ago and ends in a minute: still upcoming.
      booking('now', TODAY, 7, { end_at: inMs(60000) }),
      booking('held', TODAY, 20, { status: 'pending_payment', hold_expires_at: inMs(600000) }),
      booking('played', day(-1), 18),
    ])
    await open()
    expect(list().getAllByRole('heading').map((h) => h.textContent)).toEqual(['My bookings', 'Needs attention', 'Upcoming', 'Past bookings (3)'])
    expect(rowDates()).toEqual([
      'Mar 10, 2099 · 8:00–9:00 PM', // held, to pay
      'Mar 11, 2099 · 6:00–7:00 PM', // being checked
      'Mar 10, 2099 · 7:00–8:01 AM', // playing now
      'Mar 11, 2099 · 9:00–10:00 AM',
      'Mar 15, 2099 · 6:00–7:00 PM',
    ])
    expect(list().queryByText('Cancelled')).not.toBeInTheDocument()

    const past = list().getByRole('button', { name: 'Past bookings (3)' })
    expect(past).toHaveAttribute('aria-expanded', 'false')
    await click('Past bookings (3)')
    expect(past).toHaveAttribute('aria-expanded', 'true')
    expect(rowDates().slice(5)).toEqual(['Mar 14, 2099 · 6:00–7:00 PM', 'Mar 13, 2099 · 6:00–7:00 PM', 'Mar 9, 2099 · 6:00–7:00 PM'])
    expect(list().getByText('Cancelled')).toHaveClass('pill-muted')
    expect(list().getByText('Time to pay ran out')).toHaveClass('pill-muted')

    // The game being played moves to Past by itself when it ends.
    await pass(30100)
    await pass(30100)
    expect(list().getByRole('button', { name: 'Past bookings (4)' })).toBeInTheDocument()
  })

  it('opens past bookings in steps until every one is shown', async () => {
    apiMock.myBookings.mockResolvedValue(Array.from({ length: 23 }, (_, index) => booking(`p${index}`, day(-1 - index), 18)))
    await open()
    expect(list().getByText('You have no upcoming bookings here.')).toBeInTheDocument()
    await click('Past bookings (23)')
    expect(rowDates()).toHaveLength(10)
    await click('Show 10 more (13 left)')
    expect(rowDates()).toHaveLength(20)
    await click('Show 3 more (3 left)')
    expect(rowDates()).toHaveLength(23)
    expect(screen.queryByRole('button', { name: /^Show / })).not.toBeInTheDocument()
  })

  it('says the list did not load, never that there are none, and tries again', async () => {
    apiMock.myBookings.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([booking('near', TOMORROW, 9)])
    await open()
    expect(list().getByRole('alert')).toHaveTextContent('We could not load your bookings.')
    expect(list().queryByText(/You have no/)).not.toBeInTheDocument()
    await click('Try again')
    expect(list().queryByRole('alert')).not.toBeInTheDocument()
    expect(rowDates()).toHaveLength(1)
    expect(heading()).toHaveFocus()
  })

  it('keeps the rows, with a note, when a refresh fails', async () => {
    apiMock.myBookings.mockResolvedValueOnce([booking('near', TOMORROW, 9)]).mockRejectedValue(new Error('offline'))
    await open()
    await setVisible('hidden')
    await setVisible('visible')
    expect(apiMock.myBookings).toHaveBeenCalledTimes(2)
    expect(list().getByRole('alert')).toHaveTextContent('We could not refresh this list, so it may be out of date.')
    expect(rowDates()).toHaveLength(1)
  })

  it('offers Try again when the player record itself does not load', async () => {
    apiMock.memberForUser.mockRejectedValueOnce(new Error('offline'))
    apiMock.myBookings.mockResolvedValue([booking('near', TOMORROW, 9)])
    await open('/member/book?view=bookings')
    expect(list().getByRole('alert')).toHaveTextContent('We could not load your bookings.')
    await click('Try again')
    expect(rowDates()).toHaveLength(1)
  })

  it('opens at the top with focus from the account menu, also from this very screen and from a checkout', async () => {
    apiMock.createBooking.mockResolvedValue(booking('held', TOMORROW, 12, { status: 'pending_payment', hold_expires_at: inMs(900000) }))
    await open('/member/book?view=bookings')
    expect(heading()).toHaveFocus()
    expect(heading().compareDocumentPosition(screen.getByText(/Available times/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await click('Tomorrow')
    await click('12:00 PM')
    await click(/^Continue to payment/)
    expect(screen.getByText('Checkout')).toBeInTheDocument()
    await openFromMenu()
    expect(heading()).toHaveFocus()
    // The hold is untouched and can be paid from the list.
    expect(apiMock.releaseBookingHold).not.toHaveBeenCalled()
    expect(list().getByRole('button', { name: 'Continue to pay' })).toBeInTheDocument()

    screen.getByRole('button', { name: 'Tomorrow' }).focus()
    await openFromMenu()
    expect(heading()).toHaveFocus()
  })

  it('names the club, and tells a player of several clubs how to see the others', async () => {
    const first = await open()
    expect(list().getByText('At Rally Point Gensan, every location.')).toBeInTheDocument()
    first.unmount()
    authState.clubs = [gensan, davao]
    await open()
    expect(list().getByText(/^At Rally Point Gensan, every location\. For your bookings at another club, switch club/)).toBeInTheDocument()
  })
})

describe('court times stay fresh', () => {
  it('refreshes every 30 seconds without touching the pick, the focus or the page', async () => {
    await open()
    await click('12:00 PM')
    await click('1:00 PM')
    const slot = screen.getByRole('button', { name: /^12:00 PM/ })
    slot.focus()
    expect(apiMock.availability).toHaveBeenCalledTimes(1)
    const answer = deferred<CourtDayAvailability[]>()
    apiMock.availability.mockReturnValueOnce(answer.promise)
    await pass(30000)
    expect(apiMock.availability).toHaveBeenCalledTimes(2)
    // Nothing changes on screen while the answer is on its way.
    expect(screen.queryByText('Loading available courts and times…')).not.toBeInTheDocument()
    expect(slot).toHaveFocus()
    // The next tick does not ask again while one request is open.
    await pass(30000)
    expect(apiMock.availability).toHaveBeenCalledTimes(2)
    answer.resolve(times(['court-a:15']))
    await pass(0)
    expect(screen.queryByRole('button', { name: /^3:00 PM/ })).not.toBeInTheDocument()
    expect(slot).toHaveFocus()
    expect(screen.getAllByText('Selected')).toHaveLength(2)
    expect(screen.getByRole('button', { name: /Court A/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('removes a pick whose hour was taken and says so', async () => {
    await open()
    await click('12:00 PM')
    await click('1:00 PM')
    apiMock.availability.mockImplementation(async () => times(['court-a:13']))
    await pass(30000)
    const message = screen.getByText('12:00–2:00 PM on Court A is no longer free, so your pick was removed. Choose your hours again.')
    expect(message.closest('[role="status"]')).not.toBeNull()
    expect(screen.queryByText('Selected')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Continue/ })).toBeDisabled()
    await click('12:00 PM')
    expect(screen.queryByText(/no longer free/)).not.toBeInTheDocument()
    expect(screen.getAllByText('Selected')).toHaveLength(1)
  })

  it('does not move a pick to another court when the chosen court goes out of service', async () => {
    await open()
    await click('12:00 PM')
    apiMock.availability.mockImplementation(async () => times([], [{ ...courtA, status: 'maintenance' }, courtB]))
    await pass(30000)
    expect(screen.getByText(/^Court A is no longer open for booking\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Court B/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText('Selected')).not.toBeInTheDocument()
  })

  it('keeps the player’s own hours labelled after a refresh', async () => {
    apiMock.myBookings.mockResolvedValue([booking('own', TODAY, 12)])
    apiMock.availability.mockImplementation(async () => times(['court-a:12']))
    await open()
    expect(screen.getByText('Booked · yours')).toBeInTheDocument()
    await pass(30000)
    expect(apiMock.availability).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Booked · yours')).toBeInTheDocument()
  })

  it('shows a day seen before at once, then its fresh times', async () => {
    await open()
    await click('Tomorrow')
    const answer = deferred<CourtDayAvailability[]>()
    apiMock.availability.mockReturnValueOnce(answer.promise)
    await click('Today')
    expect(screen.getByRole('button', { name: '12:00 PM' })).toBeInTheDocument()
    expect(apiMock.availability).toHaveBeenLastCalledWith(TODAY, mainVenue.id)
    answer.resolve(times(['court-a:12']))
    await pass(0)
    expect(screen.queryByRole('button', { name: '12:00 PM' })).not.toBeInTheDocument()
  })

  it('never lets a late answer for another day or venue replace the one on screen', async () => {
    await open()
    const lateVenue = deferred<CourtDayAvailability[]>()
    const lateDay = deferred<CourtDayAvailability[]>()
    const answers: Record<string, () => Promise<CourtDayAvailability[]>> = {
      [`${TOMORROW}:${mainVenue.id}`]: () => lateVenue.promise,
      [`${TOMORROW}:${annexVenue.id}`]: () => lateDay.promise,
      [`${day(2)}:${annexVenue.id}`]: async () => times(['court-a:13']),
    }
    apiMock.availability.mockImplementation((ymd: string, venue: string) => answers[`${ymd}:${venue}`]())
    await click('Tomorrow')
    await chooseVenue(annexVenue.id)
    fireEvent.click(within(screen.getByRole('group', { name: 'Date' })).getAllByRole('button')[2])
    await pass(0)
    expect(screen.getByRole('button', { name: '12:00 PM' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '1:00 PM' })).not.toBeInTheDocument()
    // Everything free, but for the venue and the day the player has left.
    lateVenue.resolve(times())
    lateDay.resolve(times())
    await pass(0)
    expect(screen.queryByRole('button', { name: '1:00 PM' })).not.toBeInTheDocument()
  })

  it('does not show another day’s times when a day does not load', async () => {
    await open()
    apiMock.availability.mockRejectedValueOnce(new Error('offline'))
    await click('Tomorrow')
    expect(screen.getByText('We could not load the times for Mar 11, 2099.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '12:00 PM' })).not.toBeInTheDocument()
    await click('Try again')
    expect(screen.getByRole('button', { name: '12:00 PM' })).toBeInTheDocument()
  })

  it('asks for nothing in a hidden tab or at checkout, and refreshes on return and back online', async () => {
    apiMock.createBooking.mockResolvedValue(booking('held', TODAY, 12, { status: 'pending_payment', hold_expires_at: inMs(3600000) }))
    await open()
    await setVisible('hidden')
    await pass(120000)
    expect(apiMock.availability).toHaveBeenCalledTimes(1)
    await setVisible('visible')
    expect(apiMock.availability).toHaveBeenCalledTimes(2)
    act(() => { window.dispatchEvent(new Event('online')) })
    await pass(0)
    expect(apiMock.availability).toHaveBeenCalledTimes(3)

    await click('12:00 PM')
    await click(/^Continue to payment/)
    expect(screen.getByText('Checkout')).toBeInTheDocument()
    await pass(120000)
    expect(apiMock.availability).toHaveBeenCalledTimes(3)
  })

  it('keeps the times and the pick, with a note, when a refresh fails; the button says when it worked', async () => {
    await open()
    await click('12:00 PM')
    apiMock.availability.mockRejectedValueOnce(new Error('offline'))
    await click('Refresh times')
    expect(screen.getByText('We could not refresh the times, so they may be out of date.')).toBeInTheDocument()
    expect(screen.getAllByText('Selected')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /^Continue/ })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await click('Refresh times')
    expect(screen.getByText('Times updated.')).toBeInTheDocument()
  })

  it('refreshes a visitor’s public times the same way', async () => {
    authState.user = null
    authState.activeClub = null
    const detail: PublicClubDetail = {
      slug: 'davao', name: 'Rally Point Davao', city: null, address: null,
      venues: [{ id: 'v', name: 'Davao Main', open_hour: 0, close_hour: 24, address: null, city: null, latitude: null, longitude: null, courts: [] }],
    }
    apiMock.publicClubDetail.mockResolvedValue(detail)
    apiMock.publicClubAvailability.mockImplementation(async () => times())
    await open('/clubs/davao/book')
    await click('12:00 PM')
    expect(apiMock.publicClubAvailability).toHaveBeenCalledTimes(1)
    apiMock.publicClubAvailability.mockImplementation(async () => times(['court-a:12']))
    await pass(30000)
    expect(apiMock.publicClubAvailability).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/^12:00–1:00 PM on Court A is no longer free/)).toBeInTheDocument()
    expect(apiMock.availability).not.toHaveBeenCalled()
    expect(apiMock.myBookings).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'My bookings' })).not.toBeInTheDocument()
  })
})

describe('the club’s answer after the player left the waiting screen', () => {
  it('tells the player and emails the confirmation exactly once', async () => {
    apiMock.myBookings.mockResolvedValue([waiting('w'), booking('already', day(3), 9)])
    apiMock.myBooking.mockResolvedValue(waiting('w'))
    await open()
    await pass(15000)
    expect(apiMock.myBooking).toHaveBeenCalledTimes(1)
    expect(apiMock.sendBookingConfirmationEmail).not.toHaveBeenCalled()

    const confirmed = waiting('w', { status: 'confirmed' })
    apiMock.myBooking.mockResolvedValue(confirmed)
    apiMock.myBookings.mockResolvedValue([confirmed, booking('already', day(3), 9)])
    await pass(15000)
    const news = list().getByText('The club confirmed your payment. Court A, Mar 11, 2099 · 6:00–7:00 PM, is booked for you.')
    expect(news.closest('[role="status"]')).not.toBeNull()
    expect(list().queryByText('Waiting for the club to confirm')).not.toBeInTheDocument()
    expect(apiMock.sendBookingConfirmationEmail).toHaveBeenCalledTimes(1)
    expect(apiMock.sendBookingConfirmationEmail).toHaveBeenCalledWith({
      booking: expect.objectContaining({ id: 'w' }), recipientEmail: player.email,
    })

    // Later checks and list refreshes send nothing more, and nothing for the one confirmed at load.
    await setVisible('hidden')
    await setVisible('visible')
    await pass(60000)
    expect(apiMock.myBooking).toHaveBeenCalledTimes(2)
    expect(apiMock.sendBookingConfirmationEmail).toHaveBeenCalledTimes(1)
  })

  it('emails once when the news comes with a list refresh instead', async () => {
    apiMock.myBookings.mockResolvedValueOnce([waiting('w')]).mockResolvedValue([waiting('w', { status: 'confirmed' })])
    await open()
    await setVisible('hidden')
    await setVisible('visible')
    expect(list().getByText(/^The club confirmed your payment\./)).toBeInTheDocument()
    expect(apiMock.sendBookingConfirmationEmail).toHaveBeenCalledTimes(1)
  })

  it('sends no email for bookings already confirmed when the page opens', async () => {
    apiMock.myBookings.mockResolvedValue([booking('one', TOMORROW, 9), booking('two', day(-2), 9)])
    await open()
    await pass(60000)
    await setVisible('hidden')
    await setVisible('visible')
    expect(apiMock.myBooking).not.toHaveBeenCalled()
    expect(apiMock.sendBookingConfirmationEmail).not.toHaveBeenCalled()
  })

  it('checks one booking at a time, never in a hidden tab', async () => {
    apiMock.myBookings.mockResolvedValue([waiting('w1'), waiting('w2')])
    const slow = deferred<Booking>()
    apiMock.myBooking.mockReturnValueOnce(slow.promise).mockImplementation(async (id: string) => waiting(id))
    await open()
    await setVisible('hidden')
    await pass(60000)
    expect(apiMock.myBooking).not.toHaveBeenCalled()
    visibility = 'visible'
    await pass(15000)
    expect(apiMock.myBooking).toHaveBeenCalledTimes(1)
    await pass(30000)
    expect(apiMock.myBooking).toHaveBeenCalledTimes(1)
    slow.resolve(waiting('w1'))
    await pass(0)
    expect(apiMock.myBooking).toHaveBeenCalledTimes(2)
    expect(apiMock.myBooking).toHaveBeenLastCalledWith('w2')
  })

  it('says plainly when the club did not confirm, and sends no email', async () => {
    apiMock.publicClubProfile.mockResolvedValue({ phone: '0917 555 0000' })
    apiMock.myBookings.mockResolvedValue([waiting('w')])
    apiMock.myBooking.mockResolvedValue(waiting('w', { status: 'cancelled' }))
    await open()
    await pass(15000)
    expect(list().getByText(/^The club did not confirm your payment with reference REFw, so those hours were released\./)).toBeInTheDocument()
    expect(list().getByRole('link', { name: 'Open your notifications' })).toHaveAttribute('href', '/member/notifications')
    expect(list().getByRole('link', { name: 'Call the club: 0917 555 0000' })).toBeInTheDocument()
    expect(list().getByRole('button', { name: 'Past bookings (1)' })).toBeInTheDocument()
    expect(apiMock.sendBookingConfirmationEmail).not.toHaveBeenCalled()
  })

  it('keeps watching after See my bookings, and sends one email in all', async () => {
    const held = booking('h', TODAY, 12, { status: 'pending_payment', hold_expires_at: inMs(900000) })
    const sent = { ...held, payment_reference: '1234567', payment_submitted_at: inMs(0) }
    apiMock.createBooking.mockResolvedValue(held)
    apiMock.submitBookingPayment.mockResolvedValue(sent)
    apiMock.myBooking.mockResolvedValue(sent)
    await open()
    await click('12:00 PM')
    await click(/^Continue to payment/)
    fireEvent.change(screen.getByLabelText('GCash reference number'), { target: { value: '1234567' } })
    await click(/I.ve paid/)
    await click('See my bookings')
    expect(apiMock.sendBookingConfirmationEmail).not.toHaveBeenCalled()
    apiMock.myBooking.mockResolvedValue({ ...sent, status: 'confirmed' })
    await pass(15000)
    expect(list().getByText(/^The club confirmed your payment\./)).toBeInTheDocument()
    expect(apiMock.sendBookingConfirmationEmail).toHaveBeenCalledTimes(1)
    await pass(60000)
    expect(apiMock.sendBookingConfirmationEmail).toHaveBeenCalledTimes(1)
  })
})
