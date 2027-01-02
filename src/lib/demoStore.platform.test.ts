import { beforeEach, describe, expect, it } from 'vitest'
import { localRangeISO, ymdLocal } from '../types'
import { demoStore, type DemoDB } from './demoStore'
import { platformFee } from './demo/commissions'
import { getActiveClubId, setActiveClubId } from './clubContext'
import { DEMO_CLUB_ID, DEMO_DAVAO_CLUB_ID, DEMO_DAVAO_VENUE_ID, DEMO_VENUE_ID } from './tenant'

const provisionInput = {
  name: 'Cebu IT Park',
  slug: 'cebu-it-park',
  city: 'Cebu City',
  address: 'Cebu IT Park',
  contact_email: ' Cebu@Example.invalid ',
  contact_phone: '0917 555 6666',
  booking_fee: 30,
  court_count: 3,
}

const futureYmd = (days = 2) => {
  // Noon, Philippine time, on a day ahead.
  const ymd = ymdLocal(new Date(Date.now() + days * 86400000))
  return { date: new Date(localRangeISO(ymd, 12, 1).start_at), ymd }
}

function resetAll() {
  localStorage.clear()
  setActiveClubId(null)
  demoStore.reset()
}

function asSuperadmin() {
  return demoStore.login('superadmin@brinely.info', 'superadmin123')
}

function updateDb(update: (db: DemoDB) => void) {
  const db = demoStore.get()
  update(db)
  demoStore.set(db)
}

describe('demo platform access', () => {
  beforeEach(resetAll)

  it('gives platform access only to the superadmin, who holds no club role', () => {
    expect(asSuperadmin().role).toBe('superadmin')
    expect(demoStore.platformAccess('user_superadmin')).toBe('superadmin')
    expect(demoStore.platformAccess('user_admin')).toBeNull()
    expect(demoStore.myClubs('user_superadmin')).toEqual([])
    expect(demoStore.platformClubs().map((club) => club.slug)).toEqual(['rally-point-davao', 'rally-point-gensan'])

    for (const [email, password] of [
      ['admin@brinely.info', 'admin123'],
      ['staff@brinely.info', 'staff123'],
      ['member@brinely.info', 'member123'],
      ['davao.admin@brinely.info', 'davao123'],
    ]) {
      demoStore.login(email, password)
      expect(() => demoStore.platformClubs()).toThrow('Platform access required')
      expect(() => demoStore.provisionClub(provisionInput)).toThrow('Platform access required')
      expect(() => demoStore.platformLedger()).toThrow('Platform access required')
    }
    demoStore.logout()
    expect(() => demoStore.platformRecentActions()).toThrow('Platform access required')
  })

  it("reports each club's terms and totals without member details", () => {
    asSuperadmin()
    const clubs = demoStore.platformClubs()
    const davao = clubs.find((club) => club.club_id === DEMO_DAVAO_CLUB_ID)!
    expect(davao).toMatchObject({
      status: 'active',
      commission_rate: 0,
      booking_fee: 25,
      city: 'Davao City',
      venue_count: 1,
      court_count: 2,
      member_count: 3,
      admin_count: 1,
    })
    // Totals cover every recorded line: today's two seeded charges plus the generated past.
    const davaoLines = demoStore.platformLedger(DEMO_DAVAO_CLUB_ID, 1000)
    expect(davao.entry_count).toBe(davaoLines.length)
    expect(davao.gross_amount).toBeCloseTo(davaoLines.reduce((total, line) => total + line.gross_amount, 0), 2)
    // A flat 25 pesos on each booking line, none on extensions.
    expect(davao.commission_amount).toBeCloseTo(davaoLines.reduce((total, line) => total + line.commission_amount, 0), 2)
    expect(davaoLines.every((line) => line.commission_amount === 0 || line.commission_amount === 25)).toBe(true)
    expect(davao.club_net_amount).toBeCloseTo(davao.gross_amount - davao.commission_amount, 2)
    expect(JSON.stringify(davao)).not.toMatch(/Rico|Ana Reyes|rico@email/)
    const gensan = clubs.find((club) => club.club_id === DEMO_CLUB_ID)!
    expect(gensan).toMatchObject({ status: 'active', commission_rate: 0, booking_fee: 15, member_count: 40, admin_count: 1 })
    expect(gensan.entry_count).toBeGreaterThan(0)
    expect(gensan.commission_amount).toBeGreaterThan(0)
    expect(gensan.commission_amount % 15).toBeCloseTo(0, 2)
  })

  it('charges zero platform fee when club account terms are missing or for desk rentals, matching the SQL trigger', () => {
    expect(platformFee('booking', 500, undefined)).toEqual({ fee: 0, rate: 0, amount: 0 })
    expect(platformFee('booking', 515, { booking_fee: 15, commission_rate: 0 })).toEqual({ fee: 15, rate: 0, amount: 15 })
    expect(platformFee('booking', 515, undefined, 15)).toEqual({ fee: 15, rate: 0, amount: 15 })
    expect(platformFee('court_rental', 500, { booking_fee: 15, commission_rate: 0 })).toEqual({ fee: 0, rate: 0, amount: 0 })
  })
})

