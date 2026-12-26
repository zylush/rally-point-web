// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

// Planning for scripts/run-production-release.mjs. Everything here runs on temp folders shaped like
// the evidence run-staging-release-apply.mjs writes; nothing connects or reads a credential.
const load = () => import('../scripts/production-releases.mjs')
const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const temps: string[] = []
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'production-release-test-'))
  temps.push(dir)
  return dir
}
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }) })

interface Check { check_name: string, required: boolean, ok: boolean }
interface Phase { phase: string, migration?: string, sha256?: string, committed?: boolean }
interface StagingResult { result: string, release: string, target: string, manifestSha256: string, preReleaseMarker: string,
  postReleaseMarker: string, postChecks: { file: string }[], phases: Phase[] }
interface StagingManifest { definition: { baseVersions: string[], migrations: string[] }, files: { path: string, sha256: string }[] }

function writeFile(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}
const saveJson = (root: string, path: string, value: unknown) => writeFile(root, path, `${JSON.stringify(value, null, 2)}\n`)
function editJson<T>(root: string, path: string, change: (value: T) => void) {
  const value = JSON.parse(readFileSync(join(root, path), 'utf8')) as T
  change(value)
  saveJson(root, path, value)
}

const ownChecks: Check[] = [{ check_name: 'fix_in_place', required: true, ok: true }, { check_name: 'grants_unchanged', required: true, ok: true },
  { check_name: 'old_rows_left_alone', required: false, ok: false }]
// An earlier release's postflight counts its own migration total, so staging failed that row too.
const olderChecks: Check[] = [{ check_name: 'ledger_has_older', required: true, ok: false }, { check_name: 'older_still_holds', required: true, ok: true }]

interface Options { id?: string, names?: string[], single?: boolean, earlier?: number, own?: string, stagingApply?: string,
  beforeMarker?: string, afterMarker?: string, sql?: (name: string) => string, extraRepoPostflights?: string[] }

/** A repo with earlier migrations, the release's migrations and postflights, and its staging apply evidence. */
function fixture(options: Options = {}) {
  const root = tempDir()
  const id = options.id ?? 'example-fixes-20261201'
  const names = options.names ?? ['20261201100000_first_fix.sql', '20261201100100_second_fix.sql', '20261201100200_third_fix.sql']
  const own = options.own ?? 'example_fixes_postflight.sql'
  const stagingApply = options.stagingApply ?? `docs/release-private/${id}-staging-apply-r1`
  const beforeMarker = options.beforeMarker ?? 'a'.repeat(32)
  const afterMarker = options.afterMarker ?? 'b'.repeat(32)
  const sql = options.sql ?? ((name: string) => `-- ${name}\ncreate index if not exists example_${name.slice(0, 14)}_idx on public.example (id);\n`)
  const earlier = Array.from({ length: options.earlier ?? 3 }, (_, i) => `20261001${String(i).padStart(6, '0')}_earlier_${i}.sql`)
  for (const name of earlier) writeFile(root, `supabase/migrations/${name}`, `select 1; -- ${name}\n`)
  for (const name of names) {
    writeFile(root, `supabase/migrations/${name}`, sql(name))
    writeFile(root, `${stagingApply}/release-${name}`, sql(name))
  }
  const postflights: Record<string, Check[]> = { [own]: ownChecks, 'older_release_postflight.sql': olderChecks }
  for (const [file, checks] of Object.entries(postflights)) {
    const text = `-- ${file}\nselect check_name, required, ok from (values ('x', true, true)) as c (check_name, required, ok);\n`
    writeFile(root, `supabase/verification/${file}`, text)
    writeFile(root, `${stagingApply}/release-${file}`, text)
    saveJson(root, `${stagingApply}/post-${file.replace(/\.sql$/, '')}.json`, checks)
  }
  for (const file of options.extraRepoPostflights ?? []) writeFile(root, `supabase/verification/${file}`, `-- ${file}\nselect 1;\n`)
  for (const path of ['supabase/verification/schema_fingerprint.sql', `${stagingApply}/release-schema_fingerprint.sql`]) writeFile(root, path, 'select 1;\n')
  saveJson(root, `${stagingApply}/before-fingerprint.json`, [{ category: '!fingerprint', identity: 'md5', details: beforeMarker }])
  saveJson(root, `${stagingApply}/after-fingerprint.json`, [{ category: '!fingerprint', identity: 'md5', details: afterMarker }])
  const manifest = { kind: 'staging-release-manifest-v1', definition: { id, baseVersions: earlier.map((name) => name.slice(0, 14)), migrations: names },
    files: names.map((name) => ({ path: `supabase/migrations/${name}`, sha256: sha(sql(name)) })) }
  saveJson(root, `${stagingApply}/release-manifest.json`, manifest)
  saveJson(root, `${stagingApply}/RESULT.json`, { result: 'PASS', release: id, target: 'staging', project: 'iclrvvsiwypxlwrwgqia',
    manifestSha256: sha(JSON.stringify(manifest)), postChecks: Object.keys(postflights).map((file) => ({ file, passed: 1, ignored: [] })),
    preReleaseMarker: beforeMarker, postReleaseMarker: afterMarker,
    phases: [{ phase: 'gate' }, { phase: 'preflight' },
      ...names.map((name) => ({ phase: 'migration', target: 'staging', migration: name, sha256: sha(sql(name)), committed: true })), { phase: 'postflight' }] })
  const entry = options.single
    ? { migration: names[0], stagingApply, beforeMarker, afterMarker, beforeCount: earlier.length }
    : { migrations: names, ownPostflight: own, stagingApply, beforeMarker, afterMarker, beforeCount: earlier.length }
  return { root, id, names, own, stagingApply, earlier, entry, table: { [id]: entry } }
}
type Fixture = ReturnType<typeof fixture>

