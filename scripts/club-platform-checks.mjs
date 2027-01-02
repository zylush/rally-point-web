// Pure rules for the club platform release package and its rehearsal.
// No filesystem, CLI, network or database access.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'

// What hosted staging recorded on 2026-09-26 and re-checked read-only on 2026-10-17:
// the September chain without tenant enforcement, with the reservation-write pause.
export const stagingMigrations = Object.freeze([
  '001_rally_point.sql', '002_bookings.sql', '003_open_play_qr.sql', '004_member_signup.sql',
  '20260803125450_authorization_boundary.sql', '20260805094557_auth_rate_limits.sql',
  '20260921090000_tenant_ready.sql', '20260921110828_tenant_backfill.sql',
  '20260922011918_tenant_table_grant_repair.sql', '20260922163027_booking_rpc_alias_repair.sql',
  '20260922163830_booking_cancellation_command.sql', '20260922164128_rls_member_lookup_repair.sql',
  '20260923053440_member_privacy_repair.sql', '20260925174111_reservation_write_pause.sql',
])

// Applied to staging one at a time, in this order. The support-inquiry pair is
// included because support sessions read public.support_inquiries.
export const packageMigrations = Object.freeze([
  '20260921111105_tenant_enforcement.sql',
  '20260927105500_support_inquiries.sql',
  '20260928170000_support_inquiry_replies.sql',
  '20261017090000_club_context.sql',
  '20261017090100_platform_control.sql',
  '20261017090200_club_membership.sql',
  '20261017090300_support_sessions.sql',
])

export const sqlSuites = Object.freeze([
  'auth_rate_limits.test.sql', 'authorization_boundary.test.sql', 'club_context.test.sql',
  'club_membership.test.sql', 'commission_ledger.test.sql', 'null_role_guards.test.sql',
  'platform_control.test.sql', 'same_club_privacy.test.sql', 'staff_assignment_reads.test.sql',
  'staff_roster_coexistence.test.sql', 'support_inquiries.test.sql', 'support_sessions.test.sql',
  'tenant_boundary.test.sql', 'tenant_table_grants.test.sql',
])

export const preflightChecks = Object.freeze([
  'ledger_is_staging_baseline', 'tenant_enforcement_not_applied', 'reservation_writes_paused',
  'support_inquiries_not_applied', 'club_platform_not_applied', 'default_club_active',
  'auth_users_readable', 'no_leftover_isolation_fixture', 'auth_users_insertable',
  'pgtap_available', 'club_count',
])

export const postflightChecks = Object.freeze([
  'ledger_has_every_migration', 'tenant_enforcement_applied', 'reservation_writes_still_paused',
  'platform_tables_have_row_security', 'platform_tables_closed_to_client_writes',
  'private_platform_tables_unreadable', 'club_terms_signed_in_read_only',
  'platform_functions_signed_in_only', 'private_platform_helpers_hidden', 'public_club_lookup_open',
  'club_context_open_to_boards', 'every_club_has_an_account', 'commission_triggers_enabled',
  'support_inquiries_present', 'default_club_active', 'platform_superadmins', 'club_count',
])

export const advisorChecks = Object.freeze([
  'ledger_has_advisor_fix', 'foreign_keys_indexed', 'btree_gist_outside_public', 'policies_read_caller_once',
  'venues_single_select_policy', 'row_security_tables_have_policies', 'only_schedule_board_is_definer_view',
  'view_functions_signed_in_only', 'reservation_writes_still_paused', 'platform_tables_closed',
])

export const advisorFollowupChecks = Object.freeze([
  'ledger_has_followup', 'foreign_keys_indexed_in_order', 'no_definer_views', 'schedule_board_reads_board_function',
  'schedule_board_open_to_boards', 'board_schema_holds_only_the_schedule', 'view_readers_can_run_view_functions',
  'private_schema_closed_to_anon', 'reservation_writes_still_paused', 'platform_tables_closed',
])

export const courtMarketplaceChecks = Object.freeze([
  'ledger_has_court_marketplace', 'reservation_writes_still_paused', 'court_and_join_functions_signed_in_only',
  'club_directory_open_to_visitors', 'new_functions_pin_search_path', 'court_member_rate', 'player_membership_pair',
  'venue_locations', 'venues_open_all_day', 'philippine_time_only', 'listed_clubs',
])

export const courtPhotosChecks = Object.freeze([
  'ledger_has_court_photos', 'reservation_writes_still_paused', 'photo_records_admin_read_only',
  'photo_bucket_public_and_limited', 'photo_files_admins_only', 'photo_functions_signed_in_only',
  'club_pages_open_to_visitors', 'path_helpers_private', 'new_functions_pin_search_path',
  'photo_foreign_keys_indexed', 'photo_counts',
])

