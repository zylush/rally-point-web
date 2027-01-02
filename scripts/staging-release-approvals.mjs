// Owner approvals for staging releases: release id -> the manifest SHA-256 the
// owner approved (run-staging-release-apply.mjs --verify-local prints it).
// null means not approved. This is the only release input the manifest does not
// pin, so it holds nothing but these values.
export const releaseApprovals = Object.freeze({
  // Owner, 2026-10-17, after the dry run passed: "Approve and apply". Applied the same day.
  'advisor-fixes-20261017': '323fad33293298bc12f7cd2bf2300502a17e13b3d981f965dc5c17a3574cb5d9',
  // Owner, 2026-10-17, after the second dry run passed: "Approve and apply".
  'advisor-followup-20261017': '611863752244ae494e21bf3fad63a97eee3d2b7cdc24fcd847436bb99f645ee0',
  // Owner, 2026-10-22: "do the staging release and publish the staging site". Recorded after the
  // dry run on a restored copy of staging passed (all checks, isolation 55/55, schema matches the build).
  'court-marketplace-20261022': '4e319844304d280c91fdda969c4e2c06285b0e4f4c3b80513ebe0d33f1c454d3',
  // Owner, 2026-10-23, after the dry run on a restored copy of staging passed (all checks,
  // isolation 55/55, schema matches the build): "approve and reply" (meaning approve and apply).
  'court-photos-20261023': 'eaa57596f08f0cbade1b094ce43b9cb1e61c9240db3756eec7bd86aa6e0a0dab',
  // Owner, 2026-11-16 (PH), after the capture, the r2 restore check and the dry run on a restored
  // copy of staging passed (all checks, isolation 55/55, schema matches the build): "yes".
  'club-profile-20261115': '2361081b6e4e958f4a7ff92e524d2b1f7051f9d8329f89092dbf6b257b1eb10f',
  // Owner, 2026-11-16 (PH), after the capture (r2), the restore check and the dry run on a restored
  // copy of staging passed (all checks, isolation 55/55, schema matches the build): "Approve and apply".
  'owner-onboarding-20261116': 'ae14186dfa94b95ef07df79e4a0f6c41b4de40ceeac2abc97af211d59a73cd41',
  // Owner, 2026-11-22 (PH): "approve", given while the capture ran, on the condition that the
  // capture, the restore check and the dry run on a restored copy of staging all pass. They did
  // (all checks, isolation 55/55, schema matches the build). It also lets members write bookings
  // through the five checkout functions.
  'member-gcash-checkout-20261122': '0646d001621961f753e7ed66350c702e4d07280d1a8f0b492ac4a26ebfa95b24',
  // Owner, 2026-11-24: "do the staging release for the migrations". Recorded after the capture
  // (staging-backup-20261124-r1), the restore check and the dry run on a restored copy of staging
  // passed (all checks, isolation 55/55).
  'member-codes-booking-length-20261124': '6eeb2efcafb9ac41a7a401656ec0557f1bc2a96bcf3eb116dc689ff1ab7233e2',
  // Owner, 2026-11-24: "yes do that" (fix the rent-a-coach migration and release it). Recorded after
  // the capture (staging-backup-20261124-r2), the restore check and the dry run on a restored copy of
  // staging passed (all checks, isolation 55/55, schema matches the build).
  'rent-a-coach-20261124': '38e6e692210d12f46e55ccf648a017c1cb76441fb1257f95aed0b58c4e4e7425',
  // Owner, 2026-11-25: "yes commit and open a pull req and merge, then do a staging release".
  // Recorded after the capture (staging-backup-20261125-member-account-r1), the restore check and
  // the dry run on a restored copy of staging passed (all checks, isolation 55/55, schema matches the build).
  'member-account-20261125': 'ff18291722b2374a391972cc04bb3a263378e5c77124a45cf735b5813cbd490a',
  // Owner, 2026-11-24: "yes, and yes on step 6" (step 6 of the dashboards plan: the server summary
  // functions and their staging release); 2026-11-25, after the capture (staging-backup-20261125-r2),
  // the restore check and the dry run on a restored copy of staging passed (all checks, isolation
  // 55/55): "Apply to staging".
  'dashboard-analytics-20261125': '7fd2ff1af880d7e33d0d34aac4757d6e899fc4ebfe440c95e31924b4c84788c8',
  // Owner, 2026-11-26: "yes" to preparing it (renumber, capture, restore check, dry run), then, after
  // the all-clubs tournaments migration was added and the capture (staging-backup-20261126-r1), the
  // restore check and dry run r2 on a restored copy of staging passed (all checks, isolation 55/55,
  // local build matches): "go ahead".
  'leaderboard-tournaments-20261126': '47ffbe474641bc6c22b40a089a59a500f4857e47eafa281dc7bcbedf7f11296e',
  // Owner, 2026-11-26: "go ahead" to fixing the review points (capture, restore check, dry run);
  // after the capture (staging-backup-20261126-fixes-r1), the restore check and the dry run on a
  // restored copy of staging passed (all checks, isolation 55/55, local build matches), chose
  // "Apply to staging".
  'tournament-fixes-20261126': '36fe1cb23863ddd78d7827a3a345abdbc7622d16d7d8146152590646828cc0b5',
  // Owner, 2026-11-26: indoor and outdoor courts (label, filters, counts; existing courts not set;
  // prices per court), released together with PR #33's public coaches migration. After the capture
  // (staging-backup-20261126-court-types-r1), the restore check and the dry run on a restored copy of
  // staging passed (all checks, isolation 55/55, local build matches), chose "Apply to staging".
  'coaches-court-types-20261126': '00b1ec38b08c54f1bcc115e7e9521c499804b952fdb1d99643d7fbaea10a4d26',
  // Owner, 2026-11-28: flat platform fee per booking ("prepare the staging release"); after the capture
  // (staging-backup-20261128-flat-fee-r1), the restore check and the dry run on a restored copy of
  // staging passed (all checks, isolation 55/55 with two_club_isolation_flat_fee.sql, local build
  // matches): "yes".
  'flat-booking-fee-20261128': '3057d14d64cd973f331b1648176054e5374c61b4c30adefcf1bf93db61f0a025',
  // Security review fixes. Owner, 2026-11-28, after the capture (staging-backup-20261128-security-r1),
  // the restore check and dry run r2 on a restored copy of staging passed (all checks, isolation 55/55
  // with two_club_isolation_confirmed.sql, local build matches 94a59f137a023599d4b82591222aaeae) and
  // this manifest was shown: "apply all to staging for now". Applied the same day (marker 94a59f13…).
  // Note: that manifest hashed scripts/club-platform-staging.mjs and security_fixes_postflight.sql with
  // CRLF line endings (a git stash during a test check rewrote them); the next commit put them back to
  // LF, so the repo bytes no longer hash to it. The staging evidence keeps the bytes that were applied,
  // and the nine migrations were LF and unchanged throughout.
  'security-fixes-20261128': 'b0af877f893a1dc18c3d173bd56c5b7ac2bdec9ead2395d0014d2af94ac32532',
  // PR #55 booking fee breakdown. Owner, 2026-12-04, after the capture
  // (staging-backup-20261204-fee-breakdown-r1), restore check r2 and dry run r2 on a restored copy of
  // staging passed (all checks, isolation 55/55 with two_club_isolation_service_fee.sql, local build
  // matches 124ab7191d928ae90f8fa663f9c43465) and this manifest was shown, also confirming the PHP 15
  // default fee for every club at 0: "yes apply, approve and right".
  'booking-fee-breakdown-20261204': '37bfaf882d1e4359ccd7fb6c78af6521de3b75b7d31672f00c70c8787f796e4d',
  // PRs #69, #72, #73 and #74 (desk, weekly bills, booking management, club logos). Owner, 2026-12-12,
  // after the capture (staging-backup-20261212-desk-r1), the restore check and the dry run on a restored
  // copy of staging passed (all checks, isolation 55/55, local build matches
  // bc6f584b25e7ea2791d8628bb06a720f) and this manifest was shown: "yes".
  'desk-bills-logos-20261212': 'f8787f6cb2ed02a5a725f1a885cf9f2386f0c0ab7952accb1eca605f3d6d6b7b',
  // Admin bookings release lapsed holds (one migration). Owner, 2026-12-12, after the capture
  // (staging-backup-20261212-lapsed-holds-r1), the restore check and the dry run on a restored copy of
  // staging passed (all checks, isolation 55/55, local build matches c5f7d40b695d791f5970949aafd06eb7)
  // and this manifest was shown: "yes".
  'lapsed-holds-20261212': '063289db7791dd33cf30c292cb846a5e7b9e1ef873c3258f28651e901cae00ad',
  // Featured clubs (one migration). Owner, 2026-12-12, after the capture
  // (staging-backup-20261212-featured-r1), the restore check and the dry run on a restored copy of
  // staging passed (all checks, isolation 55/55, local build matches 25ca389b11e2645a7283643f98d81ea0)
  // and this manifest was shown: "yes".
  'featured-clubs-20261212': '1ad27312197bcdfd0307f571e9fe5244f8f041046f83c02436c9883eddccf8f1',
  // PRs #94 to #97 (tournament events, registration, live scoring, superadmin management) with the
  // review fixes. Owner, 2026-12-18, after the capture (staging-backup-20261218-tournaments-r2), the
  // restore check and dry run r2 on a restored copy of staging passed (all checks, isolation 55/55,
  // local build matches 66ac107a5cd65ee51f4058d8d1cb6f35) and this manifest was shown, keeping the
  // superadmin tournament reads and the open-play writer: "yes".
  'tournament-events-20261218': '4405e268be39ccb65e7906cc48601b769b51de228b4177985ac555cbb6d61fb9',
  // PRs #99, #101, #105 and #108. Owner, 2026-12-24 PH: "yes", to applying this release and this exact manifest to
  // staging, after the capture, restore check and dry run passed. An earlier approved attempt (7d195a43...7702) stopped
  // on a DNS failure before reaching staging.
  'analytics-addons-events-20261223': 'cfc9d8bb9ef3e5badc15913e7f3e723f0a60e999cd45449e3e38b39f029f4bb9',
  // PR #106 (open play upgrades) with the review fixes. Owner, 2026-12-26, after the capture
  // (staging-backup-20261226-open-play-r1), the restore check and the dry run on a restored copy of staging passed
  // (all checks, isolation 55/55, local build matches d40ce1a631ece592c7d6a519cc35a77e) and this manifest was
  // shown: "approve".
  'open-play-upgrades-20261226': 'e14a4f047952a40c417890670daad2aedebee5c51f38b339e9d8ff608fd260dc',
  // PR #113 (ranking summary, live Rally scoring, cancel and delete, skill levels) with the review fixes. Owner,
  // 2026-12-27, after the capture (staging-backup-20261227-open-play-ranking-r1), the restore check and the dry run on
  // a restored copy of staging passed (all checks, isolation 55/55, local build matches
  // 493f139e37051a9fce618a2942c7b95c) and this manifest was shown: "approve, apply it to staging".
  'open-play-ranking-20261227': '3e1322e88b34ab062fcf3e814286b5365c61dddc32673a6011eb31242231b502',
  // The review fixes for PR #100 (open play on several courts, manual refund flags). Owner, 2027-01-02, after the
  // capture (staging-backup-20270102-open-play-court-fixes-r1), the restore check and the dry run on a restored copy of
  // staging passed (all checks, isolation 55/55, local build matches 4b5fdb57fb2ba3164386d8ad329c3172) and this
  // manifest was shown: "yes". The approval of the first package (e8d0f904...572c) was never used: PR #100's own
  // migration had reached staging directly, and the gate stopped that apply before it changed anything.
  'open-play-court-fixes-20270102': '92ea91c915cd8b027bf701d69dacb9645a32e6a210fb77471ceb7387d9a1d6ff',
})