describe('demo club setup', () => {
  beforeEach(resetAll)

  it('sets up a club in setup with a main venue and its courts, hidden from join links', () => {
    asSuperadmin()
    const clubId = demoStore.provisionClub(provisionInput)
    const club = demoStore.platformClubs().find((row) => row.club_id === clubId)!
    expect(club).toMatchObject({
      slug: 'cebu-it-park',
      name: 'Cebu IT Park',
      status: 'provisioning',
      commission_rate: 0,
      booking_fee: 30,
      contact_email: 'cebu@example.invalid',
      venue_count: 1,
      court_count: 3,
      member_count: 0,
      admin_count: 0,
      entry_count: 0,
    })
    expect(demoStore.get().clubs.find((row) => row.id === clubId)?.is_active).toBe(false)
    expect(demoStore.publicClub('cebu-it-park')).toBeNull()
    expect(demoStore.platformRecentActions(1)[0]).toMatchObject({
      action: 'club.provision',
      club_id: clubId,
      club_name: 'Cebu IT Park',
      actor_email: 'superadmin@brinely.info',
    })
  })

  it('validates new clubs with the same messages as the database', () => {
    asSuperadmin()
    expect(() => demoStore.provisionClub({ ...provisionInput, name: '   ' })).toThrow('Enter the club name')
    expect(() => demoStore.provisionClub({ ...provisionInput, slug: 'Bad Slug!' })).toThrow('Use 3 to 50 lowercase letters, numbers or dashes for the link name')
    expect(() => demoStore.provisionClub({ ...provisionInput, slug: ' Rally-Point-Davao ' })).toThrow('That link name is already used by another club')
    expect(() => demoStore.provisionClub({ ...provisionInput, booking_fee: -1 })).toThrow('The booking fee must be between 0 and 10,000 pesos')
    expect(() => demoStore.provisionClub({ ...provisionInput, booking_fee: 12.345 })).toThrow('Enter the booking fee in pesos and centavos')
    expect(() => demoStore.provisionClub({ ...provisionInput, court_count: 0 })).toThrow('Choose between 1 and 12 courts')
    expect(demoStore.platformRecentActions()).toEqual([])
  })

  it('needs an admin before going live and keeps status, access and the audit trail in step', () => {
    demoStore.registerMember({ email: 'cebu.admin@example.invalid', password: 'cebu-pass', full_name: 'Cebu Admin' })
    asSuperadmin()
    const clubId = demoStore.provisionClub(provisionInput)
    expect(() => demoStore.setClubStatus(clubId, 'active')).toThrow('Assign a club admin before activating this club')
    expect(() => demoStore.assignClubAdmin(clubId, 'nobody@example.invalid')).toThrow('No account uses that email yet. Ask them to sign up first.')

    const adminId = demoStore.assignClubAdmin(clubId, ' Cebu.Admin@Example.invalid ')
    expect(demoStore.platformClubAdmins(clubId)).toEqual([{ user_id: adminId, email: 'cebu.admin@example.invalid', full_name: 'Cebu Admin' }])
    demoStore.setClubStatus(clubId, 'active')
    expect(demoStore.get().clubs.find((row) => row.id === clubId)?.is_active).toBe(true)
    expect(demoStore.publicClub(' CEBU-IT-PARK ')).toEqual({ id: clubId, slug: 'cebu-it-park', name: 'Cebu IT Park' })
    expect(demoStore.myClubs(adminId).map((row) => `${row.slug}:${row.role}`)).toEqual(['cebu-it-park:admin', 'rally-point-gensan:member'])

    demoStore.setBookingFee(clubId, 45.5)
    demoStore.setClubVisibility(clubId, 'close', 'Closed for testing')
    expect(demoStore.get().clubs.find((row) => row.id === clubId)?.is_active).toBe(false)
    expect(demoStore.myClubs(adminId).map((row) => row.slug)).toEqual(['rally-point-gensan'])
    demoStore.revokeClubAdmin(clubId, adminId)
    expect(() => demoStore.revokeClubAdmin(clubId, adminId)).toThrow('That person is not an active admin of this club')
    expect(demoStore.platformClubAdmins(clubId)).toEqual([])

    const actions = demoStore.platformRecentActions().filter((row) => row.club_id === clubId)
    expect(actions.map((row) => row.action)).toEqual([
      'club.admin_revoke',
      'club.close',
      'club.booking_fee',
      'club.status',
      'club.admin_assign',
      'club.provision',
    ])
    expect(actions.find((row) => row.action === 'club.booking_fee')?.details).toEqual({ from: 30, to: 45.5 })
    expect(actions.every((row) => row.actor_email === 'superadmin@brinely.info')).toBe(true)
  })

  it('refuses to close the default sign-up club and rejects bad input', () => {
    asSuperadmin()
    expect(() => demoStore.setClubStatus(DEMO_CLUB_ID, 'suspended')).toThrow('Close this club with a reason')
    expect(() => demoStore.setClubStatus(DEMO_CLUB_ID, 'closed' as never)).toThrow('Unknown club status')
    expect(() => demoStore.setClubStatus('missing-club', 'active')).toThrow('Club not found')
    expect(() => demoStore.setBookingFee(DEMO_CLUB_ID, -1)).toThrow('The booking fee must be between 0 and 10,000 pesos')
    expect(() => demoStore.setBookingFee(DEMO_CLUB_ID, 10000.01)).toThrow('The booking fee must be between 0 and 10,000 pesos')
    expect(() => demoStore.setBookingFee('missing-club', 30)).toThrow('Club not found')
    expect(demoStore.platformRecentActions()).toEqual([])
  })
})

