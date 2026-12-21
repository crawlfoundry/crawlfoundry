import { createHash } from 'node:crypto'
import { copyFileSync, lstatSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { z } from 'zod'
import { signedRelease } from '../attestation.ts'
import type { Installation } from '../config.ts'
import { sourceDigest } from '../hash.ts'
import type { Release } from '../manifest.ts'

const files = ['agent-lab.yaml', 'repository-lab.yaml', 'cf-sandboxd.service'] as const
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function regular(path: string) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Review the repository check files')
  return readFileSync(path)
}

// Both the CLI and the packager bind the same bytes. Only the package step
// copies files. No lab controller or image is bundled into the installer.
function inputs(templates: string) {
  const release = regular(join(templates, '..', 'images/release.json'))
  const agent = join(templates, files[0])
  regular(agent)
  return {
    digest: sha(Buffer.from(sha(release) + sourceDigest(templates))),
    agent,
    repository: regular(join(templates, files[1])).toString(),
    unit: sha(regular(join(templates, files[2]))),
  }
}

export const repositoryTemplates = () => files.map((name) => join(import.meta.dirname, name))
export function copyRepositoryTemplates(dist: string) {
  const templates = join(dist, 'templates')
  for (const file of repositoryTemplates()) copyFileSync(file, join(templates, basename(file)))
  return templates
}

export function repositoryCheckDefine(dist: string) {
  return { CF_REPOSITORY_CHECK: JSON.stringify(inputs(copyRepositoryTemplates(dist)).digest) }
}

export function repositoryCheckInputs(templates: string, expected: string) {
  try {
    const checked = inputs(templates)
    if (expected === checked.digest) return checked
  } catch {
    // All missing or invalid package inputs have the same local repair.
  }
  throw new Error('Restore the matching repository check templates and release manifest')
}

// A local build has no release signatures. A pinned installation must never
// fall back to that path when the evidence or independent key is missing.
export function repositorySource(
  templates: string,
  release: z.infer<typeof Release>,
  images: Installation['images'],
  evidence: string | undefined,
  key: string | undefined,
) {
  const refs = {
    app: images.CF_APP_IMAGE,
    worker: images.CF_WORKER_IMAGE,
    browser: images.CF_BROWSER_IMAGE,
    postgres: images.CF_POSTGRES_IMAGE,
    valkey: images.CF_VALKEY_IMAGE,
    ...(images.CF_CADDY_IMAGE && { proxy: images.CF_CADDY_IMAGE }),
  }
  if (
    Object.values(refs).some((ref) => ref.includes('@')) ||
    evidence !== undefined ||
    key !== undefined
  ) {
    if (!evidence || !key) throw new Error('Provide release evidence and the independent public key')
    const proof = signedRelease(evidence, key, dirname(templates), release)
    if (
      Object.entries(refs).some(([service, ref]) => proof.images[service as keyof typeof refs] !== ref)
    )
      throw new Error('Use the signed release matching the installation')
    return 'signed'
  }
  for (const service of ['app', 'worker', 'browser'] as const) {
    if (refs[service] !== 'crawlfoundry.local/' + service + ':' + release.images[service].slice(0, 20))
      throw new Error('Use the source build matching the installation')
  }
  return 'local'
}