/** Changes the staging manifest and keeps RESULT.json pointing at it, as a genuine staging run would. */
function rewriteStagingManifest(fx: Fixture, change: (manifest: StagingManifest) => void) {
  editJson(fx.root, `${fx.stagingApply}/release-manifest.json`, change)
  const manifest = JSON.parse(readFileSync(join(fx.root, `${fx.stagingApply}/release-manifest.json`), 'utf8'))
  editJson<StagingResult>(fx.root, `${fx.stagingApply}/RESULT.json`, (result) => { result.manifestSha256 = sha(JSON.stringify(manifest)) })
}

async function planOf(fx: Fixture, table: Record<string, unknown> = fx.table) {
  const { planRelease } = await load()
  return () => planRelease(fx.id, { root: fx.root, table })
}

describe('arguments and release entries', () => {
  it('refuses a wrong command before anything is read, without echoing what was typed', async () => {
    const { parseArgs } = await load()
    const id = 'flat-booking-fee-20261128'
    expect(() => parseArgs([])).toThrow('Pass --release <id> and one of --check')
    expect(() => parseArgs(['--release', 'nope', '--check'])).toThrow('Unknown release. Known: ')
    expect(() => parseArgs(['--release', id])).toThrow('Pass --release <id>')
    expect(() => parseArgs(['--release', id, '--check', '--verify'])).toThrow('Pass --release <id>')
    expect(() => parseArgs(['--release', id, '--release', id, '--check'])).toThrow('Pass --release <id>')
    expect(() => parseArgs(['--release', id, '--apply'])).toThrow('--apply --manifest <sha256>')
    expect(() => parseArgs(['--release', id, '--apply', '--manifest', 'abc'])).toThrow('--apply --manifest <sha256>')
    expect(() => parseArgs(['--release', id, '--verify', '--manifest', 'f'.repeat(64)])).toThrow('--manifest goes with --apply only')
    const pasted = 'postgresql://postgres.tuttbvwnlndcstmmxybb:hunter2-secret@aws-0.pooler.supabase.com:5432/postgres'
    for (const argv of [['--release', id, '--check', pasted], ['--release', id, '--apply', '--manifest', pasted]]) {
      let error: unknown
      try { parseArgs(argv) } catch (caught) { error = caught }
      expect(error).toBeInstanceOf(Error)
      expect(inspect(error)).not.toContain('hunter2-secret')
    }
    expect(parseArgs(['--check', '--release', id])).toEqual({ releaseId: id, mode: '--check', manifest: null })
    expect(parseArgs(['--release', id, '--apply', '--manifest', 'f'.repeat(64)])).toEqual({ releaseId: id, mode: '--apply', manifest: 'f'.repeat(64) })
  })

  it('reads one migration as a one-item list, and wants several in order with their own postflight named', async () => {
    const { ownPostflight, releaseMigrations, releases } = await load()
    const flat = releases['flat-booking-fee-20261128']
    expect(releaseMigrations(flat)).toEqual(['20261127110000_flat_booking_fee.sql'])
    expect(ownPostflight(flat)).toBe('flat_booking_fee_postflight.sql')
    const several = { migrations: ['20261128100000_booking_hold_limits.sql', '20261128100100_login_lockout_valid_password.sql'],
      ownPostflight: 'security_fixes_postflight.sql' }
    expect(releaseMigrations(several)).toEqual(several.migrations)
    expect(ownPostflight(several)).toBe('security_fixes_postflight.sql')
    expect(() => releaseMigrations({ ...several, migration: flat.migration })).toThrow('either migration or migrations')
    expect(() => releaseMigrations({})).toThrow('either migration or migrations')
    expect(() => releaseMigrations({ migrations: [] })).toThrow('at least one migration')
    expect(() => releaseMigrations({ migrations: [...several.migrations].reverse() })).toThrow('version order')
    expect(() => releaseMigrations({ migrations: ['20261128100000_a.sql', '20261128100000_b.sql'] })).toThrow('version order')
    expect(() => releaseMigrations({ migrations: ['security_fixes.sql'] })).toThrow('Unexpected migration name')
    expect(() => ownPostflight({ migrations: several.migrations })).toThrow('names its ownPostflight')
    expect(() => ownPostflight({ migrations: several.migrations, ownPostflight: '../security.sql' })).toThrow('names its ownPostflight')
    expect(() => ownPostflight({ ...flat, ownPostflight: 'other_postflight.sql' })).toThrow('takes its own postflight from the migration name')
  })

  it('records an empty backup when a release rewrites no rows, and accepts only SELECTs', async () => {
    const { backupPlan, releases } = await load()
    expect(backupPlan(releases['flat-booking-fee-20261128'])).toEqual([['club_accounts', 'select * from public.club_accounts order by club_id']])
    expect(backupPlan({})).toEqual([])
    expect(backupPlan({ backup: {} })).toEqual([])
    expect(() => backupPlan({ backup: { club_accounts: 'delete from public.club_accounts' } })).toThrow('must be a SELECT')
    expect(() => backupPlan({ backup: { 'public.x; drop': 'select 1' } })).toThrow('Name each backup after its table')
  })
})

