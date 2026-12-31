export type Role = 'member' | 'staff' | 'admin' | 'superadmin'

export type MembershipType = 'basic' | 'standard' | 'premium'
export type MemberStatus = 'active' | 'expired' | 'pending' | 'suspended'
export type SessionStatus = 'scheduled' | 'playing' | 'completed' | 'cancelled' | 'pending_payment'
export type TxType = 'membership' | 'court_rental' | 'walk_in' | 'extension' | 'booking' | 'other'
export type CourtStatus = 'available' | 'occupied' | 'maintenance'
export type PaymentMethod = 'gcash' | 'maya' | 'card' | 'demo_wallet'
export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'cancelled'
export type BookingStatus = 'pending_payment' | 'confirmed' | 'cancelled' | 'completed' | 'no_show'
export type OpenPlayStatus = 'open' | 'full' | 'cancelled' | 'completed'
export type OpenPlaySignupStatus = 'joined' | 'waitlist' | 'cancelled'
export type ReminderKind = 'booking_confirm' | 'booking_reminder' | 'open_play_reminder'
export type SkillLevel = 'all' | 'beginner' | 'intermediate' | 'advanced'
export type OpenPlaySkillLevelOption = 'beginner' | 'novice' | 'intermediate' | 'advanced' | 'other'
export const OPEN_PLAY_SKILL_OPTIONS: ReadonlyArray<{ value: OpenPlaySkillLevelOption; label: string }> = [
  { value: 'beginner', label: 'Beginners' },
  { value: 'novice', label: 'Novice' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'advanced', label: 'Advanced' },
  { value: 'other', label: 'Others' },
]
export type InquiryCategory = 'booking' | 'membership' | 'payment' | 'technical' | 'other'
export type InquiryStatus = 'open' | 'in_progress' | 'resolved'

export interface Club {
  id: string
  slug: string
  name: string
  default_timezone: string
  is_active: boolean
}

export interface Venue {
  id: string
  club_id: string
  slug: string
  name: string
  timezone: string
  open_hour: number
  close_hour: number
  is_active: boolean
  /** Where this location is, shown to players with a map. Optional until the club fills it in. */
  address?: string | null
  city?: string | null
  latitude?: number | null
  longitude?: number | null
}

/** What an admin sends to set a location's address and map pin. */
export interface VenueLocationInput {
  venue_id: string
  address: string | null
  city: string | null
  latitude: number | null
  longitude: number | null
}

export interface StaffVenueGrant {
  club_id: string
  user_id: string
  venue_id: string
  granted_by?: string | null
  is_active: boolean
}

export interface TenantContext {
  club: Club
  venues: Venue[]
  role?: Role | null
}

export type OpenPlayRosterVisibility = 'display_name' | 'hidden'
export type DoorPaymentMethod = 'cash' | 'gcash' | 'maya' | 'comped'
export type SelfSkillLevel = 'beginner' | 'novice' | 'intermediate' | 'advanced'

export interface Profile {
  id: string
  email: string
  full_name: string
  role: Role
  phone?: string | null
  avatar_url?: string | null
  /** What the person likes to be called in the app (1–30 characters); null when not set. */
  nickname?: string | null
  /** Their profile photo in the public member-photos bucket: `<user id>/<uuid>.<ext>`. */
  photo_path?: string | null
  /** Controls whether the player appears on public Open Play "Who's in" rosters. */
  open_play_roster_visibility?: OpenPlayRosterVisibility
  self_skill_level?: SelfSkillLevel | null
  skill_rating_label?: string | null
  bio?: string | null
  show_rating_publicly?: boolean
  show_match_history_publicly?: boolean
  created_at: string
  venue_ids?: string[]
}

export type ClubRole = Exclude<Role, 'superadmin'>

/** A club the signed-in person can act in, resolved from trusted access records. */
export interface MyClub {
  club_id: string
  slug: string
  name: string
  role: ClubRole
  /** Public link to the club's logo; empty shows the initials badge. */
  logo_url?: string | null
}

/** The only club fields shown before sign-in (join links, public TV board). */
export type PublicClub = Pick<Club, 'id' | 'slug' | 'name'> & {
  /** Public link to the club's logo; empty shows the initials badge. */
  logo_url?: string | null
}

export type ClubStatus = 'provisioning' | 'active' | 'suspended'

/** Trusted staff assignment within one club. */
export interface ClubStaffRole {
  club_id: string
  user_id: string
  role: 'staff' | 'admin'
  is_active: boolean
}

/** Platform-owned commercial terms for a club. Club admins may read their own. */
export interface ClubAccount {
  club_id: string
  status: ClubStatus
  /** Retired percentage fee, kept at 0 since the flat booking fee. */
  commission_rate: number
  /** Platform service fee in pesos for each online court booking (desk rentals carry PHP 0). */
  booking_fee: number
  city: string | null
  address: string | null
  contact_email: string | null
  contact_phone: string | null
  created_at: string
  updated_at: string
}

/** A club as the platform superadmin sees it: terms and totals, never member details. */
export interface PlatformClub {
  club_id: string
  slug: string
  name: string
  /** The club's logo link; merged in from the logo list, which has active clubs only, so a club in setup shows none. */
  logo_url?: string | null
  status: ClubStatus
  /** Retired percentage fee, kept at 0 since the flat booking fee. */
  commission_rate: number
  /** Platform service fee in pesos for each online court booking (desk rentals carry PHP 0). */
  booking_fee: number
  city: string | null
  address: string | null
  contact_email: string | null
  contact_phone: string | null
  venue_count: number
  court_count: number
  member_count: number
  admin_count: number
  gross_amount: number
  commission_amount: number
  club_net_amount: number
  entry_count: number
  created_at: string
}

/** The platform fee recorded from a court-time charge. Charges are recorded, not collected, today. */
export interface PlatformCommission {
  id: string
  club_id: string
  club_name: string
  venue_id: string | null
  transaction_id: string
  description: string
  gross_amount: number
  commission_rate: number
  commission_amount: number
  club_net_amount: number
  verification_status: 'unverified' | 'verified'
  created_at: string
}

/** An active admin of a club, as listed for the platform superadmin. */
export interface PlatformClubAdmin {
  user_id: string
  email: string
  full_name: string
}

export interface PlatformAction {
  id: string
  actor_email: string | null
  action: string
  club_id: string | null
  club_name: string | null
  details: Record<string, unknown>
  created_at: string
}

/** A superadmin's time-limited, read-only support view of one club. */
export interface SupportSession {
  id: string
  club_id: string
  club_name: string
  reason: string
  started_at: string
  expires_at: string
  ended_at: string | null
  is_open: boolean
}

/** What a support session shows: settings, counts and today's activity, never member details. */
export interface SupportSnapshot {
  session: { id: string; club_id: string; reason: string; started_at: string; expires_at: string }
  club: { id: string; name: string; slug: string; is_active: boolean; status: ClubStatus | null }
  venues: { id: string; name: string; is_active: boolean; courts: number }[]
  members: { total: number; active: number; expired: number }
  staff_count: number
  today: { kind: 'session' | 'booking' | 'open_play'; court_name: string; venue_name: string; start_at: string; end_at: string; status: string }[]
  open_inquiries: { category: string; subject: string; status: string; created_at: string }[]
}

export interface ProvisionClubInput {
  name: string
  slug: string
  city: string
  address: string
  contact_email: string
  contact_phone: string
  /** Platform fee in pesos for each court booking. */
  booking_fee: number
  court_count: number
}

/** When a court owner would like bRineLy to call. */
export type OwnerCallTime = 'morning' | 'afternoon' | 'evening'
export type OwnerCallStatus = 'new' | 'called' | 'closed'

/** What a court owner sends from the public "I own a court" page. Blank text means "not given". */
export interface OwnerCallRequestInput {
  full_name: string
  club_name: string
  city: string
  court_count: number
  phone: string
  email: string
  /** YYYY-MM-DD, Philippine time. */
  preferred_date: string
  preferred_time: OwnerCallTime
  message: string
}

/** An owner's request, as the platform superadmin sees it. */
export interface OwnerCallRequest {
  id: string
  full_name: string
  club_name: string
  city: string
  court_count: number
  phone: string | null
  email: string | null
  preferred_date: string
  preferred_time: OwnerCallTime
  message: string | null
  status: OwnerCallStatus
  created_at: string
  handled_at: string | null
  handled_by_email: string | null
}

/** An open invite: the person becomes the club's admin once they sign up with this email and confirm it. */
export interface ClubOwnerInvite {
  id: string
  email: string
  created_at: string
}

/** A club the signed-in person owns through an invite, with its platform status. */
export interface OwnerClub {
  club_id: string
  name: string
  status: ClubStatus
}

export interface SuperadminStats {
  totalGrossVolume: number
  totalCommissionsEarned: number
  activeClubsCount: number
  totalEntriesCount: number
}

export interface Member {
  id: string
  club_id?: string
  user_id?: string | null
  member_code: string
  full_name: string
  email?: string | null
  phone?: string | null
  /** NULL for a player with no membership at this club; set together with expiry_date. */
  membership_type: MembershipType | null
  status: MemberStatus
  join_date: string
  expiry_date: string | null
  notes?: string | null
  qr_token?: string | null
  created_at: string
}

/** What the person can change on their own account; the full name also goes to every club's member card. */
export interface AccountInput {
  full_name: string
  /** Empty or null clears the nickname. */
  nickname?: string | null
}

export type MembershipRequestStatus = 'pending' | 'approved' | 'declined' | 'cancelled'

/** The person's latest membership request at one club, as they see it on their pass. */
export interface MyMembershipRequest {
  id: string
  status: MembershipRequestStatus
  decline_reason: string | null
  requested_at: string
  decided_at: string | null
}

/**
 * One club's check-in pass in the person's QR wallet (from list_my_member_passes).
 * Each club's code works only at that club, so a person in two clubs holds two passes.
 */
export interface MemberPass {
  club_id: string
  club_slug: string
  club_name: string
  member_id: string
  member_code: string
  full_name: string
  membership_type: MembershipType | null
  status: MemberStatus
  expiry_date: string | null
  /** A plan, status 'active' and an expiry not yet passed (Philippine date): the member rate applies. */
  is_active_member: boolean
  qr_token: string
  /** The latest request at this club, or null when there has never been one. */
  request: MyMembershipRequest | null
}

