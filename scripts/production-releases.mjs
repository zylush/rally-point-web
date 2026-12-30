/**
 * The production releases and everything run-production-release.mjs plans before it connects. Nothing
 * here touches a database or reads a credential: it reads the repo and the staging release's evidence
 * folder, refuses anything that does not match, and returns the plan. Tests run it on temp folders.
 *
 * A production release mirrors the staging release it follows (run-staging-release-apply.mjs): the same
 * migrations in the same order, each the exact bytes staging applied, one transaction per migration with
 * its ledger row; then the postflights staging ran, from the copies it ran, judged against the failures
 * staging itself had.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const project = 'tuttbvwnlndcstmmxybb'

/**
 * Production releases: each follows a staging release whose evidence it reuses.
 *   migration      one migration; its own postflight is named after it (flat_booking_fee_postflight.sql)
 *   migrations     several, in the order staging applied them; ownPostflight names the release's postflight
 *   stagingApply   the staging apply's evidence folder (RESULT.json, release-manifest.json, the SQL it ran)
 *   beforeMarker, afterMarker, beforeCount   staging's schema before and after it, and its migration count before
 *   backup         optional: name -> SELECT of rows the release rewrites, saved locally before it runs;
 *                  without it the run says so and saves an empty backup
 *   catchUp        optional: migrations staging already had outside any release, applied first here.
 *                  stagingHistory is the captured staging ledger holding their exact SQL, stagingMarker
 *                  staging's schema with them, and base the staging apply that ended at beforeMarker
 */
