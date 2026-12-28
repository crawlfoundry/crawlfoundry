// Run only on a disposable Linux host. The observer remains alive across
// operator handoffs. Never splice streams or replay saved measurements.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { build, buildId } from './release-load.ts'
import { labProbe, measurements } from './release-observations.ts'
import {
  configuration,
  connectLab,
  InvalidRun,
  jobLimit,
  memoryLimitBytes,
  type Config,
  type Lab,
} from './release-soak-host.ts'
import { labClient, type Api } from './release-soak-http.ts'
import { crawlWork, hour, queueWork } from './release-soak-work.ts'

const phase = z.enum([
  'burst',
  'day',
  'plain',
  'rendered',
  'parallel-plain',
  'parallel-rendered',
  'endurance',
  'complete',
  'failed',
])
type Phase = z.infer<typeof phase>
const status = z.strictObject({
  phase,
  accepted: z.int().nonnegative(),
  completed: z.int().nonnegative(),
  elapsedMinutes: z.int().nonnegative(),
  restarts: z.int().nonnegative(),
  state: z.enum(['running', 'waiting', 'interrupted', 'complete', 'failed']),
  checkpoint: z.uuid().nullable(),
})
const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'))
function privatePath(file: string, directory = false) {
  const info = lstatSync(file)
  if (
    info.uid !== process.getuid?.() ||
    info.mode & 0o077 ||
    !(directory ? info.isDirectory() : info.isFile() && info.nlink === 1)
  )
    throw new Error('Expected private lab path')
}

export function resumeFile(raw: unknown, stage: string, age: number) {
  const current = status.parse(raw)
  if (
    age < 0 ||
    age > 300000 ||
    current.phase !== stage ||
    !current.checkpoint ||
    !['waiting', 'interrupted'].includes(current.state)
  )
    throw new Error('No matching checkpoint')
  return current.checkpoint + '.resume'
}

function resume(run: string, stage: string) {
  privatePath(run, true)
  const file = join(run, 'progress.json')
  const marker = resumeFile(read(file), stage, Date.now() - lstatSync(file).mtimeMs)
  writeFileSync(join(run, marker), 'resume\n', { flag: 'wx', mode: 0o600 })
}