describe('planning from the staging evidence', () => {
  it('still plans flat-booking-fee-20261128 as one migration with the manifest shape it was approved with', async () => {
    const { planRelease, releases } = await load()
    const flat = releases['flat-booking-fee-20261128']
    const fx = fixture({ id: 'flat-booking-fee-20261128', names: [flat.migration], single: true, earlier: 43, own: 'flat_booking_fee_postflight.sql',
      stagingApply: flat.stagingApply, beforeMarker: flat.beforeMarker, afterMarker: flat.afterMarker })
    const plan = planRelease('flat-booking-fee-20261128', { root: fx.root })
    expect(plan.transactions).toHaveLength(1)
    expect(plan.transactions[0]).toMatchObject({ step: 1, name: '20261127110000_flat_booking_fee.sql', version: '20261127110000' })
    expect(plan.transactions[0].ledger.values).toEqual(['20261127110000', 'flat_booking_fee'])
    expect(plan.ownPostflight).toBe('flat_booking_fee_postflight.sql')
    expect(Object.keys(plan.manifest)).toEqual(['release', 'project', 'migration', 'sha256', 'beforeMarker', 'afterMarker', 'beforeVersions'])
    expect(plan.manifest).toMatchObject({ release: 'flat-booking-fee-20261128', project: 'tuttbvwnlndcstmmxybb', migration: flat.migration,
      sha256: plan.transactions[0].sha256 })
    expect(plan.beforeVersions).toHaveLength(43)
    expect(plan.backup.map(([name]: [string]) => name)).toEqual(['club_accounts'])
  })

  it('keeps the manifest SHA-256 the owner approved for flat-booking-fee-20261128', async () => {
    const { productionManifest, releases } = await load()
    const flat = releases['flat-booking-fee-20261128']
    // The repo's 43 migrations before the flat fee, and the SHA-256 of the bytes staging (then production) applied.
    const versions = readdirSync(join(repoRoot, 'supabase/migrations')).filter((name) => name.endsWith('.sql')).sort()
      .map((name) => name.split('_')[0]).filter((version) => version < '20261127110000')
    const migrations = [{ name: flat.migration, sha256: '052625789f3420b51add1a18e52b7d655c6b9f0fe3038ec615262a27732452ff' }]
    expect(productionManifest('flat-booking-fee-20261128', flat, migrations, versions).sha256)
      .toBe('a1cfddb157d81d795b126f09162303ed732688e7fd1e2ad8e687c1eb95653ae6')
  })

  it('plans one transaction per migration, with its ledger row, in the order staging applied them', async () => {
    const { planRelease, sessionSettings } = await load()
    const fx = fixture()
    const plan = planRelease(fx.id, { root: fx.root, table: fx.table })
    expect(plan.transactions.map((t: { step: number, name: string }) => [t.step, t.name])).toEqual(fx.names.map((name, i) => [i + 1, name]))
    for (const [i, t] of plan.transactions.entries()) {
      const sql = readFileSync(join(fx.root, `supabase/migrations/${fx.names[i]}`), 'utf8')
      const tag = `$migration_${t.sha256.slice(0, 16)}$`
      expect(t.sql).toBe(sql)
      expect(t.settings).toBe(sessionSettings)
      expect(t.ledger.values).toEqual([fx.names[i].slice(0, 14), fx.names[i].slice(15, -4)])
      expect(t.ledger.text).toBe(`insert into supabase_migrations.schema_migrations (version, statements, name) values ($1, array[${tag}${sql}${tag}], $2)`)
    }
    expect(plan.manifest).toMatchObject({ kind: 'production-release-manifest-v2', release: fx.id, project: 'tuttbvwnlndcstmmxybb',
      ownPostflight: fx.own, backup: {}, migrations: plan.transactions.map((t: { name: string, sha256: string }) => ({ name: t.name, sha256: t.sha256 })) })
    expect(plan.manifestSha).toBe(sha(JSON.stringify(plan.manifest)))
    expect(plan.beforeVersions).toEqual(fx.earlier.map((name) => name.slice(0, 14)))
    expect(plan.afterVersions).toEqual([...plan.beforeVersions, ...fx.names.map((name) => name.slice(0, 14))])
    expect(plan.postflights.map((p: { file: string }) => p.file)).toEqual([fx.own, 'older_release_postflight.sql'])
    expect(plan.unjudged).toEqual([])
    expect(plan.checksDifferFromRepo).toEqual([])
  })

  it('refuses SQL that is not exactly what staging applied', async () => {
    const edited = fixture()
    writeFile(edited.root, `supabase/migrations/${edited.names[1]}`, 'drop table public.members;\n')
    expect(await planOf(edited)).toThrow(`${edited.names[1]}: the repo migration differs from the SQL staging applied`)

    const crlf = fixture()
    const text = readFileSync(join(crlf.root, `supabase/migrations/${crlf.names[0]}`), 'utf8')
    writeFile(crlf.root, `supabase/migrations/${crlf.names[0]}`, text.replaceAll('\n', '\r\n'))
    expect(await planOf(crlf)).toThrow('only in line endings; run from the working copy the staging apply used')

    const recorded = fixture()
    editJson<StagingResult>(recorded.root, `${recorded.stagingApply}/RESULT.json`, (result) => { result.phases[3].sha256 = 'c'.repeat(64) })
    expect(await planOf(recorded)).toThrow(`${recorded.names[1]}: staging recorded different SQL for this migration`)

    const pinned = fixture()
    rewriteStagingManifest(pinned, (manifest) => { manifest.files[2].sha256 = 'd'.repeat(64) })
    expect(await planOf(pinned)).toThrow(`${pinned.names[2]}: the staging manifest pinned different bytes`)

    const noCopy = fixture()
    rmSync(join(noCopy.root, `${noCopy.stagingApply}/release-${noCopy.names[2]}`))
    expect(await planOf(noCopy)).toThrow(`Staging evidence has no copy of ${noCopy.names[2]}`)

    const noRepo = fixture()
    rmSync(join(noRepo.root, `supabase/migrations/${noRepo.names[2]}`))
    expect(await planOf(noRepo)).toThrow(`The repo has no supabase/migrations/${noRepo.names[2]}`)

    const ownTransaction = fixture({ sql: (name) => `begin;\ncreate index example_${name.slice(0, 14)}_idx on public.example (id);\ncommit;\n` })
    expect(await planOf(ownTransaction)).toThrow('has its own transaction control')
  })

  it('refuses staging evidence that is missing, failed, or from another run', async () => {
    const missing = fixture()
    rmSync(join(missing.root, `${missing.stagingApply}/RESULT.json`))
    expect(await planOf(missing)).toThrow(`Staging evidence missing: ${missing.stagingApply}/RESULT.json`)

    const cases: [string, (result: StagingResult) => void][] = [
      ['The staging apply did not pass', (result) => { result.result = 'STOP' }],
      ['for a different release', (result) => { result.release = 'flat-booking-fee-20261128' }],
      ['not from the staging apply itself', (result) => { result.target = 'local:rally_staging_backup_20261201_r1_dryrun' }],
      ['beforeMarker is not the schema staging had', (result) => { result.preReleaseMarker = 'c'.repeat(32) }],
      ['afterMarker is not the schema staging ended at', (result) => { result.postReleaseMarker = 'c'.repeat(32) }],
      ['committed, in this order', (result) => { result.phases.splice(2, 2, result.phases[3], result.phases[2]) }],
      ['committed, in this order', (result) => { result.phases[4].committed = false }],
      ['committed, in this order', (result) => { result.phases = result.phases.filter((phase) => phase.migration !== result.phases[3].migration) }],
      ['Staging did not run example_fixes_postflight.sql', (result) => { result.postChecks = result.postChecks.slice(1) }],
      ['Unexpected postflight', (result) => { result.postChecks.push({ file: '../../escape.sql' }) }],
    ]
    for (const [message, change] of cases) {
      const fx = fixture()
      editJson(fx.root, `${fx.stagingApply}/RESULT.json`, change)
      expect(await planOf(fx), message).toThrow(message)
    }

    const tampered = fixture()
    editJson<StagingManifest>(tampered.root, `${tampered.stagingApply}/release-manifest.json`, (manifest) => { manifest.definition.migrations.pop() })
    expect(await planOf(tampered)).toThrow('release-manifest.json is not the manifest staging applied')

    const otherList = fixture()
    rewriteStagingManifest(otherList, (manifest) => { manifest.definition.migrations.pop() })
    expect(await planOf(otherList)).toThrow('Staging applied a different list of migrations')

    const failedOwn = fixture()
    saveJson(failedOwn.root, `${failedOwn.stagingApply}/post-example_fixes_postflight.json`, [{ check_name: 'fix_in_place', required: true, ok: false }])
    expect(await planOf(failedOwn)).toThrow('example_fixes_postflight.sql failed on staging')

    const noRows = fixture()
    rmSync(join(noRows.root, `${noRows.stagingApply}/post-older_release_postflight.json`))
    expect(await planOf(noRows)).toThrow('Staging evidence for older_release_postflight.sql is incomplete')

    const placeholder = fixture()
    expect(await planOf(placeholder, { [placeholder.id]: { ...placeholder.entry, afterMarker: '<postReleaseMarker>' } }))
      .toThrow('beforeMarker and afterMarker must be schema fingerprints')
    const otherMarker = fixture()
    expect(await planOf(otherMarker, { [otherMarker.id]: { ...otherMarker.entry, afterMarker: 'f'.repeat(32) } }))
      .toThrow('afterMarker is not the schema staging ended at')
    const swapped = fixture()
    const [first, second, third] = swapped.names
    expect(await planOf(swapped, { [swapped.id]: { ...swapped.entry, migrations: [second, first, third] } })).toThrow('version order')
  })

  it('wants the earlier migrations to be exactly the history staging had before the release', async () => {
    const extra = fixture()
    writeFile(extra.root, 'supabase/migrations/20261015000000_not_on_staging.sql', 'select 1;\n')
    expect(await planOf(extra)).toThrow('Expected 3 earlier migrations in the repo')

    const between = fixture()
    writeFile(between.root, 'supabase/migrations/20261201100050_left_out.sql', 'select 1;\n')
    expect(await planOf(between)).toThrow('other migrations between the release\'s first and last')

    const history = fixture()
    rewriteStagingManifest(history, (manifest) => { manifest.definition.baseVersions = [...manifest.definition.baseVersions.slice(0, 2), '20261001000009'] })
    expect(await planOf(history)).toThrow('not the history staging had before this release')

    const count = fixture()
    expect(await planOf(count, { [count.id]: { ...count.entry, beforeCount: 0 } })).toThrow('beforeCount must be the number of earlier migrations')
  })
})