describe('demo commission ledger', () => {
  beforeEach(resetAll)

  it('charges flat fee per online booking only; desk walk-in rentals and extensions pay zero', () => {
    const before = demoStore.get().commissions.length
    const rental = demoStore.createRental({ court_id: 'court_2', hours: 1, created_by: 'user_staff' })
    demoStore.extendSession(rental.id, 1, 'user_staff')
    demoStore.createWalkIn({ full_name: 'Guest', purpose: 'Day pass', amount: 350 })
    demoStore.payMembership('mem_003', 2500, 'user_member')

    const { ymd } = futureYmd()
    demoStore.login('member@brinely.info', 'member123')
    const firstOnline = demoStore.createBooking({
      court_id: 'court_2', member_id: 'mem_001', dateYmd: ymd, startHour: 10, hours: 1, user_id: 'user_member', checkoutHold: true,
    })
    demoStore.submitBookingPayment({ booking_id: firstOnline.id, reference: 'ONLINEFEE0001' })
    demoStore.login('staff@brinely.info', 'staff123')
    demoStore.staffConfirmBookingPayment(firstOnline.id)
    demoStore.logout()

    const lineFor = (descriptionContains: string) => {
      const db = demoStore.get()
      const tx = db.transactions.find((row) => row.description.includes(descriptionContains))
      expect(tx).toBeDefined()
      return db.commissions.find((line) => line.transaction_id === tx!.id)
    }
    expect(demoStore.get().commissions).toHaveLength(before + 3)
    expect(lineFor('Court B — 1h rental')).toMatchObject({
      club_id: DEMO_CLUB_ID,
      venue_id: DEMO_VENUE_ID,
      gross_amount: 500,
      commission_rate: 0,
      booking_fee: 0,
      commission_amount: 0,
      club_net_amount: 500,
      verification_status: 'unverified',
    })
    // An extension is court time, so it gets a line, with zero platform fee.
    expect(lineFor('Extend Court B +1h')).toMatchObject({ club_id: DEMO_CLUB_ID, gross_amount: 500, booking_fee: 0, commission_amount: 0, club_net_amount: 500 })
    expect(lineFor('ONLINEFEE0001')).toMatchObject({
      club_id: DEMO_CLUB_ID,
      venue_id: DEMO_VENUE_ID,
      gross_amount: 515,
      booking_fee: 15,
      commission_amount: 15,
      club_net_amount: 500,
      verification_status: 'unverified',
    })
    expect(() => {
      const db = demoStore.get()
      expect(db.transactions.find((row) => row.description === 'Walk-in: Guest — Day pass')).toBeDefined()
      expect(db.commissions.find((line) => line.transaction_id === db.transactions.find((row) => row.description === 'Walk-in: Guest — Day pass')!.id)).toBeUndefined()
      expect(db.commissions.find((line) => line.transaction_id === db.transactions.find((row) => row.description === 'Online membership payment')!.id)).toBeUndefined()
    }).not.toThrow()

    asSuperadmin()
    demoStore.setBookingFee(DEMO_CLUB_ID, 35.5)
    demoStore.login('member@brinely.info', 'member123')
    const secondOnline = demoStore.createBooking({
      court_id: 'court_4', member_id: 'mem_001', dateYmd: ymd, startHour: 14, hours: 1, user_id: 'user_member', checkoutHold: true,
    })
    demoStore.submitBookingPayment({ booking_id: secondOnline.id, reference: 'ONLINEFEE0002' })
    demoStore.login('admin@brinely.info', 'admin123')
    demoStore.staffConfirmBookingPayment(secondOnline.id)
    demoStore.logout()

    demoStore.createRental({ court_id: 'court_4', hours: 1 })
    expect(lineFor('Court D — 1h rental')).toMatchObject({ gross_amount: 650, booking_fee: 0, commission_amount: 0, club_net_amount: 650 })
    expect(lineFor('ONLINEFEE0002')).toMatchObject({ gross_amount: 585.5, booking_fee: 35.5, commission_amount: 35.5, club_net_amount: 550 })
    expect(lineFor('ONLINEFEE0001')?.commission_amount).toBe(15)
  })

  it('records the booking fee in superadmin club totals and fee ledger when an online booking is confirmed', () => {
    asSuperadmin()
    const beforeClub = demoStore.platformClubs().find((club) => club.club_id === DEMO_CLUB_ID)!
    demoStore.logout()

    const { ymd } = futureYmd()
    demoStore.login('member@brinely.info', 'member123')
    const booking = demoStore.createBooking({
      court_id: 'court_2', member_id: 'mem_001', dateYmd: ymd, startHour: 12, hours: 2, user_id: 'user_member', checkoutHold: true,
    })
    demoStore.submitBookingPayment({ booking_id: booking.id, reference: 'SUPERREV1234' })
    demoStore.login('staff@brinely.info', 'staff123')
    demoStore.staffConfirmBookingPayment(booking.id)

    asSuperadmin()
    const afterClub = demoStore.platformClubs().find((club) => club.club_id === DEMO_CLUB_ID)!
    expect(afterClub.entry_count).toBe(beforeClub.entry_count + 1)
    expect(afterClub.gross_amount).toBeCloseTo(beforeClub.gross_amount + 1015, 2)
    expect(afterClub.commission_amount).toBeCloseTo(beforeClub.commission_amount + 15, 2)
    expect(afterClub.club_net_amount).toBeCloseTo(beforeClub.club_net_amount + 1000, 2)

    const [latest] = demoStore.platformLedger(DEMO_CLUB_ID, 1)
    expect(latest).toMatchObject({
      club_id: DEMO_CLUB_ID,
      gross_amount: 1015,
      booking_fee: 15,
      commission_amount: 15,
      club_net_amount: 1000,
      verification_status: 'unverified',
    })
    expect(latest.description).toContain('Court B booking · GCASH · SUPERREV1234')
    expect(JSON.stringify(latest)).not.toContain('settled')
  })

  it('lists ledger lines newest first, for every club or one club', () => {
    asSuperadmin()
    const davao = demoStore.platformLedger(DEMO_DAVAO_CLUB_ID)
    // Today's two seeded desk charges come first (extension & court_rental -> Php 0 platform fee); historical online bookings follow at Php 25.
    expect(davao.slice(0, 2).map((line) => line.description)).toEqual(['Extend Davao Court 1 +1 hour', 'Davao Court 1 — 2 hours'])
    expect(davao.every((line) => line.club_name === 'Rally Point Davao')).toBe(true)
    expect(davao.slice(0, 2).map((line) => line.commission_amount)).toEqual([0, 0])
    expect(davao.some((line) => line.commission_amount === 25)).toBe(true)
    expect(davao.every((line, index) => index === 0 || line.created_at <= davao[index - 1].created_at)).toBe(true)
    const all = demoStore.platformLedger(null, 1000)
    expect(all.length).toBeGreaterThan(demoStore.platformLedger(DEMO_DAVAO_CLUB_ID, 1000).length)
    expect(all.some((line) => line.club_id === DEMO_CLUB_ID)).toBe(true)
    expect(demoStore.platformLedger(null, 1)).toHaveLength(1)
  })
})

