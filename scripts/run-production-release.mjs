#!/usr/bin/env node
/**
 * Applies a release that already went through a staging release to the Brinely production database
 * (Supabase project tuttbvwnlndcstmmxybb), with the same gates in a smaller form:
 *
 *   node scripts/run-production-release.mjs --release flat-booking-fee-20261128 --check
 *       read-only: project, migration ledger, schema fingerprint and how many rows the backup would hold;
 *       prints the plan and the manifest SHA-256
 *   node scripts/run-production-release.mjs --release flat-booking-fee-20261128 --apply --manifest <sha256>
 *       saves a local backup of the rows the release rewrites (an empty one when it rewrites none) and the
 *       before-fingerprint, applies each migration with its ledger row in its own transaction, in the
 *       order staging applied them, stopping at the first failure; then runs the postchecks
 *   node scripts/run-production-release.mjs --release flat-booking-fee-20261128 --verify
 *       read-only postchecks only
 *
 * The releases and all planning live in production-releases.mjs, which never connects. The SQL applied
 * is the exact bytes the staging release applied (copied into its evidence folder), and the repo's
 * migrations must still equal them. Production must be at the migration history and schema staging had
 * before that release, and must end at the schema staging had after it. Each migration commits on its
 * own, as on staging: if one fails, the ones before it stay applied, and the output and evidence say so.
 * Every postflight staging ran for the release must pass wherever it passed on staging (run from the copy
 * staging ran) and the release's own postflight must be clean; repo postflights staging did not run for
 * it are reported, not judged. The two-club isolation check is not run on production: it creates fixture
 * users and clubs (rolled back) and ran on staging.
 *
 * The connection string (Supabase "Session pooler" URI with the database password) is read from
 * BRINELY_PROD_DB_FILE or C:/Users/ed/.rally-point/production-db.local, outside the repo, and only after
 * the arguments, the staging evidence and the manifest have passed. It is never printed or written to
 * evidence. Evidence goes to docs/release-private/ (local only).
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { comparePostflight, describeUnjudged, failureReport, fingerprintDifferences, ledgerState, parseArgs, planRelease,
  postcheckVerdict, project, readiness } from './production-releases.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const secretFile = process.env.BRINELY_PROD_DB_FILE ?? join(homedir(), '.rally-point', 'production-db.local')
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

// Everything up to the manifest gate reads only the repo and the staging evidence.
const { releaseId, mode, manifest: approvedManifest } = parseArgs(process.argv.slice(2))
const plan = planRelease(releaseId, { root })
console.log(`production release ${releaseId}: ${plan.transactions.length} migration(s), manifest ${plan.manifestSha}`)
for (const step of plan.transactions) console.log(`  ${step.step}. ${step.name} (${step.sha256.slice(0, 16)}…)`)
if (plan.checksDifferFromRepo.length) console.log(`  checks run from staging's copies; the repo's differ: ${plan.checksDifferFromRepo.join(', ')}`)
if (mode === '--apply') assert.ok(approvedManifest === plan.manifestSha, 'The approved manifest does not match this release')

function connectionConfig() {
  assert.ok(existsSync(secretFile), `Put the production Session pooler URI in ${secretFile}`)
  const raw = readFileSync(secretFile, 'utf8').trim().replace(/^DATABASE_URL=/, '')
  let url
  try { url = new URL(raw) } catch { throw new Error('The production connection file does not hold a postgres:// URI') }
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol), 'Not a postgres URI')
  const pooler = url.hostname.endsWith('.pooler.supabase.com') && url.username.endsWith(`.${project}`)
  const direct = url.hostname === `db.${project}.supabase.co`
  assert.ok(pooler || direct, `The connection file does not point at project ${project}`)
  url.searchParams.delete('sslmode')
  return { connectionString: url.toString(), ssl: { rejectUnauthorized: false }, application_name: `brinely-production-release-${releaseId}` }
}

async function rows(client, sql) {
  const result = await client.query(sql)
  return (Array.isArray(result) ? result.filter((r) => r.command === 'SELECT').at(-1) : result).rows
}

/** A check file runs inside a read-only transaction, as on staging. */
async function readOnlyRows(client, sql) {
  await client.query('begin read only')
  try {
    return await rows(client, sql)
  } finally {
    await client.query('rollback').catch(() => {})
  }
}