/** A membership request as the club's staff and admins see it. */
export interface MembershipRequest {
  id: string
  member_id: string
  member_code: string
  full_name: string
  nickname: string | null
  photo_url: string | null
  /** The member's current plan, before this request is decided. */
  membership_type: MembershipType | null
  member_status: MemberStatus
  expiry_date: string | null
  status: MembershipRequestStatus
  requested_at: string
  decided_at: string | null
  decline_reason: string | null
  /** Amount staff recorded as received when approving; null otherwise. */
  amount: number | null
}

/** What staff enter to approve a request: the plan and the amount the player paid (0 when free). */
export interface MembershipApproval {
  membership_type: MembershipType
  amount: number
}

/** Whether a court has a roof over it. A court an admin has not set yet has no type (null). */
export type CourtType = 'indoor' | 'outdoor'

export function isCourtType(value: unknown): value is CourtType {
  return value === 'indoor' || value === 'outdoor'
}

/** "Indoor" or "Outdoor"; null when the court's type is not set, so nothing is shown. */
export function courtTypeLabel(type: CourtType | null | undefined): string | null {
  if (type === 'indoor') return 'Indoor'
  if (type === 'outdoor') return 'Outdoor'
  return null
}

export interface Court {
  id: string
  club_id?: string
  venue_id?: string
  name: string
  status: CourtStatus
  hourly_rate: number
  /** Lower price for players with an active membership; NULL means the regular rate. */
  member_rate?: number | null
  /** Indoor or outdoor; null or missing means the admin has not set it. */
  court_type?: CourtType | null
}

/** What an admin sends to add or edit a court. Out of service is the 'maintenance' status. */
export interface CourtInput {
  id?: string
  venue_id: string
  name: string
  hourly_rate: number
  /** Optional lower member price; null or omitted means members pay the regular rate. */
  member_rate?: number | null
  in_service: boolean
  /** Indoor, outdoor, or null to clear it. Omitted leaves the court's type as it is. */
  court_type?: CourtType | null
}

/** One club in the public "Find a court" list. */
export interface PublicClubListing {
  slug: string
  name: string
  city: string | null
  address: string | null
  /** Cities of the club's locations (and the club's own city), for the city filter. */
  cities: string[]
  venue_count: number
  court_count: number
  min_rate: number | null
  min_member_rate: number | null
  /** Photo for the club card (a location cover or a court photo); null shows a sample picture. */
  cover_photo?: string | null
  /** Public link to the club's logo, when it has uploaded one. */
  logo_url?: string | null
  /** Place among the clubs the platform superadmin features (1 is first); empty when not featured. */
  featured_place?: number | null
  /** In-service indoor and outdoor courts at active locations; courts with no type are in neither. */
  indoor_courts: number
  outdoor_courts: number
}

/** A club's public page: its active venues and their courts. */
export interface PublicClubDetail {
  slug: string
  name: string
  /** Public link to the club's logo, when it has uploaded one. */
  logo_url?: string | null
  city: string | null
  address: string | null
  venues: {
    id: string
    name: string
    open_hour: number
    close_hour: number
    address: string | null
    city: string | null
    latitude: number | null
    longitude: number | null
    /** The location's cover photo, if it has one. */
    cover_photo?: string | null
    courts: {
      id: string
      name: string
      hourly_rate: number
      member_rate: number | null
      in_service: boolean
      /** Indoor or outdoor; null when the club has not set it. */
      court_type?: CourtType | null
      /** Photo links, main photo first. Empty means a sample picture is shown. */
      photos?: string[]
    }[]
  }[]
}

/**
 * A photo an admin added. court_id null means the location's cover photo.
 * `url` is ready to show; `path` is where the file is stored.
 */
export interface CourtPhoto {
  id: string
  club_id: string
  venue_id: string
  court_id: string | null
  path: string
  url: string
  position: number
  created_at: string
}

/** Up to this many photos per court, as the database enforces. */
export const MAX_COURT_PHOTOS = 8

// ---- Club business profile (see the club_business_profile migration) ----

export type AddonUnit = 'per_hour' | 'per_booking' | 'per_item' | 'per_person'

export type Amenity =
  | 'parking' | 'restrooms' | 'showers' | 'lockers' | 'drinking_water' | 'wifi' | 'seating'
  | 'canteen' | 'pro_shop' | 'covered_courts' | 'night_lights' | 'air_conditioning' | 'first_aid'

/** What a club tells players about itself. Null means not filled in, so it is not shown. */
export interface ClubProfileFields {
  about: string | null
  phone: string | null
  email: string | null
  facebook_url: string | null
  messenger_url: string | null
  instagram_url: string | null
  website_url: string | null
  amenities: Amenity[]
  payment_note: string | null
  house_rules: string | null
  cancellation_policy: string | null
  terms: string | null
}

/** An extra the club offers, such as paddle rental. Can be marked online-bookable with an optional rental stock limit. */
export interface ClubAddon {
  id: string
  club_id: string
  name: string
  description: string | null
  price: number
  unit: AddonUnit
  is_active: boolean
  online_bookable?: boolean
  stock_limit?: number | null
  position: number
  created_at: string
}

export interface ClubAddonInput {
  id?: string
  name: string
  description: string | null
  price: number
  unit: AddonUnit
  is_active: boolean
  online_bookable?: boolean
  stock_limit?: number | null
}

/** Live online-bookable add-on with current price and rental stock remaining for a booking window. */
export interface ClubAddonAvailability {
  addon_id: string
  name: string
  description: string | null
  price: number
  unit: AddonUnit
  stock_limit: number | null
  reserved_quantity: number
  available_stock: number | null
}

/** Add-on quantity sent when creating an online booking hold. */
export interface BookingAddonSelection {
  addon_id: string
  quantity: number
}

/** Price-snapshotted add-on line item stored on a booking and its recorded transaction. */
export interface BookingAddonItem {
  id?: string
  addon_id: string | null
  name: string
  unit: AddonUnit
  unit_price: number
  quantity: number
  hours: number
  line_total: number
}

/** A coach the club lists. Not linked to a member record. */
export interface ClubCoach {
  id: string
  club_id: string
  /** Linked through trusted club-admin provisioning; never supplied by public signup. */
  account_user_id?: string | null
  full_name: string
  headline: string | null
  bio: string | null
  hourly_rate: number | null
  booking_policy?: string | null
  contact_phone: string | null
  contact_url: string | null
  photo_path: string | null
  /** Ready to show, or null when the coach has no photo. */
  photo_url: string | null
  is_active: boolean
  position: number
  created_at: string
}

export interface ClubCoachInput {
  id?: string
  full_name: string
  headline: string | null
  bio: string | null
  hourly_rate: number | null
  contact_phone: string | null
  contact_url: string | null
  is_active: boolean
}

export type CoachLessonType = 'private' | 'group'
export type CoachPricingModel = 'per_student' | 'per_session'
export type CoachRequestStatus = 'requested' | 'accepted' | 'declined' | 'cancelled' | 'completed' | 'no_show'

/** One future time a linked coach makes available for a private or group lesson. */
export interface CoachBookingSlot {
  slot_id: string
  coach_id: string
  club_id: string
  coach_name: string
  coach_headline?: string | null
  coach_photo_url?: string | null
  starts_at: string
  ends_at: string
  lesson_type: CoachLessonType
  pricing_model: CoachPricingModel
  rate: number
  max_students: number
  remaining_students?: number
  is_open?: boolean
  active_students?: number
  club_name?: string
  booking_policy?: string | null
}

export interface CoachProfileAccess {
  coach_id: string
  club_id: string
  club_slug: string
  club_name: string
  full_name: string
  headline: string | null
  bio: string | null
  hourly_rate: number | null
  photo_path: string | null
  is_active: boolean
  booking_policy: string | null
}

/** A player's request for available coach time. The court is arranged separately. */
export interface CoachBookingRequest {
  request_id: string
  slot_id: string
  club_id: string
  coach_id?: string
  coach_name: string
  player_user_id?: string
  player_name?: string
  /**
   * Never filled in: coaches talk to players in the request's conversation, not by email (owner
   * decision, 2026-11-28). coach_list_my_requests returns null here, kept only for its API shape.
   */
  player_email?: string | null
  starts_at: string
  ends_at: string
  lesson_type: CoachLessonType
  pricing_model: CoachPricingModel
  rate: number
  student_count: number
  quoted_amount: number
  message: string | null
  status: CoachRequestStatus
  created_at: string
  updated_at?: string
  club_name?: string
}

export interface CoachRequestMessage {
  id: string
  request_id: string
  sender_user_id: string
  body: string
  created_at: string
}

/** One open future coach lesson slot shown on the public Book a coach page. */
export interface PublicCoachSlot {
  slot_id: string
  starts_at: string
  ends_at: string
  lesson_type: CoachLessonType
  pricing_model: CoachPricingModel
  rate: number
  max_students: number
  remaining_students: number
}

/** One active coach across any active club, with open lesson times (public Book a coach page). */
export interface PublicCoachListing {
  id: string
  full_name: string
  headline: string | null
  bio: string | null
  hourly_rate: number | null
  contact_phone: string | null
  contact_url: string | null
  photo_url: string | null
  booking_policy: string | null
  accepts_requests: boolean
  club: {
    id: string
    slug: string
    name: string
    city: string | null
  }
  slots: PublicCoachSlot[]
}

/** A way to pay the club directly (GCash, Maya, a bank). bRineLy does not take or check these payments. */
export interface ClubPaymentMethod {
  id: string
  club_id: string
  label: string
  account_name: string | null
  account_number: string | null
  qr_path: string | null
  /** The QR code picture, ready to show, or null. */
  qr_url: string | null
  is_active: boolean
  position: number
  created_at: string
}

export interface ClubPaymentMethodInput {
  id?: string
  label: string
  account_name: string | null
  account_number: string | null
  is_active: boolean
}

export interface ClubGalleryPhoto {
  id: string
  club_id: string
  path: string
  url: string
  caption: string | null
  position: number
  created_at: string
}

/**
 * What happened to the old picture file after a club picture was replaced or removed.
 * The bucket is public, so a file left behind still opens from its old link.
 */
