// Synthetic clocks and workload events exercise the verifier only. These
// examples carry no attestation and never enter a distribution or channel.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, mkdtempDisposableSync, openSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { build, buildId, observation, ReleaseLoad, type Observation } from '../../tools/release-load.ts'
import { labProbe, matchLoad, measurements } from '../../tools/release-observations.ts'
import { signingFiles, signingPredecessor } from '../../tools/release-request.ts'
import { signedTarget } from '../../deploy/attestation.ts'

const hex = 'f'.repeat(64)
const image = (name: string) => 'example.test/' + name + '@sha256:' + hex
const identity = build.parse({
  version: '0.0.0-fixture',
  commit: 'd'.repeat(40),
  platform: 'linux/amd64',
  schema: 1,
  lock: hex,
  web: hex,
  migrations: hex,
  bundle: hex,
  images: Object.fromEntries(
    ['app', 'worker', 'browser', 'postgres', 'valkey', 'proxy'].map((name) => [name, image(name)]),
  ),
})
const fingerprint = buildId(identity)
await test('the lab probe emits individual timings without response content or a precomputed summary', async () => {
  const lines: string[] = []
  const probe = labProbe(identity, (line) => lines.push(line))
  const body = await probe.read('plain', 'details', () => Promise.resolve('private page data'))
  assert.equal(body, 'private page data')
  assert.equal(lines.length, 1)
  assert.ok(lines[0]!.endsWith('\n'))
  assert.ok(!lines[0]!.includes(body))
  const raw = JSON.parse(lines[0]!) as { build: string; event: Observation['event'] }
  assert.equal(raw.build, fingerprint)
  assert.ok(raw.event.type === 'read' && raw.event.durationUs > 0)
  await assert.rejects(
    probe.read('rendered', 'dashboard', () => Promise.reject(new Error('Read failed'))),
  )
  assert.equal(lines.length, 1)
})
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0')
const start = 1700000000000
const hour = 3600000
const duration = 168 * hour
const day = 24 * hour
const sample = {
  peakBytes: 500 * 1048576,
  workerStartedMs: start - 1000,
  oomKills: 0,
  active: 0,
  held: 0,
  queued: 0,
  used: 0,
  databaseBytes: 1,
  logBytes: 0,
} as const
const first: Observation = {
  v: 1,
  session: id(0),
  seq: 0,
  atMs: start,
  elapsedMs: 0,
  build: fingerprint,
  event: {
    type: 'start',
    suite: 'fixture',
    cpus: 4,
    memoryLimitBytes: 8589934592,
    slots: 2,
    jobLimit: 51000,
    ...sample,
  },
}

type Options = {
  duration?: number
  boots?: number
  peak?: number
  over?: boolean
  loss?: boolean
  unpaced?: boolean
  slow?: boolean
  missing?: boolean
  denial?: boolean
  late?: boolean
}
function synthetic(send: (row: Observation) => void, opts: Options = {}) {
  send(first)
  let seq = 1,
    beat = 1,
    used = 0
  const push = (elapsedMs: number, event: Observation['event']) =>
    send({ ...first, seq: seq++, atMs: start + elapsedMs, elapsedMs, event })
  const health = (i: number) => ({
    ...sample,
    used,
    workerStartedMs: start + Math.min(i, opts.boots ?? 10) * 300000 - 1,
    active: i === 1 && opts.over ? 3 : 0,
    peakBytes: i === 1 ? (opts.peak ?? 600) * 1048576 : sample.peakBytes,
  })
  function until(time: number) {
    while (beat * 300000 <= time) {
      push(beat * 300000, { type: 'health', ...health(beat) })
      beat++
    }
  }
  for (let n = 1; n <= 1000; n++) push(0, { type: 'accepted', id: id(n) })
  push(0, { type: 'burstDue', due: 1000 })
  for (let n = 1; n <= 100; n++)
    push(n, { type: 'read', mode: 'queue', query: 'dashboard', durationUs: 500 })
  for (let n = 1; n <= 1000; n++) push(100, { type: 'completed', id: id(n), success: true })
  used = 1000
  for (let n = 0; n < 50000; n++) {
    const at = 200 + (opts.unpaced ? n : n * 1728)
    until(at)
    push(at, { type: 'accepted', id: id(n + 1001) })
    if ((!opts.missing && !opts.late) || n !== 49999)
      push(at + 1, { type: 'completed', id: id(n + 1001), success: !opts.loss || n !== 1999 })
    used++
  }
  until(day + 200)
  if (opts.late) push(day + 200, { type: 'completed', id: id(51000), success: true })
  push(day + 200, {
    type: 'overBudget',
    status: opts.denial ? 202 : 409,
    error: opts.denial ? 'other' : 'limit_reached',
  })
  let t = day + 300
  let next = 60000
  for (const mode of ['plain', 'rendered'] as const) {
    const baseline = id(next++)
    push(t++, { type: 'crawl', mode, transport: 'http', id: baseline })
    push(t++, { type: 'crawled', id: baseline, pages: mode === 'plain' ? 12000 : 10000 })
    const runs = Array.from({ length: 4 }, () => id(next++))
    for (const run of runs) push(t++, { type: 'crawl', mode, transport: 'http', id: run })
    for (const query of ['dashboard', 'summary', 'details', 'board'] as const)
      for (let n = 0; n < 100; n++) {
        const slowest = query === 'board' && mode === 'rendered'
        const durationUs = slowest ? (n >= 95 ? 600000 : opts.slow ? 300000 : 216543) : 5000
        push(t++, { type: 'read', mode, query, durationUs })
      }
    for (const run of runs) push(t++, { type: 'crawled', id: run, pages: 400 })
  }
  const end = opts.duration ?? duration
  until(end)
  push(end, { type: 'finish', ...health(beat - 1) })
}