export const releases = Object.freeze({
  'flat-booking-fee-20261128': Object.freeze({
    migration: '20261127110000_flat_booking_fee.sql',
    stagingApply: 'docs/release-private/flat-booking-fee-staging-apply-20261128-r1',
    // Staging before and after this release (production was built to the "before" state).
    beforeMarker: '3af88ea9110df5cf26f5348b084b5560',
    afterMarker: '1e3d3f5a6718158cba92b6eb203188e4',
    beforeCount: 43,
    // Rows the migration rewrites (club_accounts.commission_rate set to 0), saved before it runs.
    backup: Object.freeze({ club_accounts: 'select * from public.club_accounts order by club_id' }),
  }),
  // The nine security review fixes, as staging applied them on 2026-11-28 (markers from its RESULT.json).
  'security-fixes-20261128': Object.freeze({
    migrations: Object.freeze(['20261128100000_booking_hold_limits.sql',
      '20261128100100_login_lockout_valid_password.sql', '20261128100200_admin_assign_confirmed_email.sql',
      '20261128100300_coach_request_limits.sql', '20261128100400_member_notes_private.sql',
      '20261128100500_desk_walkin_checks.sql', '20261128100600_support_inquiry_insert_guard.sql',
      '20261128100700_coach_account_checks.sql', '20261128100800_suspended_member_payments.sql']),
    ownPostflight: 'security_fixes_postflight.sql',
    stagingApply: 'docs/release-private/security-fixes-staging-apply-20261128-r1',
    beforeMarker: '1e3d3f5a6718158cba92b6eb203188e4',
    afterMarker: '94a59f137a023599d4b82591222aaeae',
    beforeCount: 44,
    backup: Object.freeze({}), // functions, one trigger and one helper only: no rows are rewritten
  }),
  // PR #55 booking fee breakdown, as staging applied it on 2026-12-04 (markers from its RESULT.json).
  'booking-fee-breakdown-20261204': Object.freeze({
    migration: '20261129130000_booking_fee_breakdown.sql',
    stagingApply: 'docs/release-private/booking-fee-breakdown-staging-apply-20261204-r1',
    beforeMarker: '94a59f137a023599d4b82591222aaeae',
    afterMarker: '124ab7191d928ae90f8fa663f9c43465',
    beforeCount: 53,
    // Rows the migration rewrites (club_accounts.booking_fee 0 -> 15), saved before it runs.
    backup: Object.freeze({ club_accounts: 'select * from public.club_accounts order by club_id' }),
  }),
  // PRs #69, #72, #73 and #74, as staging applied them on 2026-12-12 (markers from its RESULT.json).
  'desk-bills-logos-20261212': Object.freeze({
    migrations: Object.freeze(['20261208090000_desk_rental_resume.sql', '20261208090100_desk_add_member_resume.sql',
      '20261208090200_desk_extend_resume.sql', '20261208090300_desk_end_resume.sql',
      '20261211090000_platform_fee_weekly_bills.sql', '20261211100000_club_confirm_72h_admin_bookings.sql',
      '20261211110000_club_logos.sql']),
    ownPostflight: 'desk_bills_logos_postflight.sql',
    stagingApply: 'docs/release-private/desk-bills-logos-staging-apply-20261212-r1',
    beforeMarker: '124ab7191d928ae90f8fa663f9c43465',
    afterMarker: 'bc6f584b25e7ea2791d8628bb06a720f',
    beforeCount: 54,
    backup: Object.freeze({}), // new tables, functions and a bucket only: no existing rows are rewritten
  }),
  'lapsed-holds-20261212': Object.freeze({
    migrations: Object.freeze(['20261212090000_club_manage_release_lapsed_holds.sql']),
    ownPostflight: 'club_manage_lapsed_holds_postflight.sql',
    stagingApply: 'docs/release-private/lapsed-holds-staging-apply-20261212-r1',
    beforeMarker: 'bc6f584b25e7ea2791d8628bb06a720f',
    afterMarker: 'c5f7d40b695d791f5970949aafd06eb7',
    beforeCount: 61,
    backup: Object.freeze({}),
  }),
  'featured-clubs-20261212': Object.freeze({
    migration: '20261212100000_featured_clubs.sql',
    stagingApply: 'docs/release-private/featured-clubs-staging-apply-20261212-r1',
    beforeMarker: 'c5f7d40b695d791f5970949aafd06eb7',
    afterMarker: '25ca389b11e2645a7283643f98d81ea0',
    beforeCount: 62,
    backup: Object.freeze({}),
  }),
  // PRs #94 to #97 with their review fixes, as staging applied them on 2026-12-18.
  'tournament-events-20261218': Object.freeze({
    migrations: Object.freeze(['20261217090000_tournament_events_and_formats.sql',
      '20261217100000_tournament_registration_payments.sql', '20261217110000_tournament_live_scoreboard.sql',
      '20261218090000_superadmin_open_play_tournaments.sql']),
    ownPostflight: 'tournament_events_postflight.sql',
    stagingApply: 'docs/release-private/tournament-events-staging-apply-20261218-r1',
    beforeMarker: '25ca389b11e2645a7283643f98d81ea0',
    afterMarker: '66ac107a5cd65ee51f4058d8d1cb6f35',
    beforeCount: 63,
    // The first migration backfills entry links into existing teams and matches.
    backup: Object.freeze({
      club_tournament_teams: 'select * from public.club_tournament_teams order by id',
      club_tournament_matches: 'select * from public.club_tournament_matches order by id',
    }),
  }),
  // PRs #99 and #101 reached staging outside a release on 2026-12-23; PRs #105 and #108 followed in this one.
  'analytics-addons-events-20261223': Object.freeze({
    catchUp: Object.freeze({
      migrations: Object.freeze(['20261223151404_analytics_periods_and_custom_range.sql', '20261223151411_booking_addons_breakdown.sql']),
      stagingHistory: 'docs/release-private/staging-backup-20261223-events-r3/history_data.sql',
      stagingMarker: '54ed342d1f744a84202d8c7fbe05975a',
      base: 'docs/release-private/tournament-events-staging-apply-20261218-r1',
    }),
    migrations: Object.freeze(['20261224070000_event_share_links_payments.sql', '20261224080000_addon_moves_and_draft_events.sql',
      '20261224090000_platform_fee_qr_and_proof.sql']),
    ownPostflight: 'analytics_addons_events_postflight.sql',
    stagingApply: 'docs/release-private/analytics-addons-events-staging-apply-20261223-r2',
    beforeMarker: '66ac107a5cd65ee51f4058d8d1cb6f35',
    afterMarker: '4591de5d01fb2475de5ed5f8d25d0557',
    beforeCount: 67,
    // Two backfills write the new court_amount; the other three tables gain columns, checks or unique indexes.
    backup: Object.freeze({
      bookings: 'select * from public.bookings order by id',
      transactions: 'select * from public.transactions order by id',
      club_addons: 'select * from public.club_addons order by id',
      club_tournament_registrations: 'select * from public.club_tournament_registrations order by id',
      platform_fee_payments: 'select * from public.platform_fee_payments order by id',
    }),
  }),
})

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const sqlText = (bytes) => bytes.toString('utf8').replace(/^﻿/, '')
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b)
const requiredFailures = (rows) => rows.filter((r) => r.required && !r.ok).map((r) => r.check_name)
const migrationName = /^(\d{14})_([a-z0-9_]+)\.sql$/
const postflightName = /^[a-z0-9_]+_postflight\.sql$/

