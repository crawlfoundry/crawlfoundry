import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, lstatSync, readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { evidence } from '../deploy/attestation.ts'
import {
  type build,
  buildId,
  event,
  observation,
  ReleaseLoad,
  type Observation,
} from './release-load.ts'

// One bounded ASCII object per line. The exact bytes being checked also
// supply the signed digest. Reject duplicate keys and noncanonical numbers.
const maxLine = 2048
const maxBytes = 1024 ** 3
async function* lines(source: AsyncIterable<unknown>, hash?: ReturnType<typeof createHash>) {
  let tail = ''
  let length = 0
  for await (const chunk of source) {
    const bytes = z.instanceof(Buffer).parse(chunk)
    length += bytes.length
    if (length > maxBytes) throw new Error('Observation stream too large')
    hash?.update(bytes)
    const blocks = (tail + bytes.toString('latin1')).split('\n')
    tail = blocks.pop()!
    if (tail.length > maxLine) throw new Error('Observation line too long')
    for (const line of blocks) {
      if (!line.length || line.length > maxLine) throw new Error('Invalid observation line')
      const raw: unknown = JSON.parse(line)
      if (JSON.stringify(raw) !== line) throw new Error('Use compact JSON with unique keys')
      yield raw
    }
  }
  if (tail) throw new Error('Incomplete observation line')
}

export async function measurements(path: string, identity: unknown) {
  const info = lstatSync(path)
  if (!info.isFile() || !info.size || info.size > maxBytes)
    throw new Error('Expected a regular observation file up to 1 GiB')
  const expected = buildId(identity)
  const digest = createHash('sha256')
  const run = new ReleaseLoad()
  for await (const raw of lines(createReadStream(path), digest)) {
    const row = observation.parse(raw)
    if (row.build !== expected) throw new Error('Observation build mismatch')
    run.add(row)
  }
  return run.result(digest.digest('hex'))
}

export function matchLoad(
  result: ReturnType<ReleaseLoad['result']>,
  signed: z.infer<typeof build> & Pick<z.infer<typeof evidence>, 'load'>,
) {
  if (
    result.suite !== 'release' ||
    result.build !== buildId(signed) ||
    !isDeepStrictEqual(result.load, signed.load)
  )
    throw new Error('Signed load results do not match the measured run')
}

export async function verifyObservations(directory: string, signed: z.infer<typeof evidence>) {
  matchLoad(await measurements(join(directory, 'measurements.jsonl'), signed), signed)
}

// Use in the independent workload controller. The sink is a private pipe
// to --record, separate from normal console logs. A failed read aborts.
type Read = Extract<Observation['event'], { type: 'read' }>
export function labProbe(runningBuild: unknown, write: (line: string) => void) {
  const fingerprint = buildId(runningBuild)
  function report(raw: Observation['event']) {
    write(JSON.stringify({ build: fingerprint, event: event.parse(raw) }) + '\n')
  }
  async function read<T>(mode: Read['mode'], query: Read['query'], execute: () => Promise<T>) {
    const before = process.hrtime.bigint()
    const result = await execute()
    const durationUs = Number((process.hrtime.bigint() - before + 999n) / 1000n)
    report({ type: 'read', mode, query, durationUs })
    return result
  }
  return { report, read }
}

// The isolated lab sends the pinned running build identity with every
// raw event. Only this long-lived observer assigns the clocks and run ID.
async function record(path: string, identity: unknown) {
  if (
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    process.env.CF_ISOLATED_INSTALL_TEST !== 'yes'
  )
    throw new Error('Use a disposable Linux amd64 release lab')
  const expected = buildId(identity)
  const input = z.strictObject({ build: z.literal(expected), event })
  const session = randomUUID()
  const run = new ReleaseLoad()
  const digest = createHash('sha256')
  const out = await open(path, 'wx', 0o600)
  try {
    let seq = 0
    let written = 0
    let start: bigint | undefined
    for await (const raw of lines(process.stdin)) {
      const sample = input.parse(raw)
      const now = process.hrtime.bigint()
      start ??= now
      const row: Observation = {
        v: 1,
        session,
        seq: seq++,
        build: sample.build,
        atMs: Date.now(),
        elapsedMs: Number((now - start) / 1000000n),
        event: sample.event,
      }
      if (row.event.type === 'start' && row.event.suite !== 'release') throw new Error('Fixture stream')
      run.add(row)
      const line = JSON.stringify(row) + '\n'
      written += Buffer.byteLength(line)
      if (written > maxBytes) throw new Error('Observation file too large')
      digest.update(line)
      await out.writeFile(line)
    }
    await out.sync()
    return run.result(digest.digest('hex'))
  } finally {
    await out.close()
  }
}

if (import.meta.main) {
  try {
    const [action, file, directory] = process.argv.slice(2)
    if (!file || (action === '--id' ? process.argv.length !== 4 : process.argv.length !== 5))
      throw new Error('Expected --id BUILD.json or --record|--summary BUILD.json EVIDENCE_DIR')
    const identity: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (action === '--id') {
      console.log(buildId(identity))
    } else {
      if (!directory || (action !== '--record' && action !== '--summary'))
        throw new Error('Unknown command')
      const path = join(directory, 'measurements.jsonl')
      const result =
        action === '--record' ? await record(path, identity) : await measurements(path, identity)
      if (result.suite !== 'release') throw new Error('Fixture observations cannot be used for release')
      console.log(JSON.stringify(result))
    }
  } catch {
    console.error(
      'Observation check failed. Verify the isolated build, input events and uninterrupted lab run.',
    )
    process.exitCode = 1
  }
}