describe('demo club membership', () => {
  beforeEach(resetAll)

  it('lists every active club a person belongs to, with their role there', () => {
    expect(demoStore.myClubs('user_member')).toEqual([
      { club_id: DEMO_DAVAO_CLUB_ID, slug: 'rally-point-davao', name: 'Rally Point Davao', role: 'member' },
      { club_id: DEMO_CLUB_ID, slug: 'rally-point-gensan', name: 'Rally Point Gensan', role: 'member' },
    ])
    expect(demoStore.myClubs('user_admin').map((row) => `${row.slug}:${row.role}`)).toEqual(['rally-point-gensan:admin'])
    expect(demoStore.myClubs('user_staff').map((row) => `${row.slug}:${row.role}`)).toEqual(['rally-point-gensan:staff'])
    expect(demoStore.myClubs('user_davao_admin').map((row) => `${row.slug}:${row.role}`)).toEqual(['rally-point-davao:admin'])
    expect(demoStore.login('davao.admin@brinely.info', 'davao123').role).toBe('admin')
  })

  it('signs up through a join link or the default club, and refuses a bad link', () => {
    const viaLink = demoStore.registerMember({
      email: 'davao.player@example.invalid',
      password: 'davao-pass',
      full_name: 'Davao Player',
      clubSlug: ' Rally-Point-Davao ',
    })
    expect(viaLink.role).toBe('member')
    expect(demoStore.myClubs(viaLink.id).map((row) => row.slug)).toEqual(['rally-point-davao'])
    expect(demoStore.get().notifications.find((row) => row.user_id === viaLink.id)).toMatchObject({
      club_id: DEMO_DAVAO_CLUB_ID,
      title: 'Welcome to Rally Point Davao',
    })

    const plain = demoStore.registerMember({ email: 'gensan.player@example.invalid', password: 'gensan-pass', full_name: 'Gensan Player' })
    expect(demoStore.myClubs(plain.id).map((row) => row.slug)).toEqual(['rally-point-gensan'])

    expect(() => demoStore.registerMember({
      email: 'lost@example.invalid',
      password: 'lost-pass',
      full_name: 'Lost Player',
      clubSlug: 'no-such-club',
    })).toThrow('This club link is not valid')
    expect(demoStore.get().profiles.some((row) => row.email === 'lost@example.invalid')).toBe(false)
    expect(demoStore.publicClub('rally-point-davao')).toEqual({ id: DEMO_DAVAO_CLUB_ID, slug: 'rally-point-davao', name: 'Rally Point Davao' })
    expect(demoStore.publicClub('no-such-club')).toBeNull()
  })

  it('joins another club once, on sign-up terms, and refuses platform accounts and closed clubs', () => {
    const joiner = demoStore.registerMember({ email: 'joiner@example.invalid', password: 'joiner-pass', full_name: 'Joiner' })
    expect(demoStore.joinClub(joiner.id, ' Rally-Point-Davao ')).toBe(DEMO_DAVAO_CLUB_ID)
    expect(demoStore.joinClub(joiner.id, 'rally-point-davao')).toBe(DEMO_DAVAO_CLUB_ID)
    const memberships = demoStore.get().members.filter((row) => row.user_id === joiner.id)
    expect(memberships.map((row) => row.club_id).sort()).toEqual([DEMO_CLUB_ID, DEMO_DAVAO_CLUB_ID].sort())
    const davaoMembership = memberships.find((row) => row.club_id === DEMO_DAVAO_CLUB_ID)!
    expect(davaoMembership).toMatchObject({ status: 'active', membership_type: 'standard' })
    const days = (Date.parse(davaoMembership.expiry_date ?? '') - Date.parse(davaoMembership.join_date)) / 86400000
    expect(Math.round(days)).toBe(30)

    expect(() => demoStore.joinClub(joiner.id, 'no-such-club')).toThrow('This club link is not valid')
    expect(() => demoStore.joinClub('user_superadmin', 'rally-point-davao')).toThrow('Platform accounts cannot join clubs')
    asSuperadmin()
    demoStore.provisionClub(provisionInput)
    expect(() => demoStore.joinClub(joiner.id, 'cebu-it-park')).toThrow('This club link is not valid')
  })
})