export const modes = Object.freeze(['--check', '--apply', '--verify'])
const usage = 'Pass --release <id> and one of --check, --apply --manifest <sha256>, --verify'

/**
 * --release <id> with exactly one mode, and --manifest <sha256> with --apply only. The CLI calls this
 * before it reads anything, so a wrong command stops here. Argument values are never echoed: a pasted
 * connection string would hold the database password.
 */
export function parseArgs(argv, table = releases) {
  const options = {}
  for (let i = 0; i < argv.length; i += 1) {
    if (modes.includes(argv[i])) {
      assert.ok(!options.mode, usage)
      options.mode = argv[i]
    } else if (argv[i] === '--release' || argv[i] === '--manifest') {
      assert.ok(!Object.hasOwn(options, argv[i]) && i + 1 < argv.length, usage)
      options[argv[i]] = argv[i + 1]
      i += 1
    } else {
      assert.fail(`${usage} (argument ${i + 1} is none of these)`)
    }
  }
  assert.ok(options.mode, usage)
  const releaseId = options['--release']
  assert.ok(Object.hasOwn(table, releaseId ?? ''), `Unknown release. Known: ${Object.keys(table).join(', ')}`)
  if (options.mode === '--apply') {
    assert.ok(/^[0-9a-f]{64}$/.test(options['--manifest'] ?? ''), 'Pass --apply --manifest <sha256>, the SHA-256 that --check printed')
  } else {
    assert.ok(!Object.hasOwn(options, '--manifest'), '--manifest goes with --apply only')
  }
  return { releaseId, mode: options.mode, manifest: options['--manifest'] ?? null }
}

/** The release's migrations in the order they are applied; a single `migration` is a one-item list. */
export function releaseMigrations(release) {
  assert.ok((release.migration === undefined) !== (release.migrations === undefined), 'A release lists either migration or migrations')
  const names = release.migrations === undefined ? [release.migration] : [...release.migrations]
  assert.ok(names.length > 0, 'A release needs at least one migration')
  for (const name of names) assert.ok(migrationName.test(String(name)), `Unexpected migration name: ${name}`)
  assert.ok(names.every((name, i) => i === 0 || name.slice(0, 14) > names[i - 1].slice(0, 14)), 'List the migrations in version order, each once')
  return names
}

