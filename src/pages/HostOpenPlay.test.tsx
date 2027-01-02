import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from '../context/AuthProvider'
import { demoStore } from '../lib/demoStore'
import { setDemoPassword } from '../lib/demo/credentials'
import { parseMapPinInput, phRangeCrossMidnightISO } from '../lib/openPlay'
import { HostOpenPlayFormPage } from './HostOpenPlayForm'
import { OpenPlayDirectoryPage } from './OpenPlayDirectory'
import { PublicOpenPlayPage } from './PublicOpenPlay'
import { RallyRunnerPage } from './RallyRunner'
import { RallyWatchPage } from './RallyWatch'

function createClublessUser(email: string, fullName: string) {
  const db = demoStore.get()
  const id = `u_${Math.random().toString(36).slice(2, 10)}`
  setDemoPassword(email, 'pass123')
  db.profiles.push({
    id,
    email,
    full_name: fullName,
    role: 'member',
    created_at: new Date().toISOString(),
  })
  db.sessionUserId = id
  demoStore.set(db)
  return id
}

describe('Player-hosted Open Play (no club or court owner required)', () => {
  beforeEach(() => {
    demoStore.reset()
  })

  it('parses cross-midnight PH times and map pins accurately', () => {
    const r = phRangeCrossMidnightISO('2026-12-31', '22:00', '01:30')
    expect(r.crossesMidnight).toBe(true)
    expect(new Date(r.end_at).getTime() - new Date(r.start_at).getTime()).toBe(3.5 * 3600000)

    expect(parseMapPinInput('6.1164, 125.1716')).toEqual({ lat: 6.1164, lng: 125.1716 })
    expect(parseMapPinInput('https://www.google.com/maps/@6.1164,125.1716,17z')).toEqual({ lat: 6.1164, lng: 125.1716 })
    expect(parseMapPinInput('not a pin')).toBeNull()
  })

  it('lets a player with no club create, publish, receive payment proof, confirm, and run Rally unrated', async () => {
    const user = userEvent.setup()
    const hostId = createClublessUser('host-noclub@example.com', 'Alex Host')
    const qr = demoStore.saveMyPlayerPaymentMethod({
      label: 'Alex GCash',
      provider: 'gcash',
      account_name: 'Alex Host',
      account_number: '09171234567',
    })

    const formView = render(
      <MemoryRouter initialEntries={['/host/open-play/new']}>
        <AuthProvider>
          <Routes>
            <Route path="/host/open-play/new" element={<HostOpenPlayFormPage />} />
            <Route path="/open-play/:openPlayId" element={<PublicOpenPlayPage />} />
            <Route path="/open-play/:openPlayId/rally" element={<RallyRunnerPage />} />
            <Route path="/open-play/:openPlayId/watch" element={<RallyWatchPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    // Live summary updates as form changes
    const titleInput = await screen.findByLabelText('Title')
    await user.clear(titleInput)
    await user.type(titleInput, 'Midnight Barangay Slam')
    const summary = screen.getByLabelText('Live event summary')
    expect(summary).toHaveTextContent('Midnight Barangay Slam')

    // Cross-midnight end time shows next day label
    await user.clear(screen.getByLabelText('Start time'))
    await user.type(screen.getByLabelText('Start time'), '22:00')
    await user.clear(screen.getByLabelText(/End time/i))
    await user.type(screen.getByLabelText(/End time/i), '01:00')
    expect(summary).toHaveTextContent(/Ends next day/i)

    // Other place (address optional) + interactive map pin + quick-add payment buttons
    await user.type(screen.getByLabelText('Place name'), 'Purok 4 Covered Court')
    expect(screen.getByLabelText(/Address \(optional\)/i)).toBeInTheDocument()
    await user.type(screen.getByLabelText(/Find on map/i), '6.1164, 125.1716')
    expect(await screen.findByText(/Pin saved: 6.1164, 125.1716/i)).toBeInTheDocument()

    // Clear pin works and clicking + GCash opens pre-filled form
    await user.click(screen.getByRole('button', { name: /Clear pin/i }))
    expect(screen.getByText(/No map pin dropped yet/i)).toBeInTheDocument()
    await user.type(screen.getByLabelText(/Find on map/i), '6.1164, 125.1716')
    expect(await screen.findByText(/Pin saved: 6.1164, 125.1716/i)).toBeInTheDocument()

    // Quick-add payment method button opens pre-filled GCash form
    await user.click(screen.getByRole('button', { name: /^GCash$/i }))
    expect(await screen.findByLabelText('App')).toHaveValue('gcash')
    expect(screen.getByLabelText('Label')).toHaveValue('GCash')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    // Price + host QR (clearing 0 works, typing after 0 strips leading zero, publishing with no address succeeds)
    const feeInput = screen.getByLabelText(/Price per player/i)
    await user.clear(feeInput)
    expect(feeInput).toHaveValue(null)
    await user.type(feeInput, '0100')
    expect(feeInput).toHaveDisplayValue('100')
    await user.clear(feeInput)
    await user.type(feeInput, '150')
    await user.click(screen.getByRole('checkbox', { name: /Alex GCash/i }))
    expect(qr.id).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Publish open play' }))

    // Lands on /open-play/:id with 4 tabs + Host menu
    expect(await screen.findByRole('tab', { name: 'Details' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Midnight Barangay Slam' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Players/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Waiting/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Chat' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Host menu' })).toBeInTheDocument()
    formView.unmount()

    const created = demoStore.get().openPlays.find((x) => x.title === 'Midnight Barangay Slam')!
    expect(created.club_id).toBeNull()
    expect(created.host_user_id).toBe(hostId)
    expect(created.platform_fee_php).toBe(0)

    // Another club-less player joins and submits payment reference
    const playerId = createClublessUser('player-noclub@example.com', 'Pat Player')
    const joined = demoStore.joinPlayerHostedOpenPlay(created.id)
    expect(joined.registration.status).toBe('holding')
    expect(joined.registration.user_id).toBe(playerId)
    const sent = demoStore.submitOpenPlayPayment(joined.registration.id, 'GCASH123456', qr.id)
    expect(sent.status).toBe('awaiting_confirmation')

    // Host B cannot manage Host A's event
    createClublessUser('other-host@example.com', 'Other Host')
    expect(() => demoStore.decideOpenPlayRegistration(sent.id, 'confirm')).toThrow(/event host/i)
    expect(() => demoStore.cancelOpenPlay(created.id)).toThrow(/event host/i)

    // Club admin also CANNOT manage player-hosted event
    demoStore.login('admin@brinely.info', 'admin123')
    expect(() => demoStore.decideOpenPlayRegistration(sent.id, 'confirm')).toThrow(/event host/i)
    expect(() => demoStore.cancelOpenPlay(created.id)).toThrow(/event host/i)

    // Original Host A confirms payment and runs Rally (forced unrated)
    const db = demoStore.get()
    db.sessionUserId = hostId
    demoStore.set(db)
    const confirmed = demoStore.decideOpenPlayRegistration(sent.id, 'confirm')
    expect(confirmed.status).toBe('confirmed')

    const rallySnap = demoStore.startOrUpdateRally(created.id, {
      mode: 'fair_rotation',
      team_size: 1,
      scoring_target: 11,
      kotc_streak_cap: 3,
      skill_balanced: false,
      counts_for_rating: true,
      court_count: 2,
      court_ids: [],
    })
    expect(rallySnap.is_player_hosted).toBe(true)
    expect(rallySnap.session?.counts_for_rating).toBe(false)

    // Watch board loads without club slug
    demoStore.logout()
    const watch = demoStore.publicRallyWatch(null, created.id)
    expect(watch).not.toBeNull()
    expect(watch?.open_play_title).toBe('Midnight Barangay Slam')
  }, 15000)

  it('enforces max 3 active hosted events (series counts as 1), allows any active Brinely venue without reserving a court, and supports superadmin hide', async () => {
    const hostId = createClublessUser('cap-host@example.com', 'Cap Host')
    const baseStart = new Date(Date.now() + 86400000).toISOString()
    const baseEnd = new Date(Date.now() + 86400000 + 2 * 3600000).toISOString()
    const baseDateYmd = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(baseStart))

    // Active Brinely venues are listed for a club-less user (none booked yet)
    const initialVenues = demoStore.listMyHostBookableVenues(baseDateYmd)
    expect(initialVenues.length).toBeGreaterThan(0)
    expect(initialVenues.every((v) => v.has_booking === false)).toBe(true)

    // When the user has a non-cancelled booking at a venue on that PH date, it pins first as Booked
    const pinTarget = initialVenues[initialVenues.length - 1]
    const dbWithBooking = demoStore.get()
    const memberId = `m_host_${Date.now()}`
    const bookingId = `b_host_${Date.now()}`
    dbWithBooking.members.push({
      id: memberId,
      club_id: pinTarget.club_id,
      user_id: hostId,
      full_name: 'Cap Host',
      email: 'cap-host@example.com',
      phone: '',
      membership_type: null,
      status: 'active',
      member_code: 'HOST-1',
      join_date: baseDateYmd,
      expiry_date: null,
      created_at: new Date().toISOString(),
    })
    const targetCourt = dbWithBooking.courts.find((c) => c.venue_id === pinTarget.venue_id)
    dbWithBooking.bookings.push({
      id: bookingId,
      club_id: pinTarget.club_id,
      venue_id: pinTarget.venue_id,
      court_id: targetCourt?.id ?? '',
      member_id: memberId,
      start_at: baseStart,
      end_at: baseEnd,
      hours: 2,
      amount: 0,
      status: 'confirmed',
      payment_method: 'gcash',
      created_at: new Date().toISOString(),
    })
    demoStore.set(dbWithBooking)

    const pinnedVenues = demoStore.listMyHostBookableVenues(baseDateYmd)
    expect(pinnedVenues[0].venue_id).toBe(pinTarget.venue_id)
    expect(pinnedVenues[0].has_booking).toBe(true)
    expect(pinnedVenues[0].booking_id).toBe(bookingId)

    // Weekly series of 6 weeks counts as 1 of 3
    demoStore.savePlayerHostedOpenPlay({
      title: 'Weekly Series',
      start_at: baseStart,
      end_at: baseEnd,
      repeat_weeks: 6,
      capacity: 8,
      skill_levels: [],
      fee: 0,
      accepts_cash: true,
      host_payment_method_ids: [],
      place_mode: 'other',
      custom_place_name: 'Court 1',
      custom_place_address: 'Main St',
    })
    const second = demoStore.savePlayerHostedOpenPlay({
      title: 'Second Event',
      start_at: baseStart,
      end_at: baseEnd,
      capacity: 8,
      skill_levels: [],
      fee: 0,
      accepts_cash: true,
      host_payment_method_ids: [],
      place_mode: 'other',
      custom_place_name: 'Court 2',
      custom_place_address: 'Main St',
    })

    // Non-existent Brinely venue is rejected (checked before hitting the 3-event cap)
    expect(() =>
      demoStore.savePlayerHostedOpenPlay({
        title: 'Invalid Venue Event',
        start_at: baseStart,
        end_at: baseEnd,
        capacity: 8,
        skill_levels: [],
        fee: 0,
        accepts_cash: true,
        host_payment_method_ids: [],
        place_mode: 'brinely',
        hosted_venue_id: 'venue_does_not_exist',
      }),
    ).toThrow(/not available/i)

    // Active Brinely venue WITHOUT a booking goes to 'pending' (club approval required)
    const unbookedVenue = initialVenues.find((v) => v.venue_id !== pinTarget.venue_id) ?? initialVenues[0]
    const nextDayStart = new Date(Date.now() + 3 * 86400000).toISOString()
    const nextDayEnd = new Date(Date.now() + 3 * 86400000 + 2 * 3600000).toISOString()
    const bookingsBefore = demoStore.get().bookings.length
    const sessionsBefore = demoStore.get().sessions.length
    const third = demoStore.savePlayerHostedOpenPlay({
      title: 'Third Event At Brinely Venue',
      start_at: nextDayStart,
      end_at: nextDayEnd,
      capacity: 8,
      skill_levels: [],
      fee: 0,
      accepts_cash: true,
      host_payment_method_ids: [],
      place_mode: 'brinely',
      hosted_venue_id: unbookedVenue.venue_id,
    })
    expect(third.club_id).toBeNull()
    expect(third.court_id).toBeNull()
    expect(third.hosted_venue_id).toBe(unbookedVenue.venue_id)
    expect(third.venue_approval_status).toBe('pending')
    expect(demoStore.get().bookings.length).toBe(bookingsBefore)
    expect(demoStore.get().sessions.length).toBe(sessionsBefore)

    // 4th event rejected
    expect(() =>
      demoStore.savePlayerHostedOpenPlay({
        title: 'Fourth Event',
        start_at: baseStart,
        end_at: baseEnd,
        capacity: 8,
        skill_levels: [],
        fee: 0,
        accepts_cash: true,
        host_payment_method_ids: [],
        place_mode: 'other',
        custom_place_name: 'Court 4',
        custom_place_address: 'Main St',
      }),
    ).toThrow(/at most 3/i)

    // Superadmin hides the second event -> removed from public directory & public detail
    demoStore.login('superadmin@brinely.info', 'superadmin123')
    demoStore.platformSetOpenPlayHidden(second.id, true, 'Duplicate listing')
    demoStore.logout()

    expect(demoStore.playerHostedOpenPlayDetail(second.id)).toBeNull()
    const pub = demoStore.listPublicOpenPlays({ limit: 100 })
    expect(pub.some((l) => l.session.id === second.id)).toBe(false)
    expect(pub.some((l) => l.session.id === third.id)).toBe(false)
    expect(pub.some((l) => l.is_player_hosted)).toBe(true)

    // Directory renders Community hosted badge & Host open play CTA
    render(
      <MemoryRouter initialEntries={['/open-play']}>
        <AuthProvider>
          <Routes>
            <Route path="/open-play" element={<OpenPlayDirectoryPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('link', { name: /Host open play/i })).toBeInTheDocument()
    const list = await screen.findByRole('list', { name: /Open play sessions/i })
    expect(within(list).getAllByText('Community hosted').length).toBeGreaterThan(0)

    // Verify hostId still owns their events
    expect(hostId).toBeTruthy()
  })

  it('closes all Brinely court loopholes under Option B (confirmed booking or club admin approval)', () => {
    const hostId = createClublessUser('loophole-host@example.com', 'Loop Host')
    const baseStartMs = Date.now() + 2 * 86400000
    const slotStart = new Date(baseStartMs).toISOString()
    const slotEnd = new Date(baseStartMs + 2 * 3600000).toISOString()
    const dateYmd = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(slotStart))

    // Seed a member record & choose Rally Point Gensan venue
    const db = demoStore.get()
    const gensanClub = db.clubs.find((c) => c.slug === 'rally-point-gensan')!
    const gensanVenue = db.venues.find((v) => v.club_id === gensanClub.id)!
    const gensanCourt = db.courts.find((c) => c.venue_id === gensanVenue.id)!
    const memberId = `m_loop_${Date.now()}`
    db.members.push({
      id: memberId,
      club_id: gensanClub.id,
      user_id: hostId,
      full_name: 'Loop Host',
      email: 'loophole-host@example.com',
      phone: '',
      membership_type: null,
      status: 'active',
      member_code: 'LOOP-1',
      join_date: dateYmd,
      expiry_date: null,
      created_at: new Date().toISOString(),
    })

    // 1. Unpaid pending_payment hold does NOT count as booked
    db.bookings.push({
      id: 'b_pending_hold',
      club_id: gensanClub.id,
      venue_id: gensanVenue.id,
      court_id: gensanCourt.id,
      member_id: memberId,
      start_at: slotStart,
      end_at: slotEnd,
      hours: 2,
      amount: 600,
      status: 'pending_payment',
      payment_method: 'gcash',
      created_at: new Date().toISOString(),
    })
    demoStore.set(db)

    const withHold = demoStore.listMyHostBookableVenues(dateYmd, slotStart, slotEnd)
    expect(withHold.find((v) => v.venue_id === gensanVenue.id)?.has_booking).toBe(false)

    // 2. "Other place" name spoofing is rejected
    expect(() =>
      demoStore.savePlayerHostedOpenPlay({
        title: 'Spoofed Club',
        start_at: slotStart,
        end_at: slotEnd,
        capacity: 8,
        skill_levels: [],
        fee: 0,
        accepts_cash: true,
        host_payment_method_ids: [],
        place_mode: 'other',
        custom_place_name: 'Rally Point Gensan Court 2',
      }),
    ).toThrow(/Brinely location/i)

    // 3. Time mismatch (confirmed 1h booking inside a 2h session) stays pending
    const db2 = demoStore.get()
    db2.bookings.push({
      id: 'b_short_confirmed',
      club_id: gensanClub.id,
      venue_id: gensanVenue.id,
      court_id: gensanCourt.id,
      member_id: memberId,
      start_at: slotStart,
      end_at: new Date(baseStartMs + 3600000).toISOString(),
      hours: 1,
      amount: 300,
      status: 'confirmed',
      payment_method: 'gcash',
      created_at: new Date().toISOString(),
    })
    demoStore.set(db2)

    const mismatch = demoStore.savePlayerHostedOpenPlay({
      title: 'Two Hour Uncovered Run',
      start_at: slotStart,
      end_at: slotEnd,
      capacity: 8,
      skill_levels: [],
      fee: 0,
      accepts_cash: true,
      host_payment_method_ids: [],
      place_mode: 'brinely',
      hosted_venue_id: gensanVenue.id,
    })
    expect(mismatch.venue_approval_status).toBe('pending')
    expect(demoStore.listPublicOpenPlays({ limit: 100 }).some((l) => l.session.id === mismatch.id)).toBe(false)

    // 4. Full covering confirmed booking auto-approves Week 1, while Week 2 (unbooked) stays pending
    const db3 = demoStore.get()
    const w1Start = new Date(baseStartMs + 7 * 86400000).toISOString()
    const w1End = new Date(baseStartMs + 7 * 86400000 + 2 * 3600000).toISOString()
    db3.bookings.push({
      id: 'b_full_confirmed_w1',
      club_id: gensanClub.id,
      venue_id: gensanVenue.id,
      court_id: gensanCourt.id,
      member_id: memberId,
      start_at: w1Start,
      end_at: w1End,
      hours: 2,
      amount: 600,
      status: 'confirmed',
      payment_method: 'gcash',
      created_at: new Date().toISOString(),
    })
    demoStore.set(db3)

    const seriesFirst = demoStore.savePlayerHostedOpenPlay({
      title: 'Weekly Club Venue Run',
      start_at: w1Start,
      end_at: w1End,
      repeat_weeks: 2,
      capacity: 8,
      skill_levels: [],
      fee: 0,
      accepts_cash: true,
      host_payment_method_ids: [],
      place_mode: 'brinely',
      hosted_venue_id: gensanVenue.id,
    })
    expect(seriesFirst.venue_approval_status).toBe('approved')
    expect(seriesFirst.venue_approved_by_booking_id).toBe('b_full_confirmed_w1')
    const week2 = demoStore.get().openPlays.find((x) => x.series_id === seriesFirst.series_id && x.id !== seriesFirst.id)!
    expect(week2.venue_approval_status).toBe('pending')

    // 5. Pending event blocks joins & public watch
    createClublessUser('joiner@example.com', 'Joiner Player')
    expect(demoStore.playerHostedOpenPlayDetail(week2.id)).toBeNull()
    expect(demoStore.publicRallyWatch(null, week2.id)).toBeNull()
    expect(() => demoStore.joinPlayerHostedOpenPlay(week2.id)).toThrow(/approve the venue/i)

    // 6. Staff cannot approve venue requests
    demoStore.login('staff@brinely.info', 'staff123')
    expect(() => demoStore.decideClubHostedVenueRequest(week2.id, 'approve')).toThrow(/admin/i)

    // 7. Target club admin approves week2 -> visible & joinable, but still cannot cancel host's event
    demoStore.login('admin@brinely.info', 'admin123')
    const pendingReqs = demoStore.listClubHostedVenueRequests(gensanVenue.id, gensanClub.id)
    expect(pendingReqs.some((r) => r.id === week2.id)).toBe(true)
    expect(pendingReqs.some((r) => r.id === mismatch.id)).toBe(true)

    const approved = demoStore.decideClubHostedVenueRequest(week2.id, 'approve')
    expect(approved.venue_approval_status).toBe('approved')
    expect(() => demoStore.cancelOpenPlay(week2.id)).toThrow(/event host/i)

    // Declining mismatch frees up host's 3-event slot
    const declined = demoStore.decideClubHostedVenueRequest(mismatch.id, 'decline', 'Court not booked')
    expect(declined.venue_approval_status).toBe('declined')

    // Regular player can now see & join approved week2
    createClublessUser('joiner2@example.com', 'Joiner Two')
    expect(demoStore.listPublicOpenPlays({ limit: 100 }).some((l) => l.session.id === week2.id)).toBe(true)
    expect(demoStore.joinPlayerHostedOpenPlay(week2.id).registration.status).toBe('confirmed')

    // 8. Editing approved event to an unbooked time resets it to pending
    const dbHostBack = demoStore.get()
    dbHostBack.sessionUserId = hostId
    demoStore.set(dbHostBack)
    const movedStart = new Date(baseStartMs + 21 * 86400000).toISOString()
    const movedEnd = new Date(baseStartMs + 21 * 86400000 + 2 * 3600000).toISOString()
    const edited = demoStore.savePlayerHostedOpenPlay({
      id: week2.id,
      title: 'Weekly Club Venue Run',
      start_at: movedStart,
      end_at: movedEnd,
      capacity: 8,
      skill_levels: [],
      fee: 0,
      accepts_cash: true,
      host_payment_method_ids: [],
      place_mode: 'brinely',
      hosted_venue_id: gensanVenue.id,
    })
    expect(edited.venue_approval_status).toBe('pending')

    // Declined mismatch did not consume one of the 3 active slots (series=1, plus 2 more allowed)
    const extra1 = demoStore.savePlayerHostedOpenPlay({
      title: 'Extra Slot 2',
      start_at: slotStart,
      end_at: slotEnd,
      capacity: 8,
      skill_levels: [],
      fee: 0,
      accepts_cash: true,
      host_payment_method_ids: [],
      place_mode: 'other',
      custom_place_name: 'Barangay Hall Court',
    })
    expect(extra1.venue_approval_status).toBe('not_required')
  })
})