describe('migrations staging had outside a release', () => {
  const caught = '20261130100000_direct_fix.sql'
  const text = 'select E\'a\\\\b\', "Quoted"\n\tfrom public.example;\n'
  const historyFile = 'docs/release-private/staging-backup-example-r1/history_data.sql'
  const base = 'docs/release-private/example-base-staging-apply-r1'

  async function caughtUp() {
    const { historyStatement } = await load()
    const fx = fixture()
    writeFile(fx.root, `supabase/migrations/${caught}`, text)
    writeFile(fx.root, `${fx.stagingApply}/release-${caught}`, text)
    writeFile(fx.root, historyFile, `COPY supabase_migrations.schema_migrations FROM stdin;\n20261130100000\t${historyStatement(text)}\tdirect_fix\n\\.\n`)
    rewriteStagingManifest(fx, (manifest) => {
      manifest.definition.baseVersions.push('20261130100000')
      manifest.files.push({ path: `supabase/migrations/${caught}`, sha256: sha(text) })
    })
    editJson<StagingResult>(fx.root, `${fx.stagingApply}/RESULT.json`, (result) => { result.preReleaseMarker = 'd'.repeat(32) })
    saveJson(fx.root, `${base}/after-fingerprint.json`, [{ category: '!fingerprint', identity: 'md5', details: 'a'.repeat(32) }])
    const entry = { ...fx.entry, catchUp: { migrations: [caught], stagingHistory: historyFile, stagingMarker: 'd'.repeat(32), base } }
    return { ...fx, entry, table: { [fx.id]: entry } } as Fixture & { entry: typeof entry }
  }

  it('applies them first and expects production without them', async () => {
    const { historyStatement, planRelease } = await load()
    expect(historyStatement('a\\b "c"\n')).toBe('{"a\\\\\\\\b \\\\"c\\\\"\\n"}')
    const fx = await caughtUp()
    const plan = planRelease(fx.id, { root: fx.root, table: fx.table })
    expect(plan.transactions.map((t: { name: string }) => t.name)).toEqual([caught, ...fx.names])
    expect(plan.beforeVersions).toEqual(fx.earlier.map((name) => name.slice(0, 14)))
    expect(plan.manifest).toMatchObject({ catchUp: fx.entry.catchUp, migrations: [{ name: caught, sha256: sha(text) }, {}, {}, {}] })
    expect(plan.stagingFingerprints.before).toBe(join(fx.root, base, 'after-fingerprint.json'))
  })

  it('refuses other SQL, a missing history row, another base, or production history that skips them', async () => {
    const edited = await caughtUp()
    writeFile(edited.root, historyFile, `20261130100000\t{"select 1;"}\tdirect_fix\n`)
    expect(await planOf(edited)).toThrow(`${caught}: not the SQL in staging's own migration history`)
    const absent = await caughtUp()
    writeFile(absent.root, historyFile, '')
    expect(await planOf(absent)).toThrow('not the SQL in staging\'s own migration history')
    const otherBase = await caughtUp()
    saveJson(otherBase.root, `${base}/after-fingerprint.json`, [{ category: '!fingerprint', identity: 'md5', details: 'e'.repeat(32) }])
    expect(await planOf(otherBase)).toThrow('catchUp.base did not end at beforeMarker')
    const undeclared = await caughtUp()
    expect(await planOf(undeclared, { [undeclared.id]: { ...undeclared.entry, catchUp: undefined, beforeMarker: 'd'.repeat(32) } }))
      .toThrow('Expected 3 earlier migrations in the repo')
    const late = await caughtUp()
    expect(await planOf(late, { [late.id]: { ...late.entry, catchUp: { ...late.entry.catchUp, migrations: ['20261202100000_late.sql'] } } }))
      .toThrow('come before the release\'s own')
  })
})