/** Migrations staging already had when the release ran there and production still lacks; usually none. */
export function catchUpMigrations(release, names) {
  if (release.catchUp === undefined) return []
  const { migrations, stagingHistory, stagingMarker, base } = release.catchUp
  assert.ok(release.migrations !== undefined, 'A release with catchUp lists migrations')
  const earlier = releaseMigrations({ migrations })
  assert.ok(earlier.at(-1).slice(0, 14) < names[0].slice(0, 14), 'catchUp migrations come before the release\'s own')
  assert.ok(/^[0-9a-f]{32}$/.test(stagingMarker ?? ''), 'catchUp.stagingMarker must be a schema fingerprint')
  assert.ok(/^docs\/release-private\/[a-z0-9.-]+\/history_data\.sql$/.test(stagingHistory ?? ''), 'catchUp.stagingHistory must be a capture\'s history_data.sql')
  assert.ok(/^docs\/release-private\/[a-z0-9.-]+$/.test(base ?? ''), 'catchUp.base must be a folder in docs/release-private')
  return earlier
}

/** One migration's ledger row as pg_dump writes it: tab-separated, the SQL a one-element array literal. */
export function historyStatement(sql) {
  const element = sql.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  return `{"${element}"}`.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t')
}

/** The postflight that checks the release itself; it must come back clean on production. */
export function ownPostflight(release) {
  if (release.migrations !== undefined) {
    assert.ok(postflightName.test(release.ownPostflight ?? ''), 'A release with migrations names its ownPostflight (<name>_postflight.sql)')
    return release.ownPostflight
  }
  assert.ok(release.ownPostflight === undefined, 'A one-migration release takes its own postflight from the migration name; list migrations to name it')
  return release.migration.replace(/^\d+_/, '').replace(/\.sql$/, '_postflight.sql')
}

/** Rows saved locally before the release runs. An empty list still means an (empty) backup is recorded. */
export function backupPlan(release) {
  const entries = Object.entries(release.backup ?? {})
  for (const [name, sql] of entries) {
    assert.ok(/^[a-z0-9_]+$/.test(name), `Name each backup after its table: ${name}`)
    assert.ok(typeof sql === 'string' && /^\s*select\s/i.test(sql), `The backup of ${name} must be a SELECT`)
  }
  return entries
}

/** The staging apply's evidence, refused unless it shows exactly this release, passed and committed in this order. */
export function stagingEvidence(releaseId, release, names, root) {
  assert.ok(/^docs\/release-private\/[a-z0-9.-]+$/.test(release.stagingApply ?? ''), 'stagingApply must be a folder in docs/release-private')
  const dir = join(root, release.stagingApply)
  assert.ok(existsSync(join(dir, 'RESULT.json')), `Staging evidence missing: ${release.stagingApply}/RESULT.json`)
  const result = readJson(join(dir, 'RESULT.json'))
  assert.equal(result.result, 'PASS', 'The staging apply did not pass')
  assert.equal(result.release, releaseId, 'The staging evidence is for a different release')
  assert.equal(result.target, 'staging', 'The evidence is not from the staging apply itself')
  assert.equal(result.preReleaseMarker, release.catchUp?.stagingMarker ?? release.beforeMarker, 'beforeMarker is not the schema staging had before this release')
  assert.equal(result.postReleaseMarker, release.afterMarker, 'afterMarker is not the schema staging ended at')
  assert.ok(existsSync(join(dir, 'release-manifest.json')), `Staging evidence missing: ${release.stagingApply}/release-manifest.json`)
  const manifest = readJson(join(dir, 'release-manifest.json'))
  assert.equal(sha(JSON.stringify(manifest)), result.manifestSha256, 'release-manifest.json is not the manifest staging applied')
  assert.ok(sameList(manifest.definition?.migrations, names), 'Staging applied a different list of migrations')
  const applied = (result.phases ?? []).filter((phase) => phase.phase === 'migration')
  assert.ok(sameList(applied.map((phase) => phase.migration), names) && applied.every((phase) => phase.committed === true),
    'The staging record does not show exactly these migrations committed, in this order')
  return { dir, result, manifest, applied }
}

