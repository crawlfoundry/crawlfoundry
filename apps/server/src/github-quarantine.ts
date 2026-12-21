import { constants } from 'node:fs'
import { access, lstat } from 'node:fs/promises'
import { GithubQuarantineEvidence, type GithubQuarantine } from '@crawlfoundry/core/github-forge'
import { z } from 'zod'
import {
  boundedFile,
  current,
  decode,
  installationKey,
  maxBytes,
  quarantineDirectory,
  record,
} from './github-quarantine-files.ts'

const Stamp = z.object({ evidence: z.object({ createdAt: GithubQuarantineEvidence.shape.createdAt }) })

export function quarantineSource(key: GithubQuarantine['key'], directory: string): GithubQuarantine {
  return {
    key,
    async read(target) {
      try {
        const sealed = decode(await boundedFile(record(directory, key, target), maxBytes))
        current(Stamp.parse(sealed).evidence.createdAt, Date.now())
        // The forge verifies the complete MAC, current base, files and tree
        // before offering a review and again before publishing the branch.
        return sealed
      } catch {
        throw new Error('GitHub quarantine record unavailable')
      }
    },
  }
}

export async function githubQuarantine(
  config: { origin: string; epoch: string; connectionKey: Buffer },
  env: NodeJS.ProcessEnv,
): Promise<GithubQuarantine | undefined> {
  if (env.CF_GITHUB_QUARANTINE === undefined) return
  try {
    if (
      env.CF_GITHUB_QUARANTINE !== '1' ||
      env.CF_GITHUB_APP !== '1' ||
      process.platform !== 'linux' ||
      !process.getuid?.()
    )
      throw new Error('Unsupported quarantine profile')
    const directory = await lstat(quarantineDirectory)
    if (!directory.isDirectory() || directory.mode & 0o027 || directory.uid === process.getuid())
      throw new Error('Invalid quarantine mount')
    await access(quarantineDirectory, constants.R_OK | constants.X_OK)
    const writable = await access(quarantineDirectory, constants.W_OK).then(
      () => true,
      (e: NodeJS.ErrnoException) => {
        if (e.code === 'EACCES' || e.code === 'EROFS') return false
        throw e
      },
    )
    if (writable) throw new Error('Writable quarantine mount')
    const key = await installationKey(env.CF_SECRET_DIR ?? '/run/secrets', config, config.connectionKey)
    return quarantineSource(key, quarantineDirectory)
  } catch {
    throw new Error('GitHub quarantine configuration unavailable')
  }
}
