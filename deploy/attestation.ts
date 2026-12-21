import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Release } from './manifest.ts'
import { sourceDigest } from './hash.ts'

const digest = z.string().regex(/^[0-9a-f]{64}$/)

// The stable index is signed after release.json. Keep that proof separate
// so the predecessor and the signed archive do not attest to their own test.
export function checkChannelSignature(bytes: Buffer, signature: Buffer, publicKey: string) {
  const key = createPublicKey(readFileSync(publicKey))
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, bytes, key, signature))
    throw new Error('Invalid stable index signature')
}

export const ImageRef = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)+@sha256:[a-f0-9]{64}$/)
const proxy = z.strictObject({
  freshInstall: z.literal(true),
  upgrade: z.literal(true),
  openTab: z.literal(true),
  revocation: z.literal(true),
  stream: z.literal(true),
})
export const evidence = z.strictObject({
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  version: z.string().min(1),
  lock: digest,
  web: digest,
  migrations: digest,
  bundle: digest,
  schema: z.int().positive(),
  previousVersion: z.string().min(1),
  platform: z.literal('linux/amd64'),
  images: z.strictObject({
    app: ImageRef,
    worker: ImageRef,
    browser: ImageRef,
    postgres: ImageRef,
    valkey: ImageRef,
    proxy: ImageRef,
  }),
  independentInstaller: z.string().trim().min(1),
  caddy: proxy,
  nginx: proxy,
  restore: z.strictObject({
    files: z.literal(true),
    newEpoch: z.literal(true),
    revocations: z.literal(true),
    pausedDispatch: z.literal(true),
  }),
  isolatedNetwork: z.literal(true),
  mcp: z
    .array(
      z.strictObject({
        client: z.string().trim().min(1),
        version: z.string().trim().min(1),
        protocol: z.enum(['2025-11-25', '2026-07-28']),
        revocation: z.literal(true),
        reconnect: z.literal(true),
      }),
    )
    .min(1),
  load: z.strictObject({
    durationHours: z.number().min(168),
    restarts: z.int().min(10),
    jobsInOneDay: z.int().min(50000),
    burst: z.int().min(1000),
    lostJobs: z.literal(0),
    limitViolations: z.literal(0),
    pages: z.int().min(10000),
    parallelRuns: z.int().min(4),
    p95Milliseconds: z.number().positive().lt(300),
    maxMemoryMiB: z.number().positive().max(8192),
    observations: digest,
  }),
})
type Service = 'app' | 'worker' | 'browser'
type Package = { version: string; schema: number; commit: string; bundle: string }
type Target = Package & { service: Service; source: string; ref: string }

// Domain separation prevents a signed application, another revision of
// the same image, or a release record from standing in for a worker.
export function signedTarget(input: Target) {
  return Buffer.from(
    [
      'crawlfoundry/image/v1',
      'linux/amd64',
      input.commit,
      input.version,
      String(input.schema),
      input.bundle,
      input.service,
      input.source,
      input.ref,
      '',
    ].join('\n'),
    'utf8',
  )
}
export function checkTarget(
  input: Target,
  localSource: string | undefined,
  signature: Buffer,
  key: KeyObject,
) {
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    input.source !== localSource ||
    !verify(null, signedTarget(input), key, signature)
  )
    throw new Error('Invalid image attestation for ' + input.service)
}

export function signedRelease(
  dir: string,
  publicKey: string,
  bundle: string,
  manifest: z.infer<typeof Release>,
) {
  const key = createPublicKey(readFileSync(publicKey))
  const record = readFileSync(join(dir, 'release.json'))
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    !verify(null, record, key, readFileSync(join(dir, 'release.sig')))
  )
    throw new Error('Signature mismatch')
  const data = evidence.parse(JSON.parse(record.toString('utf8')))
  if (
    data.bundle !== sourceDigest(bundle) ||
    data.version !== manifest.version ||
    data.schema !== manifest.schema ||
    !manifest.predecessors.some((p) => p.version === data.previousVersion && p.webCompatible) ||
    new Set(Object.values(data.images)).size !== 6
  )
    throw new Error('Release identity mismatch')
  for (const service of ['app', 'worker', 'browser'] as const) {
    const source = sourceDigest(join(bundle, 'images', service))
    checkTarget(
      { ...data, service, source, ref: data.images[service] },
      manifest.images[service],
      readFileSync(join(dir, service + '.sig')),
      key,
    )
  }
  return data
}