export interface PictureCleanup {
  fileLeftBehind: boolean
}

/** Everything on the admin Business profile screen, inactive items included. */
export interface AdminClubProfile {
  profile: ClubProfileFields
  addons: ClubAddon[]
  coaches: ClubCoach[]
  payment_methods: ClubPaymentMethod[]
  gallery: ClubGalleryPhoto[]
}

/** The public part of a club's profile, for its club page: active items only, links ready to show. */
export interface PublicClubProfile extends ClubProfileFields {
  payment_methods: Pick<ClubPaymentMethod, 'id' | 'label' | 'account_name' | 'account_number' | 'qr_url'>[]
  addons: Pick<ClubAddon, 'id' | 'name' | 'description' | 'price' | 'unit' | 'online_bookable' | 'stock_limit'>[]
  coaches: Pick<ClubCoach, 'id' | 'full_name' | 'headline' | 'bio' | 'hourly_rate' | 'contact_phone' | 'contact_url' | 'photo_url'>[]
  gallery: Pick<ClubGalleryPhoto, 'id' | 'url' | 'caption'>[]
}

/** A membership counts when it has a plan, is active, and has not expired. Players have no plan. */
export function hasActiveMembership(member: Pick<Member, 'membership_type' | 'status' | 'expiry_date'> | null | undefined, today = new Date()) {
  if (!member?.membership_type || !member.expiry_date || member.status !== 'active') return false
  const todayYmd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  return member.expiry_date.slice(0, 10) >= todayYmd
}

/** The hourly price this person pays for a court: the member rate only with an active membership. */
export function courtRateFor(court: Pick<Court, 'hourly_rate' | 'member_rate'>, member: Parameters<typeof hasActiveMembership>[0]) {
  return hasActiveMembership(member) && court.member_rate != null ? court.member_rate : court.hourly_rate
}

export interface CourtSessionPlayer {
  id: string
  full_name: string
  member_id?: string | null
  guest_name?: string | null
}

export interface CourtSession {
  id: string
  club_id?: string
  venue_id?: string
  court_id: string
  member_id?: string | null
  guest_name?: string | null
  start_at: string
  end_at: string
  status: SessionStatus
  amount: number
  created_by?: string | null
  notes?: string | null
  booking_id?: string | null
  court?: Court
  member?: Member
  players?: CourtSessionPlayer[]
}

export interface Booking {
  id: string
  club_id?: string
  venue_id?: string
  court_id: string
  member_id: string
  start_at: string
  end_at: string
  hours: number
  amount: number
  /** Court rental amount in pesos stored separately from add-ons and platform fee. */
  court_amount?: number | null
  /** Sum of snapshotted add-on line totals in pesos. */
  addons_amount?: number | null
  /** Flat platform fee in pesos added to the court price at checkout (0 or omitted on desk and earlier bookings). */
  service_fee?: number | null
  /** Snapshotted add-ons chosen on this booking. */
  addons?: BookingAddonItem[]
  status: BookingStatus
  payment_method?: PaymentMethod | null
  payment_ref?: string | null
  session_id?: string | null
  created_at: string
  /** An online checkout holds its hours until then; unpaid desk bookings have none. */
  hold_expires_at?: string | null
  /** The GCash reference number the player entered after paying the club's QR. */
  payment_reference?: string | null
  /** When the player said they paid. From then the hours stay held until the club decides. */
  payment_submitted_at?: string | null
  /** When the club should have checked the payment; after it the request shows as overdue. */
  confirm_by?: string | null
  court?: Court
  member?: Member
}

/** Default flat platform service fee in pesos per online court booking (overrideable per club by the superadmin). */
export const DEFAULT_BOOKING_FEE = 15

/** Itemized court charge, add-ons, and flat platform fee shown at checkout, emails, and recorded charges. */
export interface BookingFeeBreakdown {
  courtFee: number
  addonsTotal: number
  addons: BookingAddonItem[]
  serviceFee: number
  total: number
}

function roundCents(value: number) {
  return Math.round((value + Number.EPSILON * Math.sign(value)) * 100) / 100
}

/** Computes the line total for one add-on selection. Per-hour add-ons are charged for the whole booking duration. */
export function addonLineTotal(addon: Pick<ClubAddon, 'price' | 'unit'>, quantity: number, hours: number): number {
  const safeQty = Number.isFinite(quantity) && quantity > 0 ? Math.floor(quantity) : 0
  const safePrice = Number.isFinite(addon.price) && addon.price > 0 ? addon.price : 0
  if (safeQty <= 0 || safePrice <= 0) return 0
  const multiplier = addon.unit === 'per_hour' ? Math.max(1, Math.floor(hours)) : 1
  return roundCents(safePrice * safeQty * multiplier)
}

/** Human-readable line label for a booking add-on (e.g. "Paddle rental × 2" or "Paddle rental × 2 (2 hrs)"). */
export function formatBookingAddonLabel(item: Pick<BookingAddonItem, 'name' | 'unit' | 'quantity' | 'hours'>): string {
  const qty = Math.max(1, Math.floor(item.quantity))
  const hoursNote = item.unit === 'per_hour' && item.hours > 1 ? ` (${item.hours} hrs)` : ''
  return `${item.name} × ${qty}${hoursNote}`
}

/** Computes an itemized booking total with add-ons and the club's flat Platform fee added once per booking. */
export function quoteBookingFees(
  courtFee: number,
  serviceFee = DEFAULT_BOOKING_FEE,
  addons: BookingAddonItem[] = [],
): BookingFeeBreakdown {
  const safeCourt = Number.isFinite(courtFee) && courtFee > 0 ? roundCents(courtFee) : 0
  const safeService = Number.isFinite(serviceFee) && serviceFee > 0 ? roundCents(serviceFee) : 0
  const safeAddons = addons.filter((item) => item.quantity > 0)
  const addonsTotal = roundCents(safeAddons.reduce((sum, item) => sum + (Number.isFinite(item.line_total) && item.line_total > 0 ? item.line_total : 0), 0))
  return {
    courtFee: safeCourt,
    addonsTotal,
    addons: safeAddons,
    serviceFee: safeService,
    total: roundCents(safeCourt + addonsTotal + safeService),
  }
}

/**
 * Extracts the court fee, add-ons, and flat Platform fee from a held, pending, or confirmed booking
 * (or recorded booking transaction). Uses the stored court_amount when present so add-ons are never
 * folded into the court fee, while keeping bookings without add-ons backwards compatible.
 */
export function bookingFeeBreakdown(
  booking: Pick<Booking, 'amount' | 'service_fee' | 'court_amount' | 'addons_amount' | 'addons'>,
): BookingFeeBreakdown {
  const total = Number.isFinite(booking.amount) && booking.amount > 0 ? roundCents(booking.amount) : 0
  const rawFee = booking.service_fee ?? 0
  const serviceFee = Number.isFinite(rawFee) && rawFee > 0 ? Math.min(total, roundCents(rawFee)) : 0
  const addons = Array.isArray(booking.addons) ? booking.addons.filter((item) => item.quantity > 0) : []
  const rawAddonsTotal = booking.addons_amount != null && Number.isFinite(booking.addons_amount)
    ? roundCents(Math.max(0, booking.addons_amount))
    : roundCents(addons.reduce((sum, item) => sum + (Number.isFinite(item.line_total) && item.line_total > 0 ? item.line_total : 0), 0))
  const addonsTotal = Math.min(roundCents(Math.max(0, total - serviceFee)), rawAddonsTotal)
  const courtFee = booking.court_amount != null && Number.isFinite(booking.court_amount) && booking.court_amount >= 0
    ? roundCents(booking.court_amount)
    : roundCents(Math.max(0, total - serviceFee - addonsTotal))
  return {
    courtFee,
    addonsTotal,
    addons,
    serviceFee,
    total,
  }
}

/** Minutes a player has to pay before the hours they picked are released. */
export const BOOKING_HOLD_MINUTES = 15

/**
 * Hours the club has to check a GCash payment (20261211100000_club_confirm_72h_admin_bookings.sql),
 * never later than the booking's start. After it the request shows as overdue; it is never
 * cancelled automatically.
 */
export const CONFIRM_PAYMENT_HOURS = 72

/** CONFIRM_PAYMENT_HOURS in minutes. */
export const CONFIRM_PAYMENT_MINUTES = CONFIRM_PAYMENT_HOURS * 60

/** When the club should have checked a payment sent at `sentAt`: 72 hours later, or the booking's start if sooner. */
export function clubConfirmDeadline(sentAt: number, startAt?: string | null) {
  const deadline = sentAt + CONFIRM_PAYMENT_MINUTES * 60000
  const start = startAt ? new Date(startAt).getTime() : Number.NaN
  // Mirrors submit_booking_payment: a start already passed does not shorten the club's time.
  return Number.isFinite(start) && start > sentAt ? Math.min(deadline, start) : deadline
}