export const clubProfileChecks = Object.freeze([
  'ledger_has_club_profile', 'reservation_writes_still_paused', 'profile_tables_closed', 'club_media_admins_only',
  'profile_functions_signed_in_only', 'public_profile_open_to_visitors', 'profile_helpers_private',
  'new_functions_pin_search_path', 'profile_foreign_keys_indexed', 'profile_counts',
])

export const ownerOnboardingChecks = Object.freeze([
  'ledger_has_owner_onboarding', 'reservation_writes_still_paused', 'owner_tables_closed', 'owner_request_open_to_visitors',
  'owner_functions_signed_in_only', 'signup_trigger_unchanged', 'new_functions_pin_search_path', 'owner_foreign_keys_indexed',
  'owner_counts',
])

export const memberGcashCheckoutChecks = Object.freeze([
  'ledger_has_member_gcash_checkout', 'reservation_writes_still_paused', 'checkout_functions_signed_in_only',
  'checkout_helpers_private', 'new_functions_pin_search_path', 'booking_payment_columns',
  'payment_reference_unique_per_club', 'schedule_board_still_shared', 'checkout_counts',
])

export const memberCodesBookingLengthChecks = Object.freeze([
  'ledger_has_codes_and_length', 'reservation_writes_still_paused', 'member_codes_use_br_prefix',
  'code_functions_unchanged_settings', 'booking_hours_any_length', 'hold_takes_any_length',
  'hold_function_signed_in_only', 'codes_and_length_counts',
])

export const rentACoachChecks = Object.freeze([
  'ledger_has_rent_a_coach', 'reservation_writes_still_paused', 'coach_tables_closed', 'coach_functions_signed_in_only',
  'coach_functions_pin_search_path', 'coach_foreign_keys_indexed', 'coach_counts',
])

export const memberAccountChecks = Object.freeze([
  'ledger_has_member_account', 'reservation_writes_still_paused', 'profile_columns_read_only',
  'member_photo_bucket_public_and_limited', 'member_photo_files_own_folder_only', 'request_table_closed',
  'account_functions_signed_in_only', 'account_helpers_private', 'new_functions_pin_search_path',
  'one_pending_request_per_club', 'request_foreign_keys_indexed', 'membership_charges_earn_no_commission',
  'member_account_counts',
])

export const dashboardAnalyticsChecks = Object.freeze([
  'ledger_has_dashboard_analytics', 'reservation_writes_still_paused', 'analytics_functions_signed_in_only',
  'analytics_functions_pin_search_path', 'analytics_functions_read_only', 'analytics_function_count',
])

export const leaderboardTournamentsChecks = Object.freeze([
  'ledger_has_leaderboard_tournaments', 'reservation_writes_still_paused', 'new_tables_closed',
  'public_reads_open_to_visitors', 'other_functions_signed_in_only', 'helpers_private',
  'new_functions_pin_search_path', 'new_foreign_keys_indexed', 'leaderboard_tournament_counts',
])

export const tournamentFixesChecks = Object.freeze([
  'ledger_has_tournament_fixes', 'reservation_writes_still_paused', 'undo_function_signed_in_only',
  'tournament_helpers_private', 'changed_functions_pin_search_path', 'tournament_triggers_enabled',
  'tournaments_within_limits', 'tournament_fix_counts',
])

export const coachesCourtTypesChecks = Object.freeze([
  'ledger_has_coaches_court_types', 'reservation_writes_still_paused', 'court_type_column_checked',
  'court_type_setter_signed_in_only', 'public_reads_open_to_visitors', 'changed_functions_pin_search_path',
  'court_type_counts',
])

export const flatBookingFeeChecks = Object.freeze([
  'ledger_has_flat_booking_fee', 'reservation_writes_still_paused', 'booking_fee_columns_checked',
  'percentage_retired', 'fee_functions_signed_in_only', 'changed_functions_pin_search_path',
  'fee_trigger_covers_court_time_only', 'rate_setters_take_no_percentage', 'booking_fee_counts',
])

export const securityFixesChecks = Object.freeze([
  'ledger_has_security_fixes', 'reservation_writes_still_paused', 'changed_functions_keep_settings',
  'changed_functions_signed_in_only', 'login_hook_for_auth_only', 'new_helpers_private', 'hold_window_and_payment_cap',
  'locked_login_stays_locked', 'club_admins_confirmed_not_platform', 'coach_requests_capped', 'member_notes_admins_only',
  'walkin_entries_checked', 'inquiry_insert_guard_enabled', 'coach_side_active_coach_only',
  'coach_requests_without_player_email', 'suspended_members_cannot_pay',
  'negative_walkin_charges', 'inquiries_inserted_answered', 'platform_accounts_with_club_roles', 'rows_over_new_limits',
])

