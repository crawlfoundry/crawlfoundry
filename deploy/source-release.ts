import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import type { Installation } from './config.ts'
import { Upstream, pinnedReference, upgradeFrom, type Release } from './manifest.ts'
import { signedPredecessor } from './release-predecessor.ts'
import { sourceDigest } from './hash.ts'

type Local = Pick<Installation, 'mode' | 'version'> & { images: Partial<Installation['images']> }
export type SourceProbe = {
  source(ref: string): string
  image(ref: string): string
  history(): string
}

export const sourceInstructions =
  'Use the signed predecessor matching this source build. Set CF_PREDECESSOR_DIST and CF_PREDECESSOR_EVIDENCE, then verify the local images and migration history.'

// Never infer equivalence from a version string or the short local tags. Only
// a signed predecessor and a matching local build may enter the signed channel.
export function matchesSource(
  i: Local,
  target: z.infer<typeof Release>,
  postgres: string,
  key: string | undefined,
  env: NodeJS.ProcessEnv,
  probe: SourceProbe | undefined,
  resuming = false,
) {
  const bundle = env.CF_PREDECESSOR_DIST
  const proof = env.CF_PREDECESSOR_EVIDENCE
  if (!bundle || !proof || !key || !probe) return false
  try {
    const previous = signedPredecessor(bundle, proof, key, target.version, target.migrations)
    const source = upgradeFrom(target, i.version)
    if (
      previous.version !== i.version ||
      previous.schema !== source?.schema ||
      previous.images.postgres !== postgres
    )
      return false
    const pins = Upstream.parse(
      JSON.parse(readFileSync(join(bundle, 'templates', 'images.json'), 'utf8')),
    )
    for (const service of ['postgres', 'valkey', 'caddy'] as const) {
      if (service === 'caddy' && i.mode !== 'caddy') continue
      const pin = pins[service]
      const ref = i.images[('CF_' + service.toUpperCase() + '_IMAGE') as keyof Installation['images']]
      if (!pin || ref !== 'crawlfoundry.local/' + service + ':' + pin.id.slice(7, 23)) return false
      if (
        !pinnedReference(pin, previous.images[service === 'caddy' ? 'proxy' : service], probe.image(ref))
      )
        return false
    }
    for (const service of ['app', 'worker', 'browser'] as const) {
      const digest = sourceDigest(join(bundle, 'images', service))
      const ref = i.images[('CF_' + service.toUpperCase() + '_IMAGE') as keyof Installation['images']]
      if (
        ref !== 'crawlfoundry.local/' + service + ':' + digest.slice(0, 20) ||
        probe.source(ref) !== digest
      )
        return false
    }
    const rows = probe.history().split('\n')
    // After an interruption the signed migration may already have completed.
    if (rows.length !== previous.schema && !(resuming && rows.length === target.schema)) return false
    return rows.every((row, index) => row === index + 1 + '|' + target.migrations[index]?.digest)
  } catch {
    return false
  }
}