/** How long is left, in words: days and hours, hours and minutes, or minutes. */
export function timeLeftLabel(ms: number) {
  if (ms < 60000) return 'less than 1 minute'
  const minutes = Math.ceil(ms / 60000)
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  if (minutes < 60) return plural(minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 ? `${plural(hours, 'hour')} ${plural(minutes % 60, 'minute')}` : plural(hours, 'hour')
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${plural(days, 'day')} ${plural(hours % 24, 'hour')}` : plural(days, 'day')
}

/** How many days after today (Philippine time) a player may book online (hold_court_booking). */
export const BOOKING_WINDOW_DAYS = 30

/**
 * Sent payments a player may have waiting for one club to confirm or reject before holding
 * more hours (hold_court_booking). A sent payment never runs out, so this keeps one account
 * from holding every court. The owner set it at 4 (2026-11-28).
 */
export const MAX_PAYMENTS_WAITING = 4

/**
 * Where an online checkout stands. A payment the player has sent is never released by
 * the clock: the club confirms it (booked) or says it was not received (released).
 */
export type CheckoutState = 'holding' | 'awaiting_confirmation' | 'booked' | 'released'

export function checkoutState(
  booking: Pick<Booking, 'status' | 'payment_submitted_at' | 'hold_expires_at'>,
  now = Date.now(),
): CheckoutState {
  if (booking.status === 'confirmed' || booking.status === 'completed' || booking.status === 'no_show') return 'booked'
  if (booking.status !== 'pending_payment') return 'released'
  if (booking.payment_submitted_at) return 'awaiting_confirmation'
  // The database clears a lapsed hold only when the next hold comes in, so the time decides.
  if (booking.hold_expires_at && new Date(booking.hold_expires_at).getTime() <= now) return 'released'
  return 'holding'
}

/** A club's way to be paid, as a player sees it at checkout. */
export type CheckoutPaymentMethod = Pick<ClubPaymentMethod, 'id' | 'label' | 'account_name' | 'account_number' | 'qr_url'>

/** Why an hour cannot be booked: someone has it, it is over, or the court is out of service. */
export type SlotBlock = 'booked' | 'passed' | 'out_of_service'

export interface TimeSlot {
  startHour: number
  label: string
  available: boolean
  /** Set whenever `available` is false. */
  blocked?: SlotBlock
}

export interface CourtDayAvailability {
  court: Court
  slots: TimeSlot[]
}

export interface PaymentIntent {
  id: string
  booking_id: string
  amount: number
  method: PaymentMethod
  status: PaymentStatus
  checkout_url?: string | null
  created_at: string
}

export interface CheckIn {
  id: string
  club_id?: string
  venue_id?: string
  member_id: string
  checked_in_at: string
  staff_id?: string | null
  note?: string | null
  member?: Member
}

/** The member a scanned pass belongs to, with what the desk needs to recognise them. */
export interface CheckInMember extends Member {
  nickname?: string | null
  photo_url?: string | null
  is_active_member: boolean
}

/** What check_in_qr returns: the new check-in and who it was for. */
export interface CheckInResult {
  checkin: CheckIn
  member: CheckInMember
}

export interface Transaction {
  id: string
  club_id?: string
  venue_id?: string | null
  booking_id?: string | null
  verification_status?: 'unverified' | 'verified'
  member_id?: string | null
  amount: number
  /** Stored court rental amount in pesos for booking charges. */
  court_amount?: number | null
  /** Sum of snapshotted add-on line totals in pesos for booking charges. */
  addons_amount?: number | null
  /** Snapshotted flat Platform fee included in `amount` when recorded from an online booking hold. */
  service_fee?: number | null
  /** Snapshotted add-on breakdown lines for booking charges. */
  addon_items?: BookingAddonItem[]
  type: TxType
  description: string
  created_at: string
  created_by?: string | null
  member?: Member
}

export interface Notification {
  id: string
  club_id?: string
  venue_id?: string | null
  user_id: string
  title: string
  body: string
  read: boolean
  created_at: string
}

export interface SupportInquiry {
  id: string
  club_id: string
  user_id: string
  category: InquiryCategory
  subject: string
  message: string
  status: InquiryStatus
  created_at: string
  response?: string | null
  responded_by?: string | null
  responded_at?: string | null
  sender?: Pick<Profile, 'id' | 'full_name' | 'email'> | null
}

export interface WalkIn {
  id: string
  club_id?: string
  venue_id?: string
  full_name: string
  phone?: string | null
  purpose: string
  amount: number
  created_at: string
  created_by?: string | null
}

export interface DashboardStats {
  members: number
  active_now: number
  revenue_today: number
  courts_occupied: number
}


export type EventEligibility = 'everyone' | 'members_only'
export type OpenPlayRefundStatus = 'none' | 'manual_refund_required' | 'refunded'

export type OpenPlayRegistrationStatus =
  | 'holding'
  | 'awaiting_confirmation'
  | 'confirmed'
  | 'waitlisted'
  | 'offered'
  | 'rejected'
  | 'expired'
  | 'cancelled'

/** Minutes a player has to pay for an event spot before it is released. */
export const EVENT_HOLD_MINUTES = 15

/** Default minutes a waitlisted player has to claim an offered spot (2 hours). */
export const DEFAULT_WAITLIST_OFFER_MINUTES = 120

/** Itemized event fee breakdown shown before joining and during payment. */
export interface EventFeeBreakdown {
  eventFee: number
  platformFee: number
  total: number
}

export function quoteEventFees(eventFee: number, platformFee = 0): EventFeeBreakdown {
  const safeEvent = Number.isFinite(eventFee) && eventFee > 0 ? Math.round((eventFee + Number.EPSILON) * 100) / 100 : 0
  const safePlatform = Number.isFinite(platformFee) && platformFee > 0 ? Math.round((platformFee + Number.EPSILON) * 100) / 100 : 0
  return {
    eventFee: safeEvent,
    platformFee: safePlatform,
    total: Math.round((safeEvent + safePlatform + Number.EPSILON) * 100) / 100,
  }
}

export const MAX_ACTIVE_HOSTED_OPEN_PLAYS = 3

export type VenueApprovalStatus = 'not_required' | 'approved' | 'pending' | 'declined'

export type PlayerPaymentProvider = 'gcash' | 'maya' | 'bank' | 'other'

export interface PlayerPaymentMethod {
  id: string
  user_id: string
  label: string
  provider: PlayerPaymentProvider
  account_name: string
  account_number: string
  instructions?: string | null
  qr_url?: string | null
  is_active: boolean
  created_at: string
  updated_at?: string
}

export interface PlayerPaymentMethodInput {
  id?: string | null
  label: string
  provider: PlayerPaymentProvider
  account_name: string
  account_number: string
  instructions?: string | null
  qr_data_url?: string | null
  clear_qr?: boolean
}

export interface HostBookableVenueOption {
  venue_id: string
  venue_name: string
  club_id: string
  club_name: string
  club_slug: string
  address?: string | null
  city?: string | null
  latitude?: number | null
  longitude?: number | null
  has_booking?: boolean
  booking_id?: string | null
  booking_start_at?: string | null
  booking_end_at?: string | null
}

export interface SavePlayerHostedOpenPlayInput {
  id?: string | null
  title: string
  start_at: string
  end_at: string
  repeat_weeks?: number
  capacity: number
  skill_levels: OpenPlaySkillLevelOption[]
  skill_level_other?: string | null
  fee: number
  accepts_cash: boolean
  host_payment_method_ids: string[]
  notes?: string | null
  place_mode: 'brinely' | 'other'
  hosted_venue_id?: string | null
  custom_place_name?: string | null
  custom_place_address?: string | null
  custom_place_city?: string | null
  custom_place_lat?: number | null
  custom_place_lng?: number | null
  waitlist_offer_minutes?: number
  signup_deadline?: string | null
  is_published?: boolean
}

export interface OpenPlayRegistration {
  id: string
  club_id?: string | null
  venue_id?: string | null
  open_play_id: string
  member_id: string | null
  user_id?: string | null
  guest_name?: string | null
  is_walk_in?: boolean
  is_over_capacity?: boolean
  door_payment_method?: DoorPaymentMethod | null
  checked_in_at?: string | null
  /** Populated only on staff/admin/superadmin management views. Never returned publicly. */
  member_name?: string
  member_code?: string
  status: OpenPlayRegistrationStatus
  fee_amount: number
  platform_fee_php: number
  hold_expires_at?: string | null
  offer_expires_at?: string | null
  payment_method_id?: string | null
  host_payment_method_id?: string | null
  payment_reference?: string | null
  payment_proof_path?: string | null
  payment_proof_url?: string | null
  payment_submitted_at?: string | null
  confirm_by?: string | null
  confirmed_at?: string | null
  decision_reason?: string | null
  transaction_id?: string | null
  waitlist_position?: number | null
  refund_status?: OpenPlayRefundStatus
  refund_flagged_at?: string | null
  refunded_at?: string | null
  created_at: string
  updated_at?: string
}

export interface OpenPlaySession {
  id: string
  club_id?: string | null
  club_slug?: string | null
  venue_id?: string | null
  host_user_id?: string | null
  host_display_name?: string | null
  is_player_hosted?: boolean
  hosted_venue_id?: string | null
  venue_approval_status?: VenueApprovalStatus
  venue_approved_by_booking_id?: string | null
  venue_approval_reason?: string | null
  venue_approval_decided_at?: string | null
  venue_approval_decided_by?: string | null
  venue_name?: string | null
  custom_place_name?: string | null
  custom_place_address?: string | null
  custom_place_city?: string | null
  custom_place_lat?: number | null
  custom_place_lng?: number | null
  accepts_cash?: boolean
  host_payment_method_ids?: string[]
  hidden_by_platform?: boolean
  hidden_reason?: string | null
  hidden_at?: string | null
  title: string
  court_id?: string | null
  /** Every court reserved for this session (multi-court open play). court_id is the first one. */
  court_ids?: string[]
  courts?: Court[]
  start_at: string
  end_at: string
  capacity: number
  fee: number
  platform_fee_php?: number
  total_fee?: number
  skill_level: SkillLevel
  skill_levels?: OpenPlaySkillLevelOption[]
  skill_level_other?: string | null
  status: OpenPlayStatus
  notes?: string | null
  is_published?: boolean
  signup_deadline?: string | null
  eligibility?: EventEligibility
  waitlist_offer_minutes?: number
  signup_open?: boolean
  created_by?: string | null
  created_at: string
  court?: Court
  signups?: OpenPlaySignup[]
  registrations?: OpenPlayRegistration[]
  my_registration?: OpenPlayRegistration | null
  seats_taken?: number
  confirmed_seats?: number
  occupied_seats?: number
  spots_left?: number
  waitlist_count?: number
  pending_payment_count?: number
  series_id?: string | null
  checked_in_count?: number
  walk_in_count?: number
  can_confirm_payments?: boolean
  /** Paid registrations flagged for a manual refund after the session was cancelled. */
  manual_refund_count?: number
  cancelled_at?: string | null
  cancel_reason?: string | null
}

/** A venue court with whether it is free for a proposed open play time range. */
export interface OpenPlayAvailableCourt extends Court {
  is_available: boolean
}

export interface AddOpenPlayWalkInInput {
  open_play_id: string
  member_id?: string | null
  guest_name?: string | null
  payment_method: DoorPaymentMethod
  amount?: number | null
  allow_over_capacity?: boolean
}

export interface CreateOpenPlaySeriesInput extends SaveOpenPlayInput {
  repeat_weeks: number
}

export interface CreateOpenPlaySeriesResult {
  series_id: string
  created_count: number
  session_ids: string[]
}

export interface OpenPlayManager {
  club_id?: string | null
  open_play_id: string
  user_id: string
  full_name: string
  nickname?: string | null
  photo_path?: string | null
  photo_url?: string | null
  can_confirm_payments: boolean
  created_at: string
}

export interface OpenPlayMessage {
  id: string
  open_play_id: string
  sender_user_id: string | null
  is_mine?: boolean
  sender_name: string
  sender_photo_path?: string | null
  sender_photo_url?: string | null
  is_host: boolean
  body: string
  is_announcement: boolean
  is_pinned: boolean
  is_deleted: boolean
  created_at: string
}

export interface OpenPlayChatSnapshot {
  can_moderate: boolean
  messages: OpenPlayMessage[]
}

export type RallyMode = 'fair_rotation' | 'king_of_the_court'
export type RallyScoringTarget = number

export const RALLY_MIN_TARGET_POINTS = 1
export const RALLY_MAX_TARGET_POINTS = 50
export const RALLY_PRESET_TARGETS = [11, 15, 21] as const
export const RALLY_MAX_COURT_COUNT = 24

export interface RallySession {
  id: string
  club_id?: string | null
  open_play_id: string
  mode: RallyMode
  team_size: 1 | 2
  scoring_mode?: LiveScoringMode
  scoring_target: RallyScoringTarget
  win_by_two?: boolean
  kotc_streak_cap: number
  skill_balanced: boolean
  court_count?: number
  court_ids: string[]
  status: 'setup' | 'live' | 'completed'
  counts_for_rating: boolean
  started_at: string
  ended_at?: string | null
}

export interface RallyPlayer {
  id: string
  rally_session_id: string
  registration_id?: string | null
  member_id?: string | null
  user_id?: string | null
  display_name: string
  public_display_name: string
  photo_path?: string | null
  photo_url?: string | null
  /** Null on the public board. */
  skill_rating: number | null
  is_active: boolean
  games_played: number
  wins: number
  losses: number
  points_for: number
  points_against: number
  score_diff: number
  point_ratio?: number | null
  win_streak: number
  last_played_round: number
}

export type RallyLivePointAction = 'rally_a' | 'rally_b' | 'point_a' | 'point_b' | 'switch_serve'

export interface StartRallyLiveInput {
  scoring_mode?: LiveScoringMode
  win_by_two?: boolean
  serving_side?: MatchSide
}

export interface RallyMatch {
  id: string
  rally_session_id: string
  round_number: number
  court_id?: string | null
  court_name: string
  status: 'playing' | 'completed' | 'voided'
  team_a_player_ids: string[]
  team_b_player_ids: string[]
  score_a?: number | null
  score_b?: number | null
  winner_side?: 'a' | 'b' | null
  started_at: string
  completed_at?: string | null
  live_scoring_mode?: LiveScoringMode
  live_win_by_two?: boolean
  live_score_a?: number
  live_score_b?: number
  live_serving_side?: MatchSide
  live_server_number?: 1 | 2
  live_history_count?: number
  live_started_at?: string | null
  live_updated_at?: string | null
  target_points?: number
  team_size?: 1 | 2
  ended_early?: boolean
}

export interface RallyCourtOption {
  id: string
  name: string
  status: string
}

export interface RallySnapshot {
  club: PublicClub
  open_play_id: string
  open_play_title: string
  is_player_hosted?: boolean
  start_at: string
  end_at: string
  session: RallySession | null
  open_play_court_ids?: string[]
  available_courts: RallyCourtOption[]
  players: RallyPlayer[]
  matches: RallyMatch[]
}

export interface RallyConfigInput {
  mode: RallyMode
  team_size: 1 | 2
  scoring_mode?: LiveScoringMode
  scoring_target: RallyScoringTarget
  win_by_two?: boolean
  kotc_streak_cap: number
  skill_balanced: boolean
  counts_for_rating: boolean
  court_count?: number
  court_ids: string[]
}

export interface CreateRallyMatchDraft {
  round_number?: number
  court_id?: string | null
  court_name: string
  team_a_player_ids: string[]
  team_b_player_ids: string[]
}

export interface PlayerSeasonRating {
  user_id: string
  season_key: string
  rating: number
  games_played: number
  wins: number
  losses: number
  is_rated: boolean
  current_win_streak: number
  best_win_streak: number
  weekly_play_streak: number
  best_weekly_streak: number
  last_played_week?: string | null
  updated_at: string
}

export interface PlayerBadge {
  badge_code: string
  label: string
  description: string
  earned_at: string
}

export interface PlayerRecentMatch {
  match_id: string
  club_name: string
  event_title: string
  score_a: number | null
  score_b: number | null
  won: boolean
  played_at: string
}

export interface PlayerStatsSnapshot {
  current_season: PlayerSeasonRating | null
  past_seasons: PlayerSeasonRating[]
  badges: PlayerBadge[]
  recent_matches: PlayerRecentMatch[]
}

export interface PublicPlayerProfile {
  user_id: string
  display_name: string
  photo_path?: string | null
  photo_url?: string | null
  is_anonymous: boolean
  self_skill_level?: SelfSkillLevel | null
  skill_rating_label?: string | null
  bio?: string | null
  show_rating_publicly: boolean
  show_match_history_publicly: boolean
  stats: PlayerStatsSnapshot
}

export interface UpdatePlayerProfileInput {
  self_skill_level?: SelfSkillLevel | null
  skill_rating_label?: string | null
  bio?: string | null
  show_rating_publicly: boolean
  show_match_history_publicly: boolean
}

export interface PublicOpenPlayVenue {
  id: string
  name: string
  address?: string | null
  city?: string | null
  latitude?: number | null
  longitude?: number | null
}

export interface PublicOpenPlayRosterPlayer {
  id: string
  display_name: string
  photo_path?: string | null
  photo_url?: string | null
  is_anonymous: boolean
  joined_at: string
}

export interface PublicOpenPlayListing {
  club: PublicClub & { logo_path?: string | null }
  venue: PublicOpenPlayVenue | null
  session: OpenPlaySession
  roster_preview: PublicOpenPlayRosterPlayer[]
  is_player_hosted?: boolean
  host_display_name?: string | null
}

export interface PublicOpenPlayFilter {
  city?: string | null
  skill_level?: string | null
  skill_levels?: OpenPlaySkillLevelOption[]
  date_from?: string | null
  date_to?: string | null
  max_fee?: number | null
  open_only?: boolean
  club_slug?: string | null
  limit?: number
}

export interface PublicOpenPlayDetail {
  club: PublicClub
  venue: PublicOpenPlayVenue | null
  session: OpenPlaySession
  my_registration: OpenPlayRegistration | null
  payment_methods: CheckoutPaymentMethod[]
  roster?: PublicOpenPlayRosterPlayer[]
  public_waitlist?: PublicOpenPlayRosterPlayer[]
  can_manage?: boolean
  is_host_owner?: boolean
  host_display_name?: string | null
  is_player_hosted?: boolean
  accepts_cash?: boolean
  hidden_by_platform?: boolean
  hidden_reason?: string | null
  registrations?: OpenPlayRegistration[]
}

export interface SaveOpenPlayInput {
  id?: string | null
  club_id?: string
  venue_id?: string | null
  court_id?: string | null
  /** Multi-court selection. When present it wins over court_id; an empty array means open floor. */
  court_ids?: string[] | null
  title: string
  start_at: string
  end_at: string
  capacity: number
  fee: number
  skill_level: SkillLevel
  skill_levels?: OpenPlaySkillLevelOption[]
  skill_level_other?: string | null
  notes?: string | null
  is_published?: boolean
  signup_deadline?: string | null
  eligibility?: EventEligibility
  platform_fee_php?: number
  waitlist_offer_minutes?: number
  created_by?: string
}

const SKILL_OPTION_ORDER: OpenPlaySkillLevelOption[] = ['beginner', 'novice', 'intermediate', 'advanced', 'other']
const SKILL_OPTION_LABELS: Record<OpenPlaySkillLevelOption, string> = {
  beginner: 'Beginners',
  novice: 'Novice',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
  other: 'Others',
}

/** Resolves an Open Play session's multi-select skill levels, falling back to legacy skill_level. */
export function resolveOpenPlaySkillLevels(
  session: Pick<OpenPlaySession, 'skill_level' | 'skill_levels'>,
): OpenPlaySkillLevelOption[] {
  if (Array.isArray(session.skill_levels)) {
    const valid = new Set(session.skill_levels.filter((x): x is OpenPlaySkillLevelOption => SKILL_OPTION_ORDER.includes(x)))
    return SKILL_OPTION_ORDER.filter((opt) => valid.has(opt))
  }
  if (session.skill_level === 'beginner' || session.skill_level === 'intermediate' || session.skill_level === 'advanced') {
    return [session.skill_level]
  }
  return []
}

/** Maps multi-select levels back to the legacy Postgres enum column. */
export function legacySkillLevelFromSelections(levels: readonly OpenPlaySkillLevelOption[]): SkillLevel {
  if (levels.length === 1 && (levels[0] === 'beginner' || levels[0] === 'intermediate' || levels[0] === 'advanced')) {
    return levels[0]
  }
  return 'all'
}

/** Formats an Open Play session's skill levels cleanly (e.g. "Beginners · Novice · DUPR 3.0+"). */
export function formatOpenPlaySkillLevels(
  session: Pick<OpenPlaySession, 'skill_level' | 'skill_levels' | 'skill_level_other'>,
): string {
  const resolved = resolveOpenPlaySkillLevels(session)
  if (resolved.length === 0) return 'All levels'
  const otherText = (session.skill_level_other ?? '').trim()
  return resolved
    .map((lvl) => (lvl === 'other' && otherText ? otherText : SKILL_OPTION_LABELS[lvl]))
    .join(' · ')
}

/** Checks whether an Open Play session matches the selected directory filter. */
export function openPlayMatchesSkillFilter(
  session: Pick<OpenPlaySession, 'skill_level' | 'skill_levels'>,
  filter: string,
): boolean {
  if (!filter) return true
  const resolved = resolveOpenPlaySkillLevels(session)
  if (filter === 'all') return resolved.length === 0
  return resolved.includes(filter as OpenPlaySkillLevelOption)
}

export interface PendingEventPayment {
  kind: 'open_play' | 'tournament'
  registration_id: string
  event_id: string
  event_title: string
  venue_id?: string | null
  starts_at?: string | null
  member_name: string
  member_code: string
  fee_amount: number
  platform_fee_php: number
  payment_reference: string | null
  payment_proof_path?: string | null
  payment_proof_url?: string | null
  payment_submitted_at: string | null
  confirm_by: string | null
}

export interface OpenPlaySignup {
  id: string
  club_id?: string
  venue_id?: string
  open_play_id: string
  member_id: string
  status: OpenPlaySignupStatus
  created_at: string
  member?: Member
}

export interface ScheduleBlock {
  id: string
  kind: 'session' | 'booking' | 'open_play'
  court_id?: string | null
  venue_id?: string | null
  venue_name?: string
  court_name: string
  title: string
  subtitle?: string
  start_at: string
  end_at: string
  status: string
  amount?: number
}

export interface Reminder {
  id: string
  club_id?: string
  venue_id?: string | null
  user_id: string
  kind: ReminderKind
  title: string
  body: string
  fire_at: string
  sent_at?: string | null
  booking_id?: string | null
  open_play_id?: string | null
}

export type MatchFormat = 'doubles' | 'singles'
export type LeaderboardFormatFilter = 'all' | MatchFormat
export type LeaderboardPeriod = 'month' | 'all'
export type MatchSide = 'a' | 'b'

/** Safe display identity for a player on the club leaderboard or match card (no contact or billing fields). */
export interface LeaderboardPlayerSummary {
  member_id: string
  entry_id?: string
  guest_name?: string | null
  is_guest?: boolean
  is_active?: boolean
  full_name: string
  nickname?: string | null
  photo_path?: string | null
  photo_url?: string | null
}

/** One ranked player row computed from completed matches in scope. */
export interface LeaderboardEntry extends LeaderboardPlayerSummary {
  rank: number
  points: number
  wins: number
  losses: number
  games_played: number
  win_pct: number
  points_for?: number
  points_against?: number
  score_diff: number
  point_ratio?: number | null
  streak: number
}

/**
 * Computes points ratio = points_for / points_against, rounded to 2 decimal places.
 * Returns null when no points have been allowed yet (0/0 unplayed or shutout).
 */
export function computePointRatio(pointsFor: number, pointsAgainst: number): number | null {
  const pf = Number.isFinite(pointsFor) ? pointsFor : 0
  const pa = Number.isFinite(pointsAgainst) ? pointsAgainst : 0
  if (pa <= 0) return null
  return Math.round((pf / pa) * 100) / 100
}

/**
 * Numeric tie-break key for sorting by points ratio DESC:
 * shutout (points_for > 0, points_against = 0) ranks above finite ratios; 0/0 ranks last.
 */
export function pointRatioSortKey(pointsFor: number, pointsAgainst: number): number {
  const pf = Number.isFinite(pointsFor) ? pointsFor : 0
  const pa = Number.isFinite(pointsAgainst) ? pointsAgainst : 0
  if (pa > 0) return pf / pa
  return pf > 0 ? Number.POSITIVE_INFINITY : -1
}

/**
 * Plain-English display of points ratio: 2 decimals (e.g. "7.33"),
 * "Perfect" for a shutout (points scored with 0 allowed), or "—" for 0–0.
 */
export function formatPointRatio(pointsFor: number, pointsAgainst: number, precomputed?: number | null): string {
  const pf = Number.isFinite(pointsFor) ? pointsFor : 0
  const pa = Number.isFinite(pointsAgainst) ? pointsAgainst : 0
  if (pa > 0) {
    const value = typeof precomputed === 'number' && Number.isFinite(precomputed) ? precomputed : pf / pa
    return value.toFixed(2)
  }
  if (pf > 0) return 'Perfect'
  return '—'
}

/** One recorded club match (completed or voided). */
export interface ClubMatch {
  id: string
  club_id: string
  venue_id?: string | null
  venue_name?: string | null
  court_id?: string | null
  court_name?: string | null
  tournament_id?: string | null
  tournament_title?: string | null
  format: MatchFormat
  winner_side: MatchSide
  score_a?: number | null
  score_b?: number | null
  notes?: string | null
  status: 'completed' | 'voided'
  void_reason?: string | null
  played_at: string
  created_at: string
  team_a: LeaderboardPlayerSummary[]
  team_b: LeaderboardPlayerSummary[]
}

/** Public or signed-in club leaderboard response. */
export interface ClubLeaderboardSnapshot {
  club: PublicClub | null
  period: LeaderboardPeriod
  format: LeaderboardFormatFilter
  entries: LeaderboardEntry[]
  recent_matches: ClubMatch[]
  total_players: number
  total_matches: number
  my_member_id?: string | null
  my_entry?: LeaderboardEntry | null
  can_score?: boolean
}

export interface RecordMatchInput {
  format: MatchFormat
  team_a: string[]
  team_b: string[]
  winner_side: MatchSide
  score_a?: number | null
  score_b?: number | null
  venue_id?: string | null
  court_id?: string | null
  notes?: string | null
}

/** A club staff member who can be designated by an admin to record match results. */
export interface LeaderboardScorerStaff {
  user_id: string
  full_name: string
  email: string
  can_score: boolean
}

// ---- Phase 2+: Club tournaments & multi-division events ----

export type TournamentFormat =
  | 'single_elimination'
  | 'double_elimination'
  | 'round_robin'
  | 'pools_knockout'
  | 'swiss'
  | 'random_queue'
  | 'king_of_the_court'
export type TournamentTeamMode = 'fixed' | 'random_pairs'
export type TournamentMatchFormat = 'single_game' | 'best_of_3'
export type TournamentMatchStage =
  | 'main'
  | 'pool'
  | 'winners'
  | 'losers'
  | 'grand_finals'
  | 'grand_finals_reset'
  | 'third_place'
  | 'round_robin'
  | 'swiss'
  | 'queue'
  | 'kotc'
export type TournamentStatus = 'setup' | 'live' | 'completed' | 'cancelled'
export type TournamentMatchStatus = 'pending' | 'ready' | 'playing' | 'completed' | 'bye' | 'voided'
export type TournamentFeeMode = 'free' | 'per_player' | 'per_team'
export type TournamentRegistrationStatus =
  | 'pending_partner'
  | 'pending_payment'
  | 'awaiting_confirmation'
  | 'confirmed'
  | 'waitlisted'
  | 'offered'
  | 'rejected'
  | 'expired'
  | 'cancelled'
export type TournamentRegistrationMode = 'solo' | 'create_invite' | 'partner_code' | 'free_agent'
export type TournamentRegistrationDecision = 'confirm' | 'promote' | 'reject'
export type LiveScoringMode = 'rally' | 'side_out'
export type LiveTargetPoints = 11 | 15 | 21
export type LivePointAction = 'rally_a' | 'rally_b' | 'point_a' | 'point_b' | 'switch_serve' | 'end_set'

/** Official pickleball score announcement with serving team's score first (e.g. "1–0–2"). */
export function formatPickleballScoreCall(
  scoreA: number,
  scoreB: number,
  servingSide: MatchSide,
  serverNumber: 1 | 2,
  includeServerNumber: boolean,
): string {
  const servingScore = servingSide === 'b' ? scoreB : scoreA
  const receivingScore = servingSide === 'b' ? scoreA : scoreB
  return includeServerNumber
    ? `${servingScore}–${receivingScore}–${serverNumber}`
    : `${servingScore}–${receivingScore}`
}

export interface TournamentRegistration {
  id: string
  club_id: string
  tournament_id: string
  member_id: string
  member_name: string
  member_code: string
  partner_member_id?: string | null
  partner_name?: string | null
  partner_code?: string | null
  team_name?: string | null
  is_free_agent: boolean
  invite_code?: string | null
  status: TournamentRegistrationStatus
  fee_amount: number
  platform_fee_php?: number
  hold_expires_at?: string | null
  offer_expires_at?: string | null
  confirm_by?: string | null
  payment_method_id?: string | null
  payment_reference?: string | null
  payment_proof_path?: string | null
  payment_proof_url?: string | null
  payment_submitted_at?: string | null
  confirmed_at?: string | null
  decision_reason?: string | null
  transaction_id?: string | null
  waitlist_position?: number | null
  created_at: string
  updated_at?: string
}

export interface MyTournamentRegistration extends TournamentRegistration {
  club_slug: string
  club_name: string
  tournament_title: string
  division_label?: string | null
  event_id?: string | null
  event_title?: string | null
  tournament_status: TournamentStatus
  scheduled_at?: string | null
}

export interface TournamentSetScore {
  a: number
  b: number
}

export interface TournamentEntry {
  entry_id: string
  member_id: string | null
  guest_name?: string | null
  is_guest: boolean
  is_active: boolean
  seed_order?: number
  full_name: string
  nickname?: string | null
  photo_path?: string | null
  photo_url?: string | null
}

/** Staff assignment row returned for club admins managing per-tournament scorers. */
export interface TournamentScorerStaff {
  user_id: string
  full_name: string
  email: string
  is_club_scorer: boolean
  can_score: boolean
}

export interface TournamentTeam {
  id: string
  seed: number
  name: string
  pool_label?: string | null
  is_withdrawn?: boolean
  entry_ids?: string[]
  players: LeaderboardPlayerSummary[]
}

export interface TournamentMatch {
  id: string
  tournament_id: string
  round_number: number
  match_order: number
  round_label: string
  stage?: TournamentMatchStage
  pool_label?: string | null
  court_id?: string | null
  court_name?: string | null
  team_a_id?: string | null
  team_b_id?: string | null
  team_a_name?: string | null
  team_b_name?: string | null
  team_a_seed?: number | null
  team_b_seed?: number | null
  team_a_players: LeaderboardPlayerSummary[]
  team_b_players: LeaderboardPlayerSummary[]
  status: TournamentMatchStatus
  winner_side?: MatchSide | null
  score_a?: number | null
  score_b?: number | null
  set_scores?: TournamentSetScore[] | null
  is_walkover?: boolean
  match_meta?: Record<string, unknown>
  next_match_id?: string | null
  next_match_side?: MatchSide | null
  loser_next_match_id?: string | null
  loser_next_match_side?: MatchSide | null
  club_match_id?: string | null
  completed_at?: string | null
  created_at: string
  live_scoring_mode?: LiveScoringMode
  live_target_points?: LiveTargetPoints
  live_win_by_two?: boolean
  live_score_a?: number
  live_score_b?: number
  live_set_number?: number
  live_sets_a?: number
  live_sets_b?: number
  live_completed_sets?: TournamentSetScore[]
  live_serving_side?: MatchSide
  live_server_number?: 1 | 2
  live_history_count?: number
  live_started_at?: string | null
  live_updated_at?: string | null
  is_featured_on_tv?: boolean
}

export interface TournamentTeamStanding {
  rank: number
  team_id: string
  seed: number
  name: string
  pool_label?: string | null
  is_withdrawn: boolean
  wins: number
  losses: number
  byes: number
  games_played: number
  win_pct: number
  points_for: number
  points_against: number
  score_diff: number
  point_ratio?: number | null
  points: number
  players: TournamentEntry[]
}

export interface TournamentPoolStandings {
  pool_label: string
  standings: TournamentTeamStanding[]
}

export interface TournamentSummary {
  id: string
  club_id: string
  event_id?: string | null
  division_label?: string | null
  division_order?: number
  venue_id?: string | null
  venue_name?: string | null
  title: string
  format: TournamentFormat
  team_size: 1 | 2
  team_mode?: TournamentTeamMode
  match_format?: TournamentMatchFormat
  pool_count?: number | null
  qualifiers_per_pool?: number | null
  has_third_place?: boolean
  swiss_rounds?: number | null
  kotc_win_streak_cap?: number | null
  is_published?: boolean
  eligibility?: EventEligibility
  platform_fee_php?: number
  waitlist_offer_minutes?: number
  registration_open?: boolean
  registration_opens_at?: string | null
  registration_closes_at?: string | null
  max_entries?: number | null
  entry_fee_php?: number
  fee_mode?: TournamentFeeMode
  waitlist_enabled?: boolean
  allow_free_agents?: boolean
  confirmed_slots?: number
  occupied_slots?: number
  spots_left?: number | null
  waitlist_count?: number
  pending_payment_count?: number
  free_agent_count?: number
  status: TournamentStatus
  counts_for_leaderboard: boolean
  scheduled_at?: string | null
  notes?: string | null
  started_at?: string | null
  completed_at?: string | null
  created_at: string
  player_count: number
  team_count: number
  active_matches: number
  completed_matches: number
  total_matches: number
  champion_label?: string | null
}

export interface TournamentEventSummary {
  id: string
  club_id: string
  venue_id?: string | null
  venue_name?: string | null
  title: string
  scheduled_at?: string | null
  notes?: string | null
  status: TournamentStatus
  created_at: string
  updated_at?: string
  division_count: number
  total_players: number
  divisions?: TournamentSummary[]
}

/** The club a tournament is played at, as the cross-club Tournaments page shows it. */
export interface PublicTournamentClub {
  slug: string
  name: string
  city?: string | null
}

/** A tournament on the public Tournaments page: the club summary plus where it is played. */
export interface PublicTournamentSummary extends TournamentSummary {
  club: PublicTournamentClub
}

export interface PublicTournamentEventSummary extends TournamentEventSummary {
  club: PublicTournamentClub
}

export interface TournamentEventDetail {
  club: PublicClub | null
  event: TournamentEventSummary
  divisions: TournamentSummary[]
  can_manage?: boolean
}

/** Which tournaments the public Tournaments page asks for; null means all of them. */
export type PublicTournamentFilter = 'live' | 'setup' | 'completed' | null

export interface TournamentDetail {
  club: PublicClub | null
  event?: TournamentEventSummary | null
  tournament: TournamentSummary
  players: LeaderboardPlayerSummary[]
  entries?: TournamentEntry[]
  teams: TournamentTeam[]
  matches: TournamentMatch[]
  standings: LeaderboardEntry[]
  team_standings?: TournamentTeamStanding[]
  pool_standings?: TournamentPoolStandings[]
  scorers?: TournamentScorerStaff[]
  my_member_id?: string | null
  my_registration?: TournamentRegistration | null
  payment_methods?: CheckoutPaymentMethod[]
  registrations?: TournamentRegistration[]
  can_score?: boolean
  can_manage?: boolean
}

export interface CreateTournamentInput {
  title: string
  format: TournamentFormat
  team_size: 1 | 2
  venue_id?: string | null
  counts_for_leaderboard?: boolean
  scheduled_at?: string | null
  notes?: string | null
  player_ids?: string[]
  team_mode?: TournamentTeamMode
  match_format?: TournamentMatchFormat
  pool_count?: number | null
  qualifiers_per_pool?: number | null
  has_third_place?: boolean
  swiss_rounds?: number | null
  kotc_win_streak_cap?: number | null
}

export interface CreateTournamentEventDivisionInput {
  division_label: string
  format: TournamentFormat
  team_size: 1 | 2
  team_mode?: TournamentTeamMode
  match_format?: TournamentMatchFormat
  counts_for_leaderboard?: boolean
  pool_count?: number | null
  qualifiers_per_pool?: number | null
  has_third_place?: boolean
  swiss_rounds?: number | null
  kotc_win_streak_cap?: number | null
  notes?: string | null
  registration_open?: boolean
  registration_opens_at?: string | null
  registration_closes_at?: string | null
  max_entries?: number | null
  entry_fee_php?: number
  fee_mode?: TournamentFeeMode
  waitlist_enabled?: boolean
  allow_free_agents?: boolean
  is_published?: boolean
  eligibility?: EventEligibility
  platform_fee_php?: number
  waitlist_offer_minutes?: number
}

export interface UpdateTournamentShareSettingsInput {
  tournament_id: string
  is_published: boolean
  eligibility: EventEligibility
  platform_fee_php: number
  waitlist_offer_minutes: number
}

export interface UpdateTournamentRegistrationSettingsInput {
  tournament_id: string
  registration_open: boolean
  registration_opens_at?: string | null
  registration_closes_at?: string | null
  max_entries?: number | null
  entry_fee_php?: number
  fee_mode?: TournamentFeeMode
  waitlist_enabled?: boolean
  allow_free_agents?: boolean
  is_published?: boolean
  eligibility?: EventEligibility
  platform_fee_php?: number
  waitlist_offer_minutes?: number
}

export interface RegisterForTournamentInput {
  tournament_id: string
  mode?: TournamentRegistrationMode
  partner_member_code?: string | null
  team_name?: string | null
}

export interface TournamentRegistrationResult {
  registration: TournamentRegistration
  tournament: TournamentSummary
}

export interface TournamentRegistrationDecisionResult {
  registration: TournamentRegistration
  detail: TournamentDetail
}

export interface CreateTournamentEventInput {
  title: string
  venue_id?: string | null
  scheduled_at?: string | null
  notes?: string | null
  divisions: CreateTournamentEventDivisionInput[]
}

export interface UpdateTournamentEventInput {
  event_id: string
  title: string
  venue_id?: string | null
  scheduled_at?: string | null
  notes?: string | null
}

export interface AddEventDivisionInput extends CreateTournamentEventDivisionInput {
  event_id: string
}

export interface UpsertTournamentTeamInput {
  tournament_id: string
  entry_1_id: string
  entry_2_id?: string | null
  team_name?: string | null
  team_id?: string | null
}

export interface SubstituteTournamentPlayerInput {
  tournament_id: string
  team_id: string
  old_entry_id: string
  new_member_id?: string | null
  new_guest_name?: string | null
}

export interface ScoreTournamentMatchInput {
  tournament_id: string
  match_id: string
  winner_side: MatchSide
  score_a?: number | null
  score_b?: number | null
  set_scores?: TournamentSetScore[] | null
  court_id?: string | null
  is_walkover?: boolean
}

export interface StartLiveMatchInput {
  tournament_id: string
  match_id: string
  scoring_mode?: LiveScoringMode
  target_points?: LiveTargetPoints
  win_by_two?: boolean
  serving_side?: MatchSide
  court_id?: string | null
}

export interface PublicLiveScoreboardMatch {
  id: string
  tournament_id: string
  tournament_title: string
  division_label?: string | null
  event_id?: string | null
  event_title?: string | null
  format: TournamentFormat
  team_size: 1 | 2
  match_format?: TournamentMatchFormat
  round_label: string
  stage?: TournamentMatchStage
  pool_label?: string | null
  court_id?: string | null
  court_name?: string | null
  venue_id?: string | null
  venue_name?: string | null
  team_a_name?: string | null
  team_b_name?: string | null
  team_a_seed?: number | null
  team_b_seed?: number | null
  team_a_players: LeaderboardPlayerSummary[]
  team_b_players: LeaderboardPlayerSummary[]
  status: TournamentMatchStatus
  winner_side?: MatchSide | null
  score_a?: number | null
  score_b?: number | null
  set_scores?: TournamentSetScore[] | null
  is_walkover?: boolean
  completed_at?: string | null
  live_scoring_mode: LiveScoringMode
  live_target_points: LiveTargetPoints
  live_win_by_two: boolean
  live_score_a: number
  live_score_b: number
  live_set_number: number
  live_sets_a: number
  live_sets_b: number
  live_completed_sets: TournamentSetScore[]
  live_serving_side: MatchSide
  live_server_number: 1 | 2
  live_history_count: number
  live_started_at?: string | null
  live_updated_at?: string | null
  is_featured_on_tv: boolean
}

export interface PublicClubLiveScoreboard {
  club: PublicClub
  updated_at: string
  featured_match: PublicLiveScoreboardMatch | null
  live_matches: PublicLiveScoreboardMatch[]
  up_next: PublicLiveScoreboardMatch[]
  recent_results: PublicLiveScoreboardMatch[]
}

export function qrPayload(memberCode: string, token: string) {
  return `RP1|${memberCode}|${token}`
}

export function parseQrPayload(raw: string): { member_code: string; token: string } | null {
  const t = raw.trim()
  const parts = t.split('|')
  if (parts.length === 3 && parts[0] === 'RP1') {
    return { member_code: parts[1], token: parts[2] }
  }
  // A typed code: BR- for codes made since 2026-11-24, RP- for older ones (both stay valid).
  if (/^(BR|RP)-[0-9A-Z]+/i.test(t)) return { member_code: t.toUpperCase(), token: '' }
  return null
}

/** Plain English for mixed-age UI */
export function friendlyStatus(status: string): string {
  const map: Record<string, string> = {
    active: 'Active',
    expired: 'Expired — renew',
    pending: 'Pending',
    suspended: 'On hold',
    confirmed: 'Confirmed',
    pending_payment: 'Waiting for payment',
    cancelled: 'Cancelled',
    completed: 'Done',
    no_show: 'No-show',
    scheduled: 'Reserved',
    playing: 'Playing now',
    open: 'Open',
    full: 'Full',
    joined: "You're in",
    waitlist: 'On waitlist',
    available: 'Free',
    occupied: 'In use',
    maintenance: 'Closed for maintenance',
    basic: 'Basic',
    standard: 'Standard',
    premium: 'Premium',
  }
  return map[status] ?? status.replace(/_/g, ' ')
}

/**
 * Courts can be booked around the clock (Philippine time). A booking ends by
 * midnight: the server's booking functions require start + hours <= 24.
 */
export const CLUB_OPEN_HOUR = 0
export const CLUB_CLOSE_HOUR = 24

export function peso(n: number) {
  return `Php\u00a0${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * Every club and venue is in the Philippines, so the app shows and books times in
 * Philippine time whatever the phone's own timezone. Asia/Manila is UTC+8 all year
 * (no daylight saving), which keeps the arithmetic below exact.
 */
export const APP_TIME_ZONE = 'Asia/Manila'
const APP_UTC_OFFSET_HOURS = 8

export function fmtDate(iso: string) {
  const d = new Date(iso)
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: APP_TIME_ZONE })
}

export function fmtTime(iso: string) {
  const d = new Date(iso)
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: APP_TIME_ZONE })
}

