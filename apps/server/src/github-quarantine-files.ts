import { createHmac, createSecretKey, type KeyObject } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { GithubQuarantineTarget } from '@crawlfoundry/core/github-forge'

export const quarantineDirectory = '/run/cf-github-quarantine'
export const maxBytes = 192 * 1024
export const Installation = z.object({
  origin: z.url({ protocol: /^https$/ }).refine((value) => new URL(value).origin === value),
  epoch: z.uuid(),
})

export async function boundedFile(path: string, limit: number) {
  const entry = await lstat(path)
  if (!entry.isFile() || entry.nlink !== 1) throw new Error('Invalid quarantine file')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.ino !== entry.ino ||
      info.dev !== entry.dev ||
      info.size <= 0 ||
      info.size > limit ||
      (process.platform !== 'win32' && info.mode & 0o027)
    )
      throw new Error('Invalid quarantine file')
    const bytes = Buffer.alloc(info.size + 1)
    const read = await file.read(bytes)
    if (read.bytesRead !== info.size) throw new Error('Incomplete quarantine file')
    return bytes.subarray(0, info.size)
  } finally {
    await file.close()
  }
}

export function decode(bytes: Buffer): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}

export function current(createdAt: number, now: number) {
  if (createdAt > now || now - createdAt >= 3_600_000) throw new Error('Expired quarantine checks')
}

export async function installationKey(
  secrets: string,
  installation: z.input<typeof Installation>,
  connectionKey?: Buffer,
) {
  const { origin, epoch } = Installation.parse(installation)
  const bytes = await boundedFile(join(secrets, 'github-quarantine'), 65)
  if (!/^[a-f0-9]{64}\n?$/.test(bytes.toString('utf8'))) throw new Error('Invalid quarantine key')
  const secret = Buffer.from(bytes.toString('utf8').trim(), 'hex')
  if (secret.equals(Buffer.alloc(32)) || connectionKey?.equals(secret))
    throw new Error('Invalid quarantine key')
  return createSecretKey(
    createHmac('sha256', secret)
      .update(JSON.stringify(['cf-quarantine-installation-v1', origin, epoch]))
      .digest(),
  )
}

// No lookup by a path or ref supplied in a proposal. A change to any part of
// the server's target selects a different record even before MAC verification.
export function record(
  directory: string,
  key: KeyObject,
  target: z.input<typeof GithubQuarantineTarget>,
) {
  const name = createHmac('sha256', key)
    .update(JSON.stringify(['cf-quarantine-file-v1', GithubQuarantineTarget.parse(target)]))
    .digest('hex')
  return join(directory, name + '.json')
}