describe('postchecks', () => {
  it('flags only the failures staging did not have', async () => {
    const { comparePostflight } = await load()
    const staged = { failed: ['ledger_has_older'], required: ['ledger_has_older', 'older_still_holds', 'other_check'] }
    const rows = (failing: string[], names = staged.required) => names.map((check_name) => ({ check_name, required: true, ok: !failing.includes(check_name) }))
    expect(comparePostflight({ rows: rows(['ledger_has_older']) }, staged)).toEqual({ checks: 3, failed: ['ledger_has_older'], newFailures: [], missing: [] })
    expect(comparePostflight({ rows: rows([]) }, staged).newFailures).toEqual([])
    expect(comparePostflight({ rows: rows(['ledger_has_older', 'other_check']) }, staged).newFailures).toEqual(['other_check'])
    expect(comparePostflight({ rows: [...rows([]), { check_name: 'info_only', required: false, ok: false }] }, staged).newFailures).toEqual([])
    // A required check staging ran that production did not return is a failure too.
    expect(comparePostflight({ rows: rows([], ['ledger_has_older', 'older_still_holds']) }, staged))
      .toMatchObject({ newFailures: ['other_check'], missing: ['other_check'] })
    expect(comparePostflight({ error: 'canceling statement due to statement timeout' }, staged))
      .toMatchObject({ checks: 0, error: 'canceling statement due to statement timeout' })
  })

  it('passes only at staging\'s after-state, with a clean own postflight and nothing new failing', async () => {
    const { postcheckVerdict } = await load()
    const own = 'example_fixes_postflight.sql'
    const clean = { file: own, checks: 3, failed: [], newFailures: [], missing: [] }
    const older = { file: 'older_release_postflight.sql', checks: 2, failed: ['ledger_has_older'], newFailures: [], missing: [] }
    // A postflight staging did not run for this release never decides the verdict, whatever it shows.
    const report = { markerMatchesStaging: true, ledgerMatchesAfter: true, postflights: [clean, older],
      unjudged: [{ file: 'newer_release_postflight.sql', judged: false, checks: 4, failed: ['ledger_has_newer', 'new_function_exists'] }] }
    expect(postcheckVerdict(report, own)).toEqual({ ownPostflightClean: true, pass: true })
    expect(postcheckVerdict({ ...report, markerMatchesStaging: false }, own).pass).toBe(false)
    expect(postcheckVerdict({ ...report, ledgerMatchesAfter: false }, own).pass).toBe(false)
    expect(postcheckVerdict({ ...report, postflights: [{ ...clean, failed: ['fix_in_place'], newFailures: ['fix_in_place'] }, older] }, own))
      .toEqual({ ownPostflightClean: false, pass: false })
    expect(postcheckVerdict({ ...report, postflights: [{ ...clean, checks: 0 }, older] }, own).ownPostflightClean).toBe(false)
    expect(postcheckVerdict({ ...report, postflights: [{ ...clean, missing: ['grants_unchanged'] }, older] }, own).ownPostflightClean).toBe(false)
    expect(postcheckVerdict({ ...report, postflights: [older] }, own).ownPostflightClean).toBe(false)
    expect(postcheckVerdict({ ...report, postflights: [clean, { ...older, newFailures: ['older_still_holds'] }] }, own).pass).toBe(false)
    expect(postcheckVerdict({ ...report, postflights: [clean, { ...older, error: 'timeout' }] }, own).pass).toBe(false)
  })

  it('reports repo postflights staging did not run for the release, and keeps staging\'s copies of those it did', async () => {
    const { describeUnjudged, planRelease } = await load()
    const fx = fixture({ extraRepoPostflights: ['newer_release_postflight.sql', 'staging_backfill_postflight.sql'] })
    // A later branch edits a postflight this release was judged by: the run still uses the copy staging ran.
    writeFile(fx.root, 'supabase/verification/older_release_postflight.sql', '-- edited by a later release\nselect 2;\n')
    const plan = planRelease(fx.id, { root: fx.root, table: fx.table })
    expect(plan.postflights[1]).toMatchObject({ file: 'older_release_postflight.sql', failed: ['ledger_has_older'],
      required: ['ledger_has_older', 'older_still_holds'] })
    expect(plan.postflights[1].sql).toContain('-- older_release_postflight.sql')
    expect(plan.checksDifferFromRepo).toEqual(['older_release_postflight.sql'])
    expect(plan.unjudged).toEqual(['newer_release_postflight.sql', 'staging_backfill_postflight.sql'])
    expect(describeUnjudged('newer_release_postflight.sql', { rows: [{ check_name: 'ledger_has_newer', required: true, ok: false }] }))
      .toMatchObject({ file: 'newer_release_postflight.sql', judged: false, checks: 1, failed: ['ledger_has_newer'] })
    expect(describeUnjudged('newer_release_postflight.sql', { error: 'function public.f(uuid) does not exist' }))
      .toMatchObject({ judged: false, checks: 0, error: 'function public.f(uuid) does not exist' })
  })

  it('lists the fingerprint rows that differ from staging', async () => {
    const { fingerprintDifferences } = await load()
    const staging = [{ category: '!fingerprint', identity: 'md5', details: 'a' }, { category: 'function', identity: 'f()', details: 'x' },
      { category: 'table', identity: 't', details: 'y' }]
    const production = [{ category: '!fingerprint', identity: 'md5', details: 'b' }, { category: 'function', identity: 'f()', details: 'z' },
      { category: 'grant', identity: 'g', details: 'w' }]
    expect(fingerprintDifferences(staging, staging)).toEqual([])
    expect(fingerprintDifferences(production, staging)).toEqual([{ key: 'function|f()', production: 'z', staging: 'x' },
      { key: 'grant|g', production: 'w', staging: null }, { key: 'table|t', production: null, staging: 'y' }])
  })
})