export function fmtDateTime(iso: string) {
  return `${fmtDate(iso)} · ${fmtTime(iso)}`
}

/** Only repeat the date when a lesson runs into the next Philippine day. */
export function fmtDateTimeRange(start: string, end: string) {
  const endLabel = fmtDate(start) === fmtDate(end) ? fmtTime(end) : fmtDateTime(end)
  return `${fmtDateTime(start)} – ${endLabel}`
}

/** "6:00 AM" for hour 6; hour 0 and hour 24 are both midnight ("12:00 AM"). */
export function hourLabel(h: number) {
  const hour = ((h % 24) + 24) % 24
  const twelve = hour % 12 === 0 ? 12 : hour % 12
  return `${twelve}:00 ${hour < 12 ? 'AM' : 'PM'}`
}

/**
 * One hour of a court's day. A booked hour reads "Booked" even once it has started,
 * so every hour of a booking shows as taken.
 */
export function timeSlot(startHour: number, state: { booked: boolean; outOfService: boolean; passed: boolean }): TimeSlot {
  const blocked: SlotBlock | undefined = state.booked
    ? 'booked'
    : state.outOfService
      ? 'out_of_service'
      : state.passed
        ? 'passed'
        : undefined
  return blocked
    ? { startHour, label: hourLabel(startHour), available: false, blocked }
    : { startHour, label: hourLabel(startHour), available: true }
}