async function observe(
  run: string,
  config: Config,
  identity: z.infer<typeof build>,
  lab: Lab,
  api: Api,
  abort: AbortController,
) {
  mkdirSync(run, { mode: 0o700 })
  const file = join(run, 'build.json')
  writeFileSync(file, JSON.stringify(identity) + '\n', { flag: 'wx', mode: 0o600 })
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, 'release-observations.ts'), '--record', file, run],
    {
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  let closing = false
  const stop = () => abort.abort()
  child.stdin.on('error', stop)
  child.once('error', stop)
  child.once('exit', (code) => {
    if (code !== 0 || !closing) stop()
  })
  const result = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)))
  let summary = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (text: string) => {
    summary += text
  })
  const { signal } = abort
  const probe = labProbe(identity, (line) => {
    signal.throwIfAborted()
    if (child.stdin.writableLength > 1024 * 1024) throw new InvalidRun('Observer backlog')
    child.stdin.write(line)
  })
  const jobs = queueWork(api, lab, probe)
  const crawls = crawlWork(config, api, probe)
  const started = performance.now()
  let stage: Phase = 'burst'
  let state: z.infer<typeof status>['state'] = 'running'
  let checkpoint: string | null = null
  let restarts = 0
  function save() {
    const current = status.parse({
      phase: stage,
      state,
      checkpoint,
      restarts,
      elapsedMinutes: Math.floor((performance.now() - started) / 60000),
      ...jobs.progress(),
    })
    const temp = join(run, 'progress.new')
    writeFileSync(temp, JSON.stringify(current) + '\n', { mode: 0o600 })
    renameSync(temp, join(run, 'progress.json'))
  }
  async function untilReady(interrupted: boolean) {
    checkpoint = randomUUID()
    state = interrupted ? 'interrupted' : 'waiting'
    save()
    console.error('Waiting for operator · ' + stage)
    while (!existsSync(join(run, checkpoint + '.resume'))) await wait(2000, undefined, { signal })
    checkpoint = null
    state = 'running'
    save()
  }
  async function drive(
    name: Phase,
    action: () => Promise<unknown>,
    canResume: () => boolean = () => true,
  ) {
    stage = name
    if (name !== 'day' && name !== 'parallel-rendered') await untilReady(false)
    save()
    for (;;) {
      signal.throwIfAborted()
      try {
        await lab.health()
        await api.login()
        await action()
        return
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof InvalidRun || error instanceof z.ZodError) throw error
        if (!canResume()) throw new InvalidRun('Invalid interactive window', { cause: error })
        await untilReady(true)
      }
    }
  }
  let previous = 0
  let last = started
  let busy: Promise<void> | undefined
  async function sample() {
    const sample = await lab.health()
    if (previous && previous !== sample.workerStartedMs) restarts++
    previous = sample.workerStartedMs
    probe.report({ type: 'health', ...sample })
    last = performance.now()
    save()
  }
  // A browser profile swap may take a few seconds. Never miss the five-minute
  // sampling boundary. A stopped observer always invalidates this run.
  let timer: NodeJS.Timeout | undefined
  try {
    const first = await lab.health()
    if (first.held || first.used || first.queued || first.active)
      throw new Error('Expected fresh counters')
    previous = first.workerStartedMs
    probe.report({
      type: 'start',
      suite: 'release',
      cpus: 4,
      memoryLimitBytes,
      slots: lab.slots,
      jobLimit,
      ...first,
    })
    save()
    timer = setInterval(() => {
      if (performance.now() - last > 220000) stop()
      if (!busy && !signal.aborted)
        busy = sample()
          .catch((error: unknown) => {
            if (error instanceof InvalidRun || error instanceof z.ZodError) stop()
            console.error('Lab sample unavailable')
          })
          .finally(() => {
            busy = undefined
          })
    }, 60000)
    await jobs.prepare()
    await drive('day', jobs.day)
    await drive('plain', crawls.plain.measure)
    await drive('rendered', crawls.rendered.measure)
    await drive('parallel-plain', crawls.plain.parallel, crawls.plain.canResume)
    await drive('parallel-rendered', crawls.rendered.parallel, crawls.rendered.canResume)
    stage = 'endurance'
    save()
    // Schedule fresh restarts after the HTTP workloads. Count only observed
    // starts. Never restart a busy worker to manufacture a successful result.
    for (let i = 0; i < 10; i++) {
      await wait(hour, undefined, { signal })
      await busy
      const meter = await lab.meter()
      if (meter.active || meter.queued || meter.held || meter.used !== jobLimit)
        throw new Error('Expected idle worker')
      await lab.restart()
      await wait(30000, undefined, { signal })
      await busy
      await sample()
    }
    while (performance.now() - started < 168 * hour + 120000) await wait(60000, undefined, { signal })
    clearInterval(timer)
    await busy
    const end = await lab.health()
    if (end.active || end.queued || end.held || end.used !== jobLimit || restarts < 10)
      throw new Error('Incomplete lab run')
    probe.report({ type: 'finish', ...end })
    closing = true
    child.stdin.end()
    const exit = await result
    const verified = await measurements(join(run, 'measurements.jsonl'), identity)
    if (exit !== 0 || verified.suite !== 'release' || !isDeepStrictEqual(verified, JSON.parse(summary)))
      throw new Error('Lab replay mismatch')
    writeFileSync(join(run, 'summary.json'), JSON.stringify(verified) + '\n', {
      flag: 'wx',
      mode: 0o600,
    })
    stage = 'complete'
    state = 'complete'
    save()
  } finally {
    clearInterval(timer)
    if (!closing) child.stdin.end()
    if (stage !== 'complete') {
      stage = 'failed'
      state = 'failed'
      checkpoint = null
      save()
    }
  }
}

async function main(args: string[]) {
  const [action, file, settings, output] = args
  if (!file) throw new Error('Missing lab inputs')
  if (action === 'status' && args.length === 2) {
    privatePath(file, true)
    const { checkpoint, ...visible } = status.parse(read(join(file, 'progress.json')))
    console.log(JSON.stringify({ ...visible, canResume: !!checkpoint }))
  } else if (action === 'resume' && args.length === 3 && settings) {
    resume(file, settings)
  } else if (
    settings &&
    ((action === 'check' && args.length === 3) || (action === 'start' && args.length === 4 && output))
  ) {
    privatePath(settings)
    const config = configuration.parse(read(settings))
    const identity = build.parse(read(file))
    const lab = await connectLab(config, identity)
    const abort = new AbortController()
    process.once('SIGINT', () => abort.abort())
    process.once('SIGTERM', () => abort.abort())
    const api = labClient(config, identity.version, abort.signal)
    const initial = await lab.health()
    if (
      initial.held ||
      initial.used ||
      initial.queued ||
      initial.active ||
      initial.peakBytes > memoryLimitBytes
    )
      throw new Error('Use an empty lab')
    await api.login()
    console.log('Lab ready · ' + buildId(identity))
    if (action === 'start' && output) await observe(resolve(output), config, identity, lab, api, abort)
  } else throw new Error('Expected check, start, status or resume')
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Lab blocked. Check the isolated host, private inputs and progress before continuing.')
    process.exitCode = 1
  })
}
