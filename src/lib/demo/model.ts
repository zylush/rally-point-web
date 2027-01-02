import type { DemoFeeBill, DemoFeePayment, DemoFeeProof, DemoFeeReminder } from './platformFees'
import type { PlatformFeePayTo, PlatformFeeQr } from '../../types'
import type { Booking, CheckIn, Club, ClubAccount, ClubAddon, ClubCoach, CoachBookingRequest, CoachBookingSlot, CoachRequestMessage, ClubGalleryPhoto, ClubPaymentMethod, ClubProfileFields, ClubStaffRole, Court, CourtSession, EventEligibility, LiveScoringMode, LiveTargetPoints, MatchFormat, MatchSide, Member, MembershipRequestStatus, MembershipType, Notification, OpenPlayManager, OpenPlayMessage, OpenPlayRegistration, OpenPlaySession, OpenPlaySignup, OwnerCallRequest, PlayerBadge, PlayerSeasonRating, Profile, RallyMatch, RallyPlayer, RallySession, Reminder, StaffVenueGrant, SupportInquiry, TournamentFeeMode, TournamentFormat, TournamentMatchFormat, TournamentMatchStage, TournamentMatchStatus, TournamentRegistrationStatus, TournamentSetScore, TournamentStatus, TournamentTeamMode, Transaction, Venue, WalkIn } from '../../types'

/** Platform role, granted by trusted provisioning only. */
export interface DemoPlatformRole {
  user_id: string
  role: 'superadmin'
}

/** Commission line as stored; the club name is added when it is read. */
export interface DemoCommission {
  id: string
  club_id: string
  venue_id: string | null
  transaction_id: string
  gross_amount: number
  commission_rate: number
  /** The flat booking fee in force when the line was recorded. */
  booking_fee: number
  commission_amount: number
  club_net_amount: number
  verification_status: 'unverified' | 'verified'
  created_at: string
}

export interface DemoAuditEntry {
  id: string
  actor_id: string | null
  action: string
  club_id: string | null
  details: Record<string, unknown>
  created_at: string
}

/** A court photo (court_id set) or a location cover (court_id null); mirrors public.court_photos. */
export interface DemoPhoto {
  id: string
  club_id: string
  venue_id: string
  court_id: string | null
  /** The photo itself, as a data link. */
  url: string
  position: number
  created_at: string
}

/** One club's business profile, as stored; mirrors public.club_profiles. */
export interface DemoClubProfile extends ClubProfileFields {
  club_id: string
  updated_at: string
}

/** A superadmin's support session, as stored; mirrors platform_support_sessions. */
export interface DemoSupportSession {
  id: string
  club_id: string
  actor_id: string
  reason: string
  started_at: string
  expires_at: string
  ended_at: string | null
}