/** "Open 24 hours", or "Open 6:00 AM to 10:00 PM" for a venue with set hours. */
export function openingHoursLabel(openHour: number, closeHour: number) {
  return openHour === 0 && closeHour === 24 ? 'Open 24 hours' : `Open ${hourLabel(openHour)} to ${hourLabel(closeHour)}`
}

/** The hours a venue takes bookings (a booking ends by its closing hour); without a venue, all day. */
export function venueHours(venue: Pick<Venue, 'open_hour' | 'close_hour'> | null | undefined) {
  return { open: venue?.open_hour ?? CLUB_OPEN_HOUR, close: venue?.close_hour ?? CLUB_CLOSE_HOUR }
}

/** The hour of day (0–23) of an instant, in Philippine time. */
export function appHour(iso: string) {
  return (new Date(iso).getUTCHours() + APP_UTC_OFFSET_HOURS) % 24
}

/** The calendar date (YYYY-MM-DD) of an instant, in Philippine time. */
export function ymdLocal(d: Date) {
  const shifted = new Date(d.getTime() + APP_UTC_OFFSET_HOURS * 3600000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const day = String(shifted.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** A booking range that starts at `startHour` Philippine time on `dateYmd`. */
export function localRangeISO(dateYmd: string, startHour: number, hours: number) {
  const [y, m, d] = dateYmd.split('-').map(Number)
  const start = new Date(Date.UTC(y, m - 1, d, startHour - APP_UTC_OFFSET_HOURS, 0, 0, 0))
  const end = new Date(start.getTime() + hours * 3600000)
  return { start_at: start.toISOString(), end_at: end.toISOString() }
}

// ---- Platform fee weekly bills (migration 20261211090000) ----

/** Unpaid, a payment reference waiting for Brinely, Paid (week closed), or closed with nothing owed. */
export type PlatformFeeBillStatus = 'unpaid' | 'payment_sent' | 'paid' | 'waived'
export type PlatformFeePaymentStatus = 'pending' | 'approved' | 'rejected' | 'voided'

/** One club's weekly platform fee bill (Monday to Sunday, Philippine time, due the Saturday after). */
export interface PlatformFeeBill {
  id: string
  week_start: string
  week_end: string
  due_on: string
  amount: number
  booking_count: number
  status: PlatformFeeBillStatus
  is_closed: boolean
  closed_at: string | null
  close_reason: string | null
  is_overdue: boolean
  payment_id: string | null
  payment_status: PlatformFeePaymentStatus | null
  payment_reference: string | null
  payment_submitted_at: string | null
  payment_decision_reason: string | null
}

/** A bill as the superadmin sees it, with its club. */
export interface PlatformFeeBillRow extends PlatformFeeBill {
  club_id: string
  club_name: string
  payment_note: string | null
}

/** This week so far: not billed until the week ends. */
export interface PlatformFeeWeek {
  week_start: string
  week_end: string
  due_on: string
  amount: number
  booking_count: number
}

/** Where clubs pay Brinely. Empty until the client gives the account and QR. */
export interface PlatformFeePayTo {
  pay_to_method: string | null
  pay_to_name: string | null
  pay_to_account: string | null
  qr_image_url: string | null
  instructions: string | null
  updated_at: string | null
}

export type PlatformFeePayToInput = Omit<PlatformFeePayTo, 'updated_at'>

export type FeePictureType = 'image/png' | 'image/jpeg' | 'image/webp'

/** A platform fee QR or payment screenshot: plain base64 text, without a data: prefix. */
export interface FeePicture {
  mime_type: FeePictureType
  image_base64: string
}

/** Brinely's uploaded payment QR. */
export interface PlatformFeeQr extends FeePicture {
  id: string
  updated_at: string
}

/** The club admins' own reminder: Monday (1) to Saturday (6), an hour in Philippine time, and a note. */
export interface PlatformFeeReminder {
  weekday: number
  hour: number
  note: string | null
}

export const PLATFORM_FEE_STATUS_LABEL: Record<PlatformFeeBillStatus, string> = {
  unpaid: 'Unpaid',
  payment_sent: 'Payment sent',
  paid: 'Paid',
  waived: 'Closed, nothing owed',
}

export const WEEKDAY_LABEL = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** "Nov 30 to Dec 6, 2026" for a bill's week (dates are Philippine calendar days). */
export function feeWeekLabel(weekStart: string, weekEnd: string) {
  const fmt = (ymd: string, withYear: boolean) => {
    const [y, m, d] = ymd.split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-PH', {
      month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC',
    })
  }
  return `${fmt(weekStart, false)} to ${fmt(weekEnd, true)}`
}

/** "Sat, Dec 12" for a due date. */
export function feeDueLabel(dueOn: string) {
  const [y, m, d] = dueOn.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/*
 * Club admins (their club) and the Brinely superadmin (any club) manage bookings:
 * 20261211100000_club_confirm_72h_admin_bookings.sql (club_manage_* functions).
 */

/** A court the club can book, with its location's hours. */
export interface ManageCourtOption {
  venue_id: string
  venue_name: string
  timezone: string
  open_hour: number
  close_hour: number
  court_id: string
  court_name: string
  court_status: CourtStatus
  hourly_rate: number
  member_rate: number | null
}

/** A member found by name or code, without contact details. */
export interface ManageMemberOption {
  member_id: string
  full_name: string
  member_code: string
  status: MemberStatus
}

/** One of the club's bookings, as the manage screen lists it. */
export interface ManagedBooking {
  id: string
  venue_id: string
  venue_name: string
  court_id: string
  court_name: string
  member_id: string
  member_name: string | null
  start_at: string
  end_at: string
  hours: number
  amount: number
  service_fee: number
  status: BookingStatus
  payment_reference: string | null
  payment_submitted_at: string | null
  confirm_by: string | null
  hold_expires_at: string | null
  checked_in: boolean
  created_at: string
}

/** A booking for a customer who called in. */
export interface ManualBookingInput {
  club_id: string
  court_id: string
  member_id: string
  /** YYYY-MM-DD, the location's day. */
  date: string
  start_hour: number
  hours: number
  mark_paid: boolean
  note?: string | null
}

/** What a managed booking is waiting for, in the club's words. */
export function managedBookingState(b: Pick<ManagedBooking, 'status' | 'payment_submitted_at' | 'confirm_by' | 'hold_expires_at'>, now = Date.now()) {
  if (b.status === 'pending_payment') {
    if (b.payment_submitted_at) {
      return b.confirm_by && new Date(b.confirm_by).getTime() <= now ? 'overdue' : 'payment_sent'
    }
    if (b.hold_expires_at) return new Date(b.hold_expires_at).getTime() <= now ? 'lapsed' : 'player_paying'
    return 'unpaid'
  }
  return b.status
}

export const MANAGED_STATE_LABEL: Record<string, string> = {
  overdue: 'Payment sent · overdue for the club',
  payment_sent: 'Payment sent · waiting for the club',
  player_paying: 'Held while the player pays',
  lapsed: 'Time to pay ran out',
  unpaid: 'Not paid yet',
  confirmed: 'Booked',
  cancelled: 'Cancelled',
  completed: 'Completed',
  no_show: 'No show',
}