const lf = (bytes) => bytes.toString('utf8').replaceAll('\r\n', '\n')

/** Each migration as staging applied it; refused unless the repo still holds the very same bytes. */
export function releaseSql(names, evidence, root, { catchUp = [], stagingHistory } = {}) {
  const history = catchUp.length ? readFileSync(join(root, stagingHistory), 'utf8').split('\n').map((line) => line.replace(/\r$/, '').split('\t')) : []
  return [...catchUp, ...names].map((name, position) => {
    const index = position - catchUp.length
    const copy = join(evidence.dir, `release-${name}`)
    assert.ok(existsSync(copy), `Staging evidence has no copy of ${name}`)
    const repoFile = join(root, 'supabase/migrations', name)
    assert.ok(existsSync(repoFile), `The repo has no supabase/migrations/${name}`)
    const appliedBytes = readFileSync(copy)
    const repoBytes = readFileSync(repoFile)
    if (!appliedBytes.equals(repoBytes)) {
      assert.fail(lf(appliedBytes) === lf(repoBytes)
        ? `${name}: the repo copy differs from the SQL staging applied only in line endings; run from the working copy the staging apply used`
        : `${name}: the repo migration differs from the SQL staging applied`)
    }
    const sql = sqlText(appliedBytes)
    assert.ok(!/^\s*(begin|commit|rollback|start transaction)\s*;/im.test(sql), `${name} has its own transaction control`)
    if (index >= 0) {
      assert.equal(evidence.applied[index].sha256, sha(sql), `${name}: staging recorded different SQL for this migration`)
    } else {
      const row = history.filter((columns) => columns.includes(name.slice(0, 14)))
      assert.ok(row.length === 1 && row[0].includes(historyStatement(sql)), `${name}: not the SQL in staging's own migration history`)
    }
    const pinned = (evidence.manifest.files ?? []).find((file) => file.path === `supabase/migrations/${name}`)
    assert.equal(pinned?.sha256, sha(appliedBytes), `${name}: the staging manifest pinned different bytes`)
    const [, version, label] = migrationName.exec(name)
    return Object.freeze({ name, version, label, sql, sha256: sha(appliedBytes) })
  })
}

/**
 * Production's ledger before the release: the repo's earlier migrations, which must number beforeCount
 * and be exactly staging's history before the release. The release must also take every repo migration
 * from its first to its last, so nothing in between is skipped.
 */
export function expectedVersions(release, migrations, evidence, root) {
  const repo = readdirSync(join(root, 'supabase/migrations')).filter((name) => name.endsWith('.sql')).sort().map((name) => name.split('_')[0])
  const first = migrations[0].version
  const last = migrations.at(-1).version
  const before = repo.filter((v) => v < first)
  assert.equal(before.length, release.beforeCount, `Expected ${release.beforeCount} earlier migrations in the repo`)
  assert.ok(sameList(repo.filter((v) => v >= first && v <= last), migrations.map((m) => m.version)),
    'The repo has other migrations between the release\'s first and last; a release takes them all, in order')
  const caughtUp = catchUpMigrations(release, releaseMigrations(release)).map((name) => name.slice(0, 14))
  assert.ok(sameList([...before, ...caughtUp], evidence.manifest.definition?.baseVersions), 'The earlier migrations are not the history staging had before this release')
  return before
}

/**
 * What the owner approves; --apply needs its SHA-256. A one-migration release keeps the shape it was
 * approved with (so flat-booking-fee-20261128 keeps its SHA-256); a release with several lists each one.
 */