export const bookingFeeBreakdownChecks = Object.freeze([
  'ledger_has_booking_fee_breakdown', 'reservation_writes_still_paused', 'service_fee_columns_checked',
  'transactions_writes_closed', 'booking_fee_defaults', 'fee_lookup_public_read_only', 'changed_functions_keep_settings',
  'checkout_adds_and_carries_fee', 'ledger_uses_quoted_fee', 'hold_security_checks_kept',
  'service_fee_counts', 'holds_quoted_before_the_fee',
])

export const deskBillsLogosChecks = Object.freeze([
  'ledger_has_desk_bills_logos', 'reservation_writes_still_paused', 'public_functions_keep_settings',
  'public_functions_open_to_the_right_callers', 'private_helpers_closed', 'new_tables_closed', 'new_foreign_keys_indexed',
  'desk_functions_check_club_and_hours', 'bills_checked_by_role', 'booking_management_checked_by_role',
  'payment_checks_kept', 'logos_checked_by_club', 'first_billed_week_is_a_monday',
  'release_counts', 'lapsed_holds_not_swept',
])

export const deskResumeChecks = Object.freeze([
  'ledger_has_desk_resume', 'desk_functions_open_to_signed_in_only', 'desk_functions_definer_owner_search_path',
  'desk_functions_check_club_and_role', 'other_five_functions_still_paused', 'paused_tables_closed_to_api_writes',
])

export const platformFeeWeeklyBillsChecks = Object.freeze([
  'ledger_has_platform_fee_weekly_bills', 'fee_tables_have_row_security', 'fee_tables_written_only_by_functions',
  'fee_functions_signed_in_only', 'email_queue_service_role_only', 'billing_run_private',
  'reservation_tables_still_paused', 'one_settings_row', 'pay_to_qr_set', 'bill_count',
])

export const clubConfirm72hChecks = Object.freeze([
  'ledger_has_club_confirm_72h', 'submit_payment_gives_72_hours', 'lapse_sweep_only_unpaid_holds',
  'manage_functions_signed_in_only', 'manage_helpers_private', 'reservation_tables_still_paused',
  'paused_functions_still_paused', 'payments_waiting',
])

export const clubLogosChecks = Object.freeze([
  'ledger_has_club_logos', 'bucket_public_1mb_images_only', 'table_closed_to_the_api',
  'storage_policies_insert_select_delete_only', 'logo_functions_signed_in_only', 'public_logo_list_readable',
  'logo_helpers_private', 'reservation_tables_still_paused', 'paused_functions_still_paused', 'logos_saved',
])

export const lapsedHoldsChecks = Object.freeze([
  'ledger_has_lapsed_holds_fix', 'reservation_writes_still_paused', 'changed_functions_keep_settings',
  'role_check_before_the_sweep', 'sweep_only_unpaid_holds_and_private', 'lapsed_holds_waiting',
])

export const featuredClubsChecks = Object.freeze([
  'ledger_has_featured_clubs', 'reservation_writes_still_paused', 'featured_table_closed', 'at_most_six_places',
  'functions_keep_settings', 'only_the_superadmin_changes_them', 'featured_foreign_keys_indexed', 'featured_count',
])

export const tournamentEventsChecks = Object.freeze([
  'ledger_has_tournament_events', 'reservation_writes_still_paused', 'new_tables_closed',
  'tournament_foreign_keys_indexed', 'functions_keep_settings', 'staff_never_decide_their_own_entry',
  'partner_code_needs_acceptance', 'payment_reference_used_once', 'superadmin_sees_no_staff_email',
  'superadmin_writes_audited', 'open_play_releases_lapsed_holds', 'payload_hides_voided_matches',
  'live_scoring_guards', 'late_confirmations_keep_the_draw', 'roster_and_open_play_columns', 'tournament_counts',
])

export const analyticsAddonsEventsChecks = Object.freeze([
  'ledger_has_analytics_addons_events', 'reservation_writes_still_paused', 'registrations_table_closed',
  'booking_addons_read_only', 'new_foreign_keys_indexed', 'functions_keep_settings', 'one_version_of_each_function',
  'outsiders_cannot_decide_payments', 'staff_decide_at_their_location', 'session_times_checked',
  'open_play_reads_real_columns', 'drafts_hidden_from_visitors', 'waitlist_decisions_work',
  'old_unpaid_entries_hold_no_place', 'addon_stock_guarded', 'payments_record_the_breakdown', 'existing_rows',
])

