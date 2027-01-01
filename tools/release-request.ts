import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { z } from 'zod'
import { evidence, signedTarget } from '../deploy/attestation.ts'
import { sourceDigest } from '../deploy/hash.ts'
import { Release } from '../deploy/manifest.ts'
import { build, buildId } from './release-load.ts'
import { publicationFor } from './release-notes.ts'
import { measurements } from './release-observations.ts'
import { outsideDistribution, verifyInputs } from './release-package.ts'

// Neither command signs anything. Keep the operator's observations separate from
// the identity of the build and the results computed by the load verifier.
const acceptance = evidence.pick({
  independentInstaller: true,
  caddy: true,
  nginx: true,
  restore: true,
  isolatedNetwork: true,
  mcp: true,
})
const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'))

export function signingPredecessor({ predecessors }: Pick<z.infer<typeof Release>, 'predecessors'>) {
  const [previous] = predecessors
  if (predecessors.length !== 1 || !previous?.webCompatible || previous.publication)
    throw new Error('Build with exactly one eligible predecessor before starting the lab')
  return previous
}

export function signingFiles(
  identity: z.infer<typeof build>,
  manifest: Pick<z.infer<typeof Release>, 'images' | 'predecessors'>,
  checks: unknown,
  result: Awaited<ReturnType<typeof measurements>>,
) {
  const previous = signingPredecessor(manifest)
  if (result.suite !== 'release' || result.build !== buildId(identity))
    throw new Error('Review the predecessor and the measured build')
  const record = evidence.parse({
    ...identity,
    previousVersion: previous.version,
    ...acceptance.parse(checks),
    load: result.load,
  })
  const files = new Map([['release.json', Buffer.from(JSON.stringify(record) + '\n')]])
  for (const service of ['app', 'worker', 'browser'] as const) {
    files.set(
      service + '.target',
      signedTarget({
        ...identity,
        service,
        source: manifest.images[service],
        ref: identity.images[service],
      }),
    )
  }
  return files
}

export async function prepareRequest(
  expected: Pick<z.infer<typeof build>, 'web' | 'migrations' | 'lock' | 'version'> & {
    commit: string | undefined
  },
  inspect: Parameters<typeof verifyInputs>[2],
  images: string,
  output: string,
  checks?: string,
) {
  const manifest = Release.parse(read('dist/images/release.json'))
  signingPredecessor(manifest)
  const identity = build.parse({
    ...expected,
    images: read(images),
    platform: manifest.platform,
    schema: manifest.schema,
    bundle: sourceDigest('dist'),
  })
  const fingerprint = buildId(identity)
  publicationFor('dist', identity.version)
  verifyInputs(manifest, identity, inspect)
  const folder = resolve(output)
  outsideDistribution('dist', dirname(folder))
  const files = checks
    ? signingFiles(
        identity,
        manifest,
        read(checks),
        await measurements(join(dirname(checks), 'measurements.jsonl'), identity),
      )
    : new Map([['build.json', Buffer.from(JSON.stringify(identity) + '\n')]])
  mkdirSync(folder, { mode: 0o700 })
  for (const [file, bytes] of files)
    writeFileSync(join(folder, file), bytes, { flag: 'wx', mode: 0o600 })
  return fingerprint
}