export function productionManifest(releaseId, release, migrations, beforeVersions) {
  const { beforeMarker, afterMarker } = release
  const manifest = release.migration !== undefined
    ? { release: releaseId, project, migration: release.migration, sha256: migrations[0].sha256, beforeMarker, afterMarker, beforeVersions }
    : { kind: 'production-release-manifest-v2', release: releaseId, project, stagingApply: release.stagingApply,
      migrations: migrations.map(({ name, sha256 }) => ({ name, sha256 })), ownPostflight: release.ownPostflight,
      beforeMarker, afterMarker, beforeVersions, backup: Object.fromEntries(backupPlan(release)),
      ...(release.catchUp ? { catchUp: release.catchUp } : {}) }
  return { manifest, sha256: sha(JSON.stringify(manifest)) }
}

export const sessionSettings = "set local lock_timeout = '15s'; set local statement_timeout = '10min'; set local search_path = public, extensions;"

/** One transaction per migration, in order: session limits, the exact SQL, then its ledger row, as on staging. */
export function transactionPlan(migrations) {
  return migrations.map((m, index) => {
    const tag = `migration_${m.sha256.slice(0, 16)}`
    assert.ok(!m.sql.includes(`$${tag}$`), `${m.name}: dollar-quote tag collision`)
    return Object.freeze({ step: index + 1, name: m.name, version: m.version, sha256: m.sha256, settings: sessionSettings, sql: m.sql,
      ledger: Object.freeze({
        text: `insert into supabase_migrations.schema_migrations (version, statements, name) values ($1, array[$${tag}$${m.sql}$${tag}$], $2)`,
        values: Object.freeze([m.version, m.label]),
      }) })
  })
}

/** The postflights staging ran for this release: the exact SQL it ran, the required checks, and those that failed there. */
export function stagingPostflights(evidence, own) {
  const files = (evidence.result.postChecks ?? []).map((check) => check.file)
  for (const file of files) assert.ok(postflightName.test(String(file)), `Unexpected postflight in the staging evidence: ${file}`)
  assert.ok(files.includes(own), `Staging did not run ${own} for this release`)
  return files.map((file) => {
    const rowsFile = join(evidence.dir, `post-${file.replace(/\.sql$/, '')}.json`)
    const sqlFile = join(evidence.dir, `release-${file}`)
    assert.ok(existsSync(rowsFile) && existsSync(sqlFile), `Staging evidence for ${file} is incomplete`)
    const rows = readJson(rowsFile)
    const entry = Object.freeze({ file, sql: sqlText(readFileSync(sqlFile)), required: rows.filter((r) => r.required).map((r) => r.check_name),
      failed: requiredFailures(rows) })
    if (file === own) assert.equal(entry.failed.length, 0, `${own} failed on staging`)
    return entry
  })
}