describe('demo cross-club isolation', () => {
  beforeEach(resetAll)

  it('scopes every view to the active club', () => {
    demoStore.login('admin@brinely.info', 'admin123')
    setActiveClubId(DEMO_DAVAO_CLUB_ID)
    expect(demoStore.members().map((row) => row.member_code).sort()).toEqual(['DV-1001', 'DV-1002', 'DV-1003'])
    expect(demoStore.courts().map((row) => row.id)).toEqual(['court_davao_1', 'court_davao_2'])
    expect(demoStore.allVenues().map((row) => row.id)).toEqual([DEMO_DAVAO_VENUE_ID])
    expect(demoStore.stats().members).toBe(3)
    expect(demoStore.transactions(undefined, 'admin').every((row) => row.club_id === DEMO_DAVAO_CLUB_ID)).toBe(true)
    expect(demoStore.listOpenPlays().map((row) => row.id)).toEqual(['op_davao_1'])
    expect(demoStore.member('mem_001')).toBeNull()
    expect(demoStore.staffAccounts().map((row) => row.id)).toEqual(['user_davao_admin'])
    expect(() => demoStore.checkInByQr('RP-1001', 'user_staff')).toThrow('QR not recognized')
    expect(() => demoStore.createRental({ court_id: 'court_2', hours: 1 })).toThrow('Court not found')
    expect(() => demoStore.allInquiries()).toThrow('Only admins can view all inquiries')
    expect(demoStore.tenantContext('user_admin').role).toBeNull()

    setActiveClubId(DEMO_CLUB_ID)
    expect(demoStore.members()).toHaveLength(40)
    expect(demoStore.tenantContext('user_admin').role).toBe('admin')
    expect(demoStore.allInquiries()).toEqual([])
  })

  it("keeps a two-club member's memberships, passes and messages apart", () => {
    demoStore.login('member@brinely.info', 'member123')
    expect(demoStore.memberByUser('user_member')?.member_code).toBe('RP-1001')
    setActiveClubId(DEMO_DAVAO_CLUB_ID)
    expect(demoStore.memberByUser('user_member')?.member_code).toBe('DV-1001')
    expect(demoStore.notifications('user_member').map((row) => row.title)).toEqual(['Welcome to Rally Point Davao'])
    expect(demoStore.checkInByQr('QR_MIA_DAVAO').member.id).toBe('mem_davao_001')
    expect(() => demoStore.checkInByQr('QR_MIA_DEMO')).toThrow('QR not recognized')
  })

  it('lets a public board read a named club without changing the active club', () => {
    const { date, ymd } = futureYmd(5)
    updateDb((db) => {
      db.openPlays.push({
        id: 'davao-board-play',
        club_id: DEMO_DAVAO_CLUB_ID,
        venue_id: DEMO_DAVAO_VENUE_ID,
        title: 'Davao Board Play',
        court_id: 'court_davao_1',
        start_at: date.toISOString(),
        end_at: new Date(date.getTime() + 3600000).toISOString(),
        capacity: 8,
        fee: 0,
        skill_level: 'all',
        status: 'open',
        created_at: new Date().toISOString(),
      })
    })
    setActiveClubId(DEMO_CLUB_ID)
    expect(demoStore.daySchedule(ymd, undefined, DEMO_DAVAO_CLUB_ID).map((block) => block.id)).toEqual(['davao-board-play'])
    expect(demoStore.daySchedule(ymd).some((block) => block.id === 'davao-board-play')).toBe(false)
    expect(demoStore.allVenues(DEMO_DAVAO_CLUB_ID).map((row) => row.id)).toEqual([DEMO_DAVAO_VENUE_ID])
    expect(getActiveClubId()).toBe(DEMO_CLUB_ID)
  })
})