// The fingerprint query is staging's own copy, so the markers compare like with like.
async function fingerprint(client) {
  const all = await readOnlyRows(client, plan.fingerprintSql)
  return { all, marker: all.find((r) => r.category === '!fingerprint')?.details }
}

async function ledger(client) {
  return (await rows(client, 'select version from supabase_migrations.schema_migrations order by version')).map((r) => r.version).sort()
}

const evidenceDir = (() => {
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '')
  let n = 1
  const base = `docs/release-private/production-${releaseId}-${mode.slice(2)}-${day}`
  while (existsSync(join(root, `${base}-r${n}`))) n += 1
  return join(root, `${base}-r${n}`)
})()
const save = (name, value) => {
  mkdirSync(evidenceDir, { recursive: true })
  writeFileSync(join(evidenceDir, name), `${JSON.stringify(value, null, 2)}\n`)
}

/** After-state: schema and ledger against staging after the release, then every postflight. */
async function postchecks(client) {
  const { all, marker } = await fingerprint(client)
  const state = ledgerState(await ledger(client), plan)
  const report = { marker, markerMatchesStaging: marker === plan.afterMarker, ledgerCount: state.count, ledgerMatchesAfter: state.matchesAfter,
    laterVersions: state.laterVersions, fingerprintDifferences: [], postflights: [], unjudged: [] }
  if (!report.markerMatchesStaging) report.fingerprintDifferences = fingerprintDifferences(all, readJson(plan.stagingFingerprints.after))
  const attempt = (sql) => readOnlyRows(client, sql).then((found) => ({ rows: found }), (error) => ({ error: String(error?.message ?? error) }))
  // Judged: the postflights staging ran for this release, from its copies, against its own failures.
  for (const staged of plan.postflights) {
    const outcome = await attempt(staged.sql)
    report.postflights.push({ file: staged.file, ...comparePostflight(outcome, staged), stagingFailed: staged.failed, rows: outcome.rows ?? [] })
  }
  // Reported only: there is no staging result for this release to compare them with.
  for (const file of plan.unjudged) {
    const outcome = await attempt(readFileSync(join(root, 'supabase/verification', file), 'utf8').replace(/^\uFEFF/, ''))
    report.unjudged.push({ ...describeUnjudged(file, outcome), rows: outcome.rows ?? [] })
  }
  return { report: { ...report, ...postcheckVerdict(report, plan.ownPostflight) }, fingerprintRows: all }
}