/** Everything --check, --apply and --verify need, from the repo and the staging evidence alone. */
export function planRelease(releaseId, { root, table = releases }) {
  assert.ok(Object.hasOwn(table, releaseId ?? ''), `Unknown release. Known: ${Object.keys(table).join(', ')}`)
  const release = table[releaseId]
  assert.ok(/^[0-9a-f]{32}$/.test(release.beforeMarker ?? '') && /^[0-9a-f]{32}$/.test(release.afterMarker ?? ''),
    'beforeMarker and afterMarker must be schema fingerprints')
  assert.ok(Number.isInteger(release.beforeCount) && release.beforeCount > 0, 'beforeCount must be the number of earlier migrations')
  const names = releaseMigrations(release)
  const own = ownPostflight(release)
  const backup = backupPlan(release)
  const evidence = stagingEvidence(releaseId, release, names, root)
  const catchUp = catchUpMigrations(release, names)
  const migrations = releaseSql(names, evidence, root, { catchUp, stagingHistory: release.catchUp?.stagingHistory })
  const beforeVersions = expectedVersions(release, migrations, evidence, root)
  const { manifest, sha256 } = productionManifest(releaseId, release, migrations, beforeVersions)
  const postflights = stagingPostflights(evidence, own)
  const judged = new Set(postflights.map((p) => p.file))
  const stagingCopy = (file) => join(evidence.dir, `release-${file}`)
  assert.ok(existsSync(stagingCopy('schema_fingerprint.sql')), 'Staging evidence has no copy of schema_fingerprint.sql')
  const beforeFingerprint = release.catchUp ? join(root, release.catchUp.base, 'after-fingerprint.json') : join(evidence.dir, 'before-fingerprint.json')
  const stagingFingerprints = { before: beforeFingerprint, after: join(evidence.dir, 'after-fingerprint.json') }
  assert.ok(existsSync(stagingFingerprints.before) && existsSync(stagingFingerprints.after), 'Staging evidence has no before and after fingerprints')
  if (release.catchUp) {
    assert.equal(readJson(beforeFingerprint).find((r) => r.category === '!fingerprint')?.details, release.beforeMarker,
      'catchUp.base did not end at beforeMarker')
  }
  // Information only: checks always run from staging's copies, so a later edit in the repo cannot change the comparison.
  const checksDifferFromRepo = ['schema_fingerprint.sql', ...judged].filter((file) => {
    const repoFile = join(root, 'supabase/verification', file)
    return !existsSync(repoFile) || !readFileSync(repoFile).equals(readFileSync(stagingCopy(file)))
  })
  return Object.freeze({
    releaseId, release, migrations, beforeVersions, afterVersions: [...beforeVersions, ...migrations.map((m) => m.version)].sort(),
    beforeMarker: release.beforeMarker, afterMarker: release.afterMarker, ownPostflight: own, backup, manifest, manifestSha: sha256,
    transactions: transactionPlan(migrations), postflights,
    // Repo postflights staging did not run for this release (later releases', or old one-off checks).
    unjudged: readdirSync(join(root, 'supabase/verification')).filter((f) => postflightName.test(f) && !judged.has(f)).sort(),
    fingerprintSql: sqlText(readFileSync(stagingCopy('schema_fingerprint.sql'))), stagingFingerprints, checksDifferFromRepo,
  })
}

/** Where the production ledger stands against this release. */
export function ledgerState(ledger, plan) {
  const versions = plan.migrations.map((m) => m.version)
  const present = versions.filter((v) => ledger.includes(v))
  return { count: ledger.length, matchesBefore: sameList(ledger, plan.beforeVersions), matchesAfter: sameList(ledger, plan.afterVersions),
    releaseVersionsInLedger: present, partlyApplied: present.length > 0 && present.length < versions.length,
    laterVersions: ledger.filter((v) => v > versions.at(-1)) }
}

/** --check and --apply: production must be exactly where staging was before this release. */
export function readiness(state, marker, plan) {
  const reasons = []
  if (state.releaseVersionsInLedger.length) {
    reasons.push(`this release is already ${state.partlyApplied ? 'partly ' : ''}in the production ledger (${state.releaseVersionsInLedger.join(', ')})`)
  }
  if (!state.matchesBefore) reasons.push('the production migration ledger is not the expected one')
  if (marker !== plan.beforeMarker) reasons.push('the production schema is not the state this release was tested on')
  return { ready: reasons.length === 0, reasons }
}

/** Fingerprint rows that differ between production and a staging fingerprint, the marker row aside. */
export function fingerprintDifferences(production, staging) {
  const key = (r) => `${r.category}|${r.identity}`
  const there = new Map(staging.map((r) => [key(r), r.details]))
  const here = new Map(production.map((r) => [key(r), r.details]))
  const differences = []
  for (const [k, v] of here) if (k !== '!fingerprint|md5' && there.get(k) !== v) differences.push({ key: k, production: v, staging: there.get(k) ?? null })
  for (const [k, v] of there) if (!here.has(k)) differences.push({ key: k, production: null, staging: v })
  return differences
}

/**
 * One postflight on production against the same file on staging for this release. A required check
 * that failed on staging may fail here too (earlier postflights count their own migration totals); any
 * other failure is new, and so is a required check staging ran that production did not return.
 */