export interface DemoDB {
  clubs: Club[]
  clubAccounts: ClubAccount[]
  /** Trusted staff and admin assignments per club. Authority never comes from profiles.role. */
  clubRoles: ClubStaffRole[]
  platformRoles: DemoPlatformRole[]
  auditLog: DemoAuditEntry[]
  venues: Venue[]
  staffVenueGrants: StaffVenueGrant[]
  commissions: DemoCommission[]
  profiles: Profile[]
  members: Member[]
  courts: Court[]
  sessions: CourtSession[]
  bookings: Booking[]
  openPlays: OpenPlaySession[]
  openPlaySignups: OpenPlaySignup[]
  /** Optional so browser data saved before open play share links existed still loads. */
  openPlayRegistrations?: OpenPlayRegistration[]
  openPlaySeries?: Array<{ id: string; club_id: string; title: string; session_count: number; created_at: string }>
  openPlayManagers?: OpenPlayManager[]
  openPlayMessages?: Array<OpenPlayMessage & { club_id: string; deleted_at?: string | null }>
  rallySessions?: RallySession[]
  rallyPlayers?: RallyPlayer[]
  rallyMatches?: DemoRallyMatch[]
  playerSeasonRatings?: PlayerSeasonRating[]
  playerBadges?: Array<PlayerBadge & { user_id: string }>
  reminders: Reminder[]
  checkins: CheckIn[]
  transactions: Transaction[]
  notifications: Notification[]
  inquiries: SupportInquiry[]
  walkins: WalkIn[]
  /** Optional so browser data saved before support sessions existed still loads. */
  supportSessions?: DemoSupportSession[]
  /** Optional so browser data saved before court photos existed still loads. */
  photos?: DemoPhoto[]
  /** Each club's logo as a data link, by club id (mirrors the club_logos table). Optional so older browser data still loads. */
  clubLogos?: Record<string, string>
  /** Featured club ids in order (mirrors the featured_clubs table). Missing means the default club only, the starting point. */
  featuredClubs?: string[]
  /**
   * The club business profile (mirrors the club_business_profile tables). Optional so
   * older browser data still loads. Pictures are data links in photo_url, qr_url and url.
   */
  clubProfiles?: DemoClubProfile[]
  clubAddons?: ClubAddon[]
  clubCoaches?: ClubCoach[]
  /** Optional coach-booking records, for demo browser data created before this feature. */
  coachBookingSlots?: CoachBookingSlot[]
  coachBookingRequests?: CoachBookingRequest[]
  coachRequestMessages?: CoachRequestMessage[]
  clubPaymentMethods?: ClubPaymentMethod[]
  clubGallery?: ClubGalleryPhoto[]
  /** Court owners asking for a call (mirrors public.owner_call_requests). Optional so older browser data still loads. */
  ownerCallRequests?: DemoOwnerCallRequest[]
  /** Owner invites (mirrors public.club_owner_invites). Optional so older browser data still loads. */
  ownerInvites?: DemoOwnerInvite[]
  /** Membership requests (mirrors public.membership_requests). Optional so older browser data still loads. */
  membershipRequests?: DemoMembershipRequest[]
  /** Recorded singles/doubles matches (mirrors public.club_matches). Optional so older browser data still loads. */
  clubMatches?: DemoClubMatch[]
  /** Staff designated as match scorers (mirrors public.club_leaderboard_scorers). */
  leaderboardScorers?: DemoLeaderboardScorer[]
  /** Phase 2 tournaments, events, and live draws (mirrors public.club_tournament*). */
  clubTournamentEvents?: DemoTournamentEvent[]
  clubTournamentCategories?: DemoTournamentCategory[]
  clubTournamentAuditEvents?: DemoTournamentAuditEvent[]
  clubTournaments?: DemoTournament[]
  clubTournamentPlayers?: DemoTournamentPlayer[]
  clubTournamentEntries?: DemoTournamentEntry[]
  clubTournamentTeams?: DemoTournamentTeam[]
  clubTournamentMatches?: DemoTournamentMatch[]
  clubTournamentScorers?: DemoTournamentScorer[]
  clubTournamentRegistrations?: DemoTournamentRegistration[]
  /** Weekly platform fee bills (mirrors public.platform_fee_*). Optional so older browser data still loads. */
  feeBills?: DemoFeeBill[]
  feePayments?: DemoFeePayment[]
  feeReminders?: DemoFeeReminder[]
  feePayTo?: PlatformFeePayTo
  /** Missing shows the sample QR; null means the superadmin removed it. */
  feeQr?: PlatformFeeQr | null
  feeProofs?: DemoFeeProof[]
  sessionUserId: string | null
}

/** Internal undo snapshot for Open Play Rally live scoring. */
export interface DemoRallyLiveSnapshot {
  a: number
  b: number
  serving_side: MatchSide
  server_number: 1 | 2
}

/** A Rally match as stored in the demo store (strips live_history before returning to callers). */
export interface DemoRallyMatch extends RallyMatch {
  live_history?: DemoRallyLiveSnapshot[]
}

/** A recorded club match as stored in the demo store. */
export interface DemoClubMatch {
  id: string
  club_id: string
  venue_id: string | null
  court_id: string | null
  tournament_id: string | null
  format: MatchFormat
  team_a_ids: string[]
  team_b_ids: string[]
  winner_side: MatchSide
  score_a: number | null
  score_b: number | null
  notes: string | null
  status: 'completed' | 'voided'
  recorded_by: string | null
  voided_by: string | null
  voided_at: string | null
  void_reason: string | null
  played_at: string
  created_at: string
}

/** A staff member authorized to record club matches. */
export interface DemoLeaderboardScorer {
  club_id: string
  user_id: string
  granted_by: string | null
  created_at: string
}

/** A parent multi-division tournament event as stored in the demo store. */
export interface DemoTournamentEvent {
  id: string
  club_id: string
  venue_id: string | null
  title: string
  scheduled_at: string | null
  notes: string | null
  status: TournamentStatus
  created_by: string | null
  created_at: string
  updated_at: string
}