describe('ledger and failures', () => {
  it('tells a fresh, a partly applied and a finished release apart', async () => {
    const { ledgerState, planRelease, readiness } = await load()
    const fx = fixture()
    const plan = planRelease(fx.id, { root: fx.root, table: fx.table })
    const fresh = ledgerState([...plan.beforeVersions], plan)
    expect(fresh).toMatchObject({ count: 3, matchesBefore: true, matchesAfter: false, releaseVersionsInLedger: [], partlyApplied: false })
    expect(readiness(fresh, plan.beforeMarker, plan)).toEqual({ ready: true, reasons: [] })
    expect(readiness(fresh, 'e'.repeat(32), plan).reasons).toEqual(['the production schema is not the state this release was tested on'])
    expect(readiness(ledgerState(plan.beforeVersions.slice(1), plan), plan.beforeMarker, plan).reasons)
      .toEqual(['the production migration ledger is not the expected one'])

    const partly = ledgerState([...plan.beforeVersions, '20261201100000'], plan)
    expect(partly).toMatchObject({ matchesBefore: false, partlyApplied: true, releaseVersionsInLedger: ['20261201100000'] })
    expect(readiness(partly, plan.beforeMarker, plan).reasons[0]).toBe('this release is already partly in the production ledger (20261201100000)')

    const done = ledgerState(plan.afterVersions, plan)
    expect(done).toMatchObject({ matchesAfter: true, partlyApplied: false, laterVersions: [] })
    expect(readiness(done, plan.afterMarker, plan)).toMatchObject({ ready: false })
    expect(ledgerState([...plan.afterVersions, '20261202090000'], plan)).toMatchObject({ matchesAfter: false, laterVersions: ['20261202090000'] })
  })

  it('says plainly which migrations stayed applied when one fails', async () => {
    const { failureReport, planRelease } = await load()
    const fx = fixture()
    const plan = planRelease(fx.id, { root: fx.root, table: fx.table })
    const [first, second, third] = fx.names

    const middle = failureReport(plan, { index: 1, error: new Error('canceling statement due to lock timeout'), committed: false, rollback: 'done',
      ledger: [...plan.beforeVersions, first.slice(0, 14)] })
    expect(middle).toMatchObject({ failedMigration: second, failedStep: 2, steps: 3, failedMigrationCommitted: false, committedBefore: [first],
      notAttempted: [third], ledgerAfterFailure: [first] })
    expect(middle.statement).toContain(`Migration 2 of 3, ${second}, failed and was rolled back: canceling statement due to lock timeout.`)
    expect(middle.statement).toContain(`The one before it (${first}) was committed in its own transaction and stays applied, so production now holds part of this release`)
    expect(middle.statement).toContain(`Not attempted: ${third}.`)
    expect(middle.statement).toContain(`The production ledger now holds 1 of its migrations (${first}).`)
    expect(middle.statement).toContain('Do not run --apply again')

    const firstFails = failureReport(plan, { index: 0, error: 'syntax error at or near "creat"', committed: false, rollback: 'done', ledger: [...plan.beforeVersions] })
    expect(firstFails.committedBefore).toEqual([])
    expect(firstFails.statement).toContain('No migration of this release was committed before it.')
    expect(firstFails.statement).toContain(`Not attempted: ${second}, ${third}.`)
    expect(firstFails.statement).toContain('Production holds nothing of this release')

    const lost = failureReport(plan, { index: 2, error: new Error('Connection terminated unexpectedly'), committed: false,
      rollback: 'Client was closed and is not queryable', ledger: null })
    expect(lost.statement).toContain('its rollback did not complete (Client was closed and is not queryable)')
    expect(lost.statement).toContain(`The 2 before it (${first}, ${second}) were each committed in their own transaction and stay applied`)
    expect(lost.statement).toContain('could not be read afterwards; run --check before anything else')
    expect(lost.ledgerAfterFailure).toBeNull()

    const committedThenLost = failureReport(plan, { index: 0, error: new Error('Connection terminated'), committed: true,
      rollback: 'not needed: it was committed', ledger: null })
    expect(committedThenLost.statement).toContain(`Migration 1 of 3, ${first}, was committed, but the ledger check after it failed`)
    expect(committedThenLost.statement).not.toContain('No migration of this release was committed')
    expect(committedThenLost.statement).toContain('Do not run --apply again')
  })
})