await test('the private raw record derives every signed metric and hash for one exact build', async () => {
  mkdirSync('.agent-work/staging', { recursive: true })
  using temp = mkdtempDisposableSync('.agent-work/staging/load-fixture-')
  const path = join(temp.path, 'private')
  const out = openSync(path, 'wx')
  const hash = createHash('sha256')
  let pending = ''
  try {
    synthetic((row) => {
      pending += JSON.stringify(row) + '\n'
      if (pending.length >= 64000) {
        writeSync(out, pending)
        hash.update(pending)
        pending = ''
      }
    })
    writeSync(out, pending)
    hash.update(pending)
  } finally {
    closeSync(out)
  }
  const data = await measurements(path, identity)
  const load = {
    durationHours: 168,
    restarts: 10,
    burst: 1000,
    jobsInOneDay: 50000,
    lostJobs: 0,
    limitViolations: 0,
    pages: 10000,
    parallelRuns: 4,
    p95Milliseconds: 216.543,
    maxMemoryMiB: 600,
    observations: hash.digest('hex'),
  } as const
  assert.deepEqual(data, { build: fingerprint, load, suite: 'fixture' })
  assert.throws(() => matchLoad(data, { ...identity, load }))
  // Test the comparison itself with an in-memory object, never signed or written.
  const compared = { ...data, suite: 'release' as const }
  matchLoad(compared, { ...identity, load })
  for (const key of Object.keys(load) as (keyof typeof load)[]) {
    const changed = { ...load, [key]: typeof load[key] === 'number' ? Number(load[key]) + 1 : hex }
    assert.throws(() => matchLoad(compared, { ...identity, load: changed }), key)
  }
  const other = { ...identity, images: { ...identity.images, worker: image('other-worker') } }
  const proxy = { freshInstall: true, upgrade: true, openTab: true, revocation: true, stream: true }
  const checks = {
    independentInstaller: 'fixture',
    caddy: proxy,
    nginx: proxy,
    isolatedNetwork: true,
    restore: { files: true, newEpoch: true, revocations: true, pausedDispatch: true },
    mcp: [
      { client: 'fixture', version: '1', protocol: '2025-11-25', revocation: true, reconnect: true },
    ],
  }
  const manifest = {
    images: { app: hex, worker: hex, browser: hex },
    predecessors: [{ version: '0.0.0', schema: 1, fixture: true, webCompatible: true }],
  }
  assert.throws(() => signingPredecessor({ predecessors: [] }), /before starting the lab/)
  assert.throws(() =>
    signingPredecessor({ predecessors: [...manifest.predecessors, ...manifest.predecessors] }),
  )
  assert.equal(signingPredecessor(manifest).version, '0.0.0')
  assert.throws(() => signingFiles(identity, manifest, checks, data))
  assert.throws(() => signingFiles(other, manifest, checks, compared))
  assert.throws(() => signingFiles(identity, manifest, { ...checks, load }, compared))
  assert.throws(() => signingFiles(identity, manifest, { ...checks, nginx: null }, compared))
  const files = signingFiles(identity, manifest, checks, compared)
  assert.deepEqual([...files.keys()], ['release.json', 'app.target', 'worker.target', 'browser.target'])
  assert.deepEqual(
    files.get('worker.target'),
    signedTarget({ ...identity, service: 'worker', source: hex, ref: identity.images.worker }),
  )
  assert.deepEqual(JSON.parse(files.get('release.json')!.toString()), {
    ...identity,
    ...checks,
    previousVersion: '0.0.0',
    load,
  })
  await assert.rejects(measurements(path, other))
  assert.throws(() => matchLoad(compared, { ...other, load }))
})

await test('elapsed time alone, lumped daily traffic, losses and a slow read group cannot pass', () => {
  for (const options of [
    { duration: duration - 1 },
    { boots: 9 },
    { peak: 8193 },
    { over: true },
    { loss: true },
    { unpaced: true },
    { missing: true },
    { slow: true },
    { denial: true },
    { late: true },
  ]) {
    const run = new ReleaseLoad()
    synthetic((row) => run.add(row), options)
    assert.throws(() => run.result(hex), JSON.stringify(options))
  }
})

await test('missing intervals, mixed builds, reordered samples and unpaired operations fail closed', async () => {
  const next = { ...first, seq: 1, event: { type: 'health', ...sample } } as const
  for (const row of [
    { ...next, session: id(1) },
    { ...next, seq: 2 },
    { ...next, elapsedMs: 300001, atMs: start + 300001 },
    { ...next, build: hex },
    { ...next, atMs: start + 90000 },
    { ...next, event: { type: 'completed', id: id(2), success: true } as const },
  ]) {
    const run = new ReleaseLoad()
    run.add(first)
    assert.throws(() => run.add(row))
  }
  const run = new ReleaseLoad()
  run.add(first)
  const row: Observation = { ...next, event: { type: 'accepted', id: id(1) } }
  run.add(row)
  assert.throws(() => run.add({ ...row, seq: 2 }))
  assert.throws(() => run.result(hex))
  assert.throws(() => observation.parse({ ...next, event: { ...sample, type: 'health', oomKills: 1 } }))
  mkdirSync('.agent-work/staging', { recursive: true })
  using dir = mkdtempDisposableSync('.agent-work/staging/invalid-load-')
  for (const invalid of [
    '{"v":1,"v":1}\n',
    'not-json\n',
    JSON.stringify(first),
    'x'.repeat(2049) + '\n',
  ]) {
    const file = join(dir.path, 'invalid')
    writeFileSync(file, invalid)
    await assert.rejects(measurements(file, identity))
  }
})