/** A club tournament, division, or queue mixer as stored in the demo store. */
export interface DemoTournamentCategory {
  id: string
  club_id: string
  event_id: string
  name: string
  description?: string | null
  sort_order: number
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface DemoTournamentAuditEvent {
  id: string
  club_id: string
  event_id: string | null
  tournament_id: string | null
  action: string
  reason: string | null
  actor_user_id: string | null
  metadata: Record<string, unknown>
  created_at: string
}

export interface DemoTournament {
  id: string
  club_id: string
  event_id?: string | null
  category_id?: string | null
  division_label?: string | null
  division_order?: number
  venue_id: string | null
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
  status: TournamentStatus
  counts_for_leaderboard: boolean
  scheduled_at: string | null
  notes: string | null
  created_by: string | null
  started_at: string | null
  completed_at: string | null
  created_at: string
}

export interface DemoTournamentPlayer {
  club_id: string
  tournament_id: string
  member_id: string
  seed_order: number
  created_at: string
}

export interface DemoTournamentEntry {
  id: string
  club_id: string
  tournament_id: string
  member_id: string | null
  guest_name: string | null
  seed_order: number
  is_active: boolean
  created_at: string
}

export interface DemoTournamentTeam {
  id: string
  club_id: string
  tournament_id: string
  seed: number
  name: string
  player_1_id: string | null
  player_2_id: string | null
  entry_1_id?: string | null
  entry_2_id?: string | null
  pool_label?: string | null
  is_withdrawn?: boolean
  created_at: string
}

export interface DemoLiveMatchSnapshot {
  a: number
  b: number
  set_number: number
  sets_a: number
  sets_b: number
  completed_sets: TournamentSetScore[]
  serving_side: MatchSide
  server_number: 1 | 2
}

export interface DemoTournamentMatch {
  id: string
  club_id: string
  tournament_id: string
  round_number: number
  match_order: number
  stage?: TournamentMatchStage
  pool_label?: string | null
  court_id: string | null
  team_a_id: string | null
  team_b_id: string | null
  team_a_player_ids: string[]
  team_b_player_ids: string[]
  team_a_entry_ids?: string[]
  team_b_entry_ids?: string[]
  status: TournamentMatchStatus
  winner_side: MatchSide | null
  score_a: number | null
  score_b: number | null
  set_scores?: TournamentSetScore[] | null
  is_walkover?: boolean
  match_meta?: Record<string, unknown>
  next_match_id: string | null
  next_match_side: MatchSide | null
  loser_next_match_id?: string | null
  loser_next_match_side?: MatchSide | null
  club_match_id: string | null
  recorded_by: string | null
  completed_at: string | null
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
  live_history?: DemoLiveMatchSnapshot[]
  live_started_at?: string | null
  live_updated_at?: string | null
  live_scorer_id?: string | null
  is_featured_on_tv?: boolean
}

export interface DemoTournamentScorer {
  club_id: string
  tournament_id: string
  user_id: string
  granted_by: string | null
  created_at: string
}

export interface DemoTournamentRegistration {
  id: string
  club_id: string
  tournament_id: string
  member_id: string
  partner_member_id: string | null
  invited_member_id?: string | null
  team_name: string | null
  is_free_agent: boolean
  invite_code: string | null
  status: TournamentRegistrationStatus
  fee_amount: number
  platform_fee_php?: number
  hold_expires_at?: string | null
  offer_expires_at?: string | null
  confirm_by?: string | null
  payment_method_id: string | null
  payment_reference: string | null
  payment_proof_path?: string | null
  payment_submitted_at: string | null
  confirmed_at: string | null
  confirmed_by: string | null
  decision_reason: string | null
  transaction_id: string | null
  waitlist_position: number | null
  created_at: string
  updated_at: string
}

/** A court owner's request, as stored; mirrors public.owner_call_requests. */
export interface DemoOwnerCallRequest extends Omit<OwnerCallRequest, 'handled_by_email'> {
  handled_by: string | null
}

/** A player's request to become a member of a club, as stored; mirrors public.membership_requests. */
export interface DemoMembershipRequest {
  id: string
  club_id: string
  user_id: string
  member_id: string
  status: MembershipRequestStatus
  /** The plan staff chose when approving. */
  membership_type: MembershipType | null
  /** The amount staff recorded as received when approving. */
  amount: number | null
  decline_reason: string | null
  requested_at: string
  decided_at: string | null
  decided_by: string | null
}

/** An owner invite, as stored; mirrors public.club_owner_invites. */
export interface DemoOwnerInvite {
  id: string
  club_id: string
  email: string
  invited_by: string | null
  created_at: string
  claimed_at: string | null
  claimed_by: string | null
  cancelled_at: string | null
}