export const platformFeeQrAndProofChecks = Object.freeze([
  'ledger_has_platform_fee_qr_and_proof', 'picture_tables_closed', 'functions_keep_settings', 'picture_helpers_private',
  'functions_check_role_and_club', 'one_live_payment_per_reference', 'one_current_qr', 'pictures_cannot_change',
  'picture_size_and_type_checked', 'picture_foreign_keys_indexed', 'uploaded_qr_replaces_link',
  'reservation_tables_still_paused', 'picture_counts',
])

export const openPlayUpgradesChecks = Object.freeze([
  'ledger_has_open_play_upgrades', 'reservation_writes_still_paused', 'new_tables_closed', 'new_foreign_keys_indexed',
  'functions_keep_settings', 'one_version_of_each_function', 'session_work_needs_authority',
  'series_and_managers_admin_only', 'managers_stay_in_their_session', 'chat_for_participants',
  'receipts_checked_and_kept', 'public_reads_keep_privacy', 'registration_rules', 'existing_rows',
])

export const openPlayRankingChecks = Object.freeze([
  'ledger_has_open_play_ranking', 'reservation_writes_still_paused', 'new_columns_and_rules', 'live_scores_closed',
  'functions_keep_settings', 'one_version_of_each_function', 'live_scoring_needs_authority', 'cancel_and_delete_admin_only',
  'several_levels_saved_and_shown', 'one_ranking_order', 'public_reads_keep_privacy', 'levels_match_old_column',
  'existing_rows',
])

export const openPlayCourtsChecks = Object.freeze([
  'ledger_has_open_play_courts', 'reservation_writes_still_paused', 'session_courts_table_closed', 'new_columns_and_rules',
  'functions_keep_settings', 'expected_function_versions', 'every_court_reserved_and_shown', 'every_court_released',
  'refunds_flagged', 'access_checked', 'old_sessions_have_their_court', 'existing_rows',
])

export const isolationCheckCount = 55

const same = (actual, expected, message) => assert.ok(isDeepStrictEqual(actual, expected), message)

/** The two replay orders: staging's ledger then the package, and plain timestamp order. */
export function clubPlatformOrders(names) {
  assert.ok(Array.isArray(names), 'Migration inventory missing')
  same([...names].sort(), [...stagingMigrations, ...packageMigrations].sort(), 'Unreviewed or missing migration')
  return {
    stage: [...stagingMigrations, ...packageMigrations],
    clean: [...names].sort(),
  }
}

export function verifySuiteInventory(names) {
  assert.ok(Array.isArray(names), 'SQL suite inventory missing')
  same([...names].sort(), [...sqlSuites], 'SQL suite inventory changed; review required')
}

/**
 * Checks preflight, postflight or advisor rows: the names must match exactly and
 * every required row must pass, except names listed in `ignore` (a later release
 * that legitimately changes them). Information rows are returned, never judged.
 */
export function evaluateChecks(rows, kind, { ignore = [] } = {}) {
  const kinds = { preflight: preflightChecks, postflight: postflightChecks, advisor: advisorChecks,
    advisorFollowup: advisorFollowupChecks, courtMarketplace: courtMarketplaceChecks, courtPhotos: courtPhotosChecks,
    clubProfile: clubProfileChecks, ownerOnboarding: ownerOnboardingChecks, memberGcashCheckout: memberGcashCheckoutChecks,
    memberCodesBookingLength: memberCodesBookingLengthChecks,
    rentACoach: rentACoachChecks,
    memberAccount: memberAccountChecks, dashboardAnalytics: dashboardAnalyticsChecks,
    leaderboardTournaments: leaderboardTournamentsChecks, tournamentFixes: tournamentFixesChecks,
    coachesCourtTypes: coachesCourtTypesChecks, flatBookingFee: flatBookingFeeChecks, securityFixes: securityFixesChecks,
    bookingFeeBreakdown: bookingFeeBreakdownChecks, deskBillsLogos: deskBillsLogosChecks,
    deskResume: deskResumeChecks, platformFeeWeeklyBills: platformFeeWeeklyBillsChecks,
    clubConfirm72h: clubConfirm72hChecks, clubLogos: clubLogosChecks,
    lapsedHolds: lapsedHoldsChecks, featuredClubs: featuredClubsChecks, tournamentEvents: tournamentEventsChecks,
    analyticsAddonsEvents: analyticsAddonsEventsChecks, platformFeeQrAndProof: platformFeeQrAndProofChecks,
    openPlayUpgrades: openPlayUpgradesChecks, openPlayRanking: openPlayRankingChecks, openPlayCourts: openPlayCourtsChecks }
  const expected = Object.hasOwn(kinds, kind) ? kinds[kind] : null
  assert.ok(expected, 'Unknown check kind')
  assert.ok(ignore.every(name => expected.includes(name)), `${kind}: unknown check in ignore list`)
  assert.ok(Array.isArray(rows), `${kind}: rows missing`)
  same(rows.map(row => row.check_name), [...expected], `${kind}: check list changed; review required`)
  for (const row of rows) {
    assert.equal(typeof row.required, 'boolean', `${kind}: ${row.check_name} has no required flag`)
    assert.equal(typeof row.ok, 'boolean', `${kind}: ${row.check_name} has no result`)
  }
  const failed = rows.filter(row => row.required && !row.ok && !ignore.includes(row.check_name)).map(row => row.check_name)
  assert.deepEqual(failed, [], `${kind} failed: ${failed.join(', ')}`)
  return {
    kind,
    passed: rows.filter(row => row.required && !ignore.includes(row.check_name)).length,
    ignored: [...ignore],
    information: Object.fromEntries(rows.filter(row => !row.required)
      .map(row => [row.check_name, { ok: row.ok, detail: row.detail }])),
  }
}