const client = new pg.Client(connectionConfig())
await client.connect()
try {
  const state = ledgerState(await ledger(client), plan)
  const before = await fingerprint(client)
  const facts = {
    database: (await rows(client, 'select current_database() as d'))[0].d,
    ledgerCount: state.count,
    ledgerMatchesExpected: state.matchesBefore,
    alreadyApplied: state.releaseVersionsInLedger.length > 0,
    releaseVersionsInLedger: state.releaseVersionsInLedger,
    marker: before.marker,
    markerMatchesBefore: before.marker === plan.beforeMarker,
    markerMatchesAfter: before.marker === plan.afterMarker,
  }
  console.log('target:', JSON.stringify(facts))
  const { ready, reasons } = readiness(state, before.marker, plan)

  if (mode === '--check') {
    for (const [name, sql] of plan.backup) {
      const [{ n }] = await readOnlyRows(client, `select count(*)::int as n from (${sql}) as saved`)
      console.log(`  backup would hold ${name}: ${n} rows`)
    }
    if (!facts.markerMatchesBefore) {
      const differences = fingerprintDifferences(before.all, readJson(plan.stagingFingerprints.before))
      console.log(`fingerprint: ${differences.length} rows differ from staging before the release, e.g. ${differences.slice(0, 5).map((d) => d.key).join('; ')}`)
    }
    console.log(ready ? `READY: --apply --manifest ${plan.manifestSha}` : `NOT READY: --apply will refuse: ${reasons.join('; ')}`)
    if (!ready) process.exitCode = 1
  }

  const applied = []
  if (mode === '--apply') {
    assert.ok(ready, `Refusing: ${reasons.join('; ')}`)
    const backup = {}
    for (const [name, sql] of plan.backup) backup[name] = await readOnlyRows(client, sql)
    save('ATTEMPT.json', { project, manifestSha: plan.manifestSha, manifest: plan.manifest, startedAt: new Date().toISOString(), target: facts,
      transactions: plan.transactions.map(({ step, name, version, sha256 }) => ({ step, migration: name, version, sha256 })),
      backupTables: plan.backup.map(([name]) => name) })
    save('before-fingerprint.json', before.all)
    save('backup-rows.json', backup)
    console.log(plan.backup.length ? `backup: ${plan.backup.map(([name]) => `${name} (${backup[name].length} rows)`).join(', ')}`
      : 'backup: none needed, this release rewrites no rows (backup-rows.json is saved empty)')
    for (const [index, step] of plan.transactions.entries()) {
      let committed = false
      try {
        await client.query('begin')
        await client.query(step.settings)
        await client.query(step.sql)
        await client.query(step.ledger.text, [...step.ledger.values])
        await client.query('commit')
        committed = true
        assert.ok((await ledger(client)).includes(step.version), `${step.name} is missing from the ledger after commit`)
      } catch (error) {
        const rollback = committed ? 'not needed: it was committed' : await client.query('rollback').then(() => 'done', (e) => String(e?.message ?? e))
        const failure = failureReport(plan, { index, error, committed, rollback, ledger: await ledger(client).catch(() => null) })
        save('RESULT.json', { result: 'FAIL', project, manifestSha: plan.manifestSha, migrations: applied, ...failure })
        console.error(failure.statement)
        throw new Error(`Stopped at ${step.name}; see ${evidenceDir}`)
      }
      applied.push({ step: step.step, migration: step.name, version: step.version, sha256: step.sha256, committed: true, at: new Date().toISOString() })
      console.log(`applied ${step.step} of ${plan.transactions.length}: ${step.name}`)
    }
  }

  if (mode === '--apply' || mode === '--verify') {
    const resultFile = mode === '--apply' ? 'RESULT.json' : 'VERIFY.json'
    const base = { project, manifestSha: plan.manifestSha, ...(mode === '--apply' ? { migrations: applied } : {}) }
    const { report, fingerprintRows } = await postchecks(client).catch((error) => {
      save(resultFile, { result: 'CHECK', ...base, postcheckError: String(error?.message ?? error) })
      throw error
    })
    save('after-fingerprint.json', fingerprintRows)
    save(resultFile, { result: report.pass ? 'PASS' : 'CHECK', ...base, ...report })
    console.log(`fingerprint ${report.marker} ${report.markerMatchesStaging ? '= staging after the release' : `!= staging (${report.fingerprintDifferences.length} differences)`}`)
    console.log(`ledger: ${report.ledgerCount} migrations, ${report.ledgerMatchesAfter ? '= staging after the release' : 'not the history staging had after the release'}`)
    if (report.laterVersions.length) {
      console.log(`production has ${report.laterVersions.length} later migration(s) (${report.laterVersions.join(', ')}): it has moved past this release, so its after-state cannot match any more`)
    }
    for (const p of report.postflights) {
      console.log(`${p.file}: ${p.error ? `could not run: ${p.error}` : `${p.checks} checks, failed [${p.failed}]`}${p.newFailures.length ? ` NEW [${p.newFailures}]` : ''}`)
    }
    for (const p of report.unjudged) {
      console.log(`${p.file}: not judged, staging did not run it for this release: ${p.error ? `could not run: ${p.error}` : `${p.checks} checks, failed [${p.failed}]`}`)
    }
    console.log(report.pass ? 'PASS' : 'CHECK: see evidence', evidenceDir)
    if (!report.pass) process.exitCode = 1
  }
} finally {
  await client.end()
}