export function comparePostflight(outcome, staged) {
  if (outcome.error) return { checks: 0, failed: [], newFailures: [], missing: [], error: outcome.error }
  const failed = requiredFailures(outcome.rows)
  const returned = new Set(outcome.rows.map((r) => r.check_name))
  const allowed = new Set(staged.failed)
  const missing = staged.required.filter((name) => !returned.has(name) && !allowed.has(name))
  return { checks: outcome.rows.length, failed, newFailures: [...failed.filter((name) => !allowed.has(name)), ...missing], missing }
}

/** A repo postflight staging did not run for this release: kept as information, never a failure of the release. */
export function describeUnjudged(file, outcome) {
  const result = outcome.error ? { checks: 0, failed: [], error: outcome.error } : { checks: outcome.rows.length, failed: requiredFailures(outcome.rows) }
  return { file, judged: false, note: 'staging did not run this file for this release, so it is reported, not judged', ...result }
}

/** PASS: staging's after-state (schema and ledger), a clean own postflight, and nothing new failing in a judged postflight. */
export function postcheckVerdict(report, own) {
  const mine = report.postflights.find((p) => p.file === own)
  const ownPostflightClean = Boolean(mine) && !mine.error && mine.checks > 0 && mine.failed.length === 0 && mine.missing.length === 0
  const pass = report.markerMatchesStaging && report.ledgerMatchesAfter && ownPostflightClean
    && report.postflights.every((p) => !p.error && p.newFailures.length === 0)
  return { ownPostflightClean, pass }
}

/**
 * What a failed --apply leaves behind, said plainly. Each migration commits on its own, so the ones
 * before the failure stay applied. `ledger` is the production ledger read afterwards (null if it
 * could not be read); the statement never claims more than that shows.
 */
export function failureReport(plan, { index, error, committed, rollback, ledger }) {
  const steps = plan.transactions
  const failed = steps[index]
  const before = steps.slice(0, index).map((step) => step.name)
  const notAttempted = steps.slice(index + 1).map((step) => step.name)
  const inLedger = Array.isArray(ledger) ? steps.filter((step) => ledger.includes(step.version)).map((step) => step.name) : null
  const message = String(error?.message ?? error)
  const outcome = committed ? 'was committed, but the ledger check after it failed'
    : rollback === 'done' ? 'failed and was rolled back' : `failed, and its rollback did not complete (${rollback})`
  const sentences = [`Migration ${index + 1} of ${steps.length}, ${failed.name}, ${outcome}: ${message}.`]
  if (before.length === 1) sentences.push(`The one before it (${before[0]}) was committed in its own transaction and stays applied, so production now holds part of this release: a state staging never had.`)
  if (before.length > 1) sentences.push(`The ${before.length} before it (${before.join(', ')}) were each committed in their own transaction and stay applied, so production now holds part of this release: a state staging never had.`)
  if (before.length === 0 && !committed) sentences.push('No migration of this release was committed before it.')
  if (notAttempted.length) sentences.push(`Not attempted: ${notAttempted.join(', ')}.`)
  sentences.push(inLedger === null ? 'The production ledger could not be read afterwards; run --check before anything else.'
    : `The production ledger now holds ${inLedger.length ? `${inLedger.length} of its migrations (${inLedger.join(', ')})` : 'none of its migrations'}.`)
  sentences.push(before.length || committed || inLedger === null || inLedger.length
    ? 'Do not run --apply again: it refuses a release that is already, even partly, in the ledger. Decide with the owner how to finish or undo it.'
    : 'Production holds nothing of this release; fix the cause and run --check before another --apply.')
  return { failedMigration: failed.name, failedStep: index + 1, steps: steps.length, error: message, failedMigrationCommitted: committed, rollback,
    committedBefore: before, notAttempted, ledgerAfterFailure: inLedger, statement: sentences.join(' ') }
}
