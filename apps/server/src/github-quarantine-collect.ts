// Separate offline command. Never imported by the HTTP service or the worker.
import { createPublicKey, verify } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import {
  GithubQuarantineEvidence,
  GithubQuarantineTarget,
  sealGithubQuarantine,
} from '@crawlfoundry/core/github-forge'
import {
  boundedFile,
  current,
  decode,
  Installation,
  installationKey,
  maxBytes,
  quarantineDirectory,
  record,
} from './github-quarantine-files.ts'

const Report = z.strictObject({
  protocol: z.literal('cf-github-checks-v1'),
  ...Installation.shape,
  ref: z.string(),
  target: GithubQuarantineTarget,
  evidence: GithubQuarantineEvidence,
})

export async function collectGithubQuarantine(
  installation: z.input<typeof Installation>,
  secrets: string,
  input: string,
  directory: string,
) {
  try {
    const checks = createPublicKey({
      key: await boundedFile(join(secrets, 'github-quarantine-checks'), 44),
      format: 'der',
      type: 'spki',
    })
    const bytes = await boundedFile(join(input, 'report.json'), maxBytes)
    const signature = await boundedFile(join(input, 'report.sig'), 64)
    if (
      checks.asymmetricKeyType !== 'ed25519' ||
      signature.length !== 64 ||
      !verify(null, bytes, checks, signature)
    )
      throw new Error('Unverified quarantine checks')
    const raw = decode(bytes)
    const { origin, epoch, ref, target, evidence } = Report.parse(raw)
    if (
      !Buffer.from(JSON.stringify(raw)).equals(bytes) ||
      origin !== installation.origin ||
      epoch !== installation.epoch ||
      ref !== 'refs/heads/cf/' + target.runId
    )
      throw new Error('Unexpected quarantine scope')
    current(evidence.createdAt, Date.now())
    const key = await installationKey(secrets, installation)
    const sealed = sealGithubQuarantine(key, target, evidence)
    // One immutable record. A crash may leave an incomplete record which
    // blocks both consumption and replacement until an operator intervenes.
    const file = await open(record(directory, key, target), 'wx', 0o400)
    try {
      await file.writeFile(JSON.stringify(sealed))
      // Grant the server group read access only after the complete write.
      if (process.platform === 'linux') await file.chmod(0o440)
      await file.sync()
    } finally {
      await file.close()
    }
    if (process.platform === 'linux') {
      const store = await open(directory, 'r')
      try {
        await store.sync()
      } finally {
        await store.close()
      }
    }
  } catch {
    throw new Error('GitHub quarantine import refused')
  }
}

async function main() {
  const env = process.env
  if (
    process.platform !== 'linux' ||
    !process.getuid?.() ||
    env.CF_GITHUB_QUARANTINE !== '1' ||
    process.argv.length !== 2
  )
    throw new Error('Unsupported collector profile')
  const store = await lstat(quarantineDirectory)
  if (!store.isDirectory() || store.uid !== process.getuid() || store.mode & 0o027)
    throw new Error('Invalid collector store')
  await collectGithubQuarantine(
    Installation.parse({ origin: env.CF_ORIGIN, epoch: env.CF_EPOCH }),
    env.CF_SECRET_DIR ?? '/run/secrets',
    '/run/cf-github-checks',
    quarantineDirectory,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    process.stderr.write('GitHub quarantine import refused\n')
    process.exitCode = 1
  })