/**
 * Reads pgTAP output from psql. psql also prints the values of set_config()
 * calls, so non-TAP lines are ignored, but any failure, skip or bail-out fails.
 */
export function parseTapOutput(text, name, expectedPlan) {
  assert.equal(typeof text, 'string', `${name}: TAP output missing`)
  const lines = text.split(/\r?\n/).map(line => line.trimEnd())
  const bad = lines.find(line => /^not ok\b/.test(line) || /^Bail out!/.test(line) || /^# Looks like/.test(line)
    || (/^ok \d+/.test(line) && /#\s*(?:SKIP|TODO)\b/i.test(line)))
  assert.equal(bad, undefined, `${name}: ${bad}`)
  const plans = lines.filter(line => /^1\.\.\d+$/.test(line))
  assert.equal(plans.length, 1, `${name}: missing or duplicate TAP plan`)
  const planned = Number(plans[0].slice(3))
  assert.ok(planned > 0, `${name}: empty TAP plan`)
  if (expectedPlan !== undefined) assert.equal(planned, expectedPlan, `${name}: TAP plan changed`)
  const numbers = lines.filter(line => /^ok \d+(?:\s|$)/.test(line)).map(line => Number(line.match(/^ok (\d+)/)[1]))
  same(numbers, Array.from({ length: planned }, (_, index) => index + 1), `${name}: incomplete or out-of-order TAP`)
  return { name, planned, passed: numbers.length }
}

/** What an approved staging run must do. Planning data only; nothing here can execute. */
export function clubPlatformRunPlan() {
  return {
    kind: 'club-platform-staging-plan-v1',
    stagingExecutable: false,
    transportIncluded: false,
    target: { name: 'Rally-Point-Database', ref: 'iclrvvsiwypxlwrwgqia' },
    requiresBeforeAnyWrite: [
      'owner approval of this manifest SHA-256 and a run window',
      'a fresh, verified backup of the target',
      'confirmed target ref and no other connected clients',
      'club_platform_preflight.sql with every required row ok',
    ],
    steps: [
      'run checks/club_platform_preflight.sql read-only; stop unless every required row is ok',
      'capture checks/schema_fingerprint.sql, restore_catalog_snapshot.sql and tenant_grant_snapshot.sql',
      'apply each package migration alone, in packageOrder, with its supabase_migrations ledger row',
      'stop at the first error; no retry without review',
      'run checks/club_platform_postflight.sql read-only; stop unless every required row is ok',
      'run checks/reservation_write_pause_readonly.sql; all 66 rows must show violation = false',
      'capture the fingerprint again and compare it with the rehearsed post-package fingerprint',
      'run checks/two_club_isolation.sql in its single rolled-back transaction (needs auth.users INSERT for the migration role)',
      'record the evidence; production stays at one club',
    ],
    packageOrder: [...packageMigrations],
    rollback: 'No down migrations exist. A failed step stops the run; recovery is a reviewed forward fix or a restore from the fresh backup.',
    notIncluded: ['reservation RPC resume', 'payment provider', 'production', 'app publication'],
    knownEffects: [
      'invalidates the frozen reservation-rpc-resume-20260926-r1 package, which pins the 15-migration inventory',
      'new clubs can be set up but cannot take reservations while the pause holds',
    ],
  }
}
