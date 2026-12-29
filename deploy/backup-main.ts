import { archiveName, inventory, exportArchive } from './backup-files.ts'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { metadata } from './archive.ts'
import { logEvent } from '@crawlfoundry/core/log'
import { daily } from './automatic-backup.ts'
import { resetCheck, verifyDocker } from './backup-check.ts'

async function start() {
  if (process.argv[2] === 'export') {
    const source = z
      .string()
      .regex(/^cf[a-f0-9]{16}$/)
      .parse(process.argv[3])
    const { times } = await inventory('/archives', source)
    for (const at of times) {
      const file = archiveName(source, at)
      await exportArchive(join('/archives', file), join('/export', file))
    }
    console.log(JSON.stringify({ count: times.length }))
    return
  }
  const controller = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => controller.abort())
  const { profile, epoch, second } = z
    .strictObject({ profile: metadata, epoch: z.uuid(), second: z.boolean() })
    .parse(JSON.parse(await readFile('/run/secrets/backup-profile', 'utf8')))
  const password = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse((await readFile('/run/secrets/backup-password', 'utf8')).trim())
  const key = '/tmp/recovery'
  await writeFile(key, await readFile('/run/secrets/backup-key'), { mode: 0o600, flag: 'wx' })
  const scratch = '/var/lib/cf-check',
    bin = '/opt/pg/bin'
  await daily(
    {
      profile,
      epoch,
      host: 'postgres',
      database: 'crawl',
      port: 5432,
      password,
      bin,
      key,
      // Compose allows five minutes. Reserve the last minute for cleanup and reporting.
      shutdownGraceMs: 240_000,
      folder: '/var/lib/cf-backups',
      ...(second && { second: '/var/lib/cf-copy' }),
      scratch,
      assets: '/srv/crawl/assets',
      prepare: () => resetCheck(scratch),
      verify: (archive, totals, signal) => verifyDocker(archive, bin, scratch, epoch, totals, signal),
    },
    controller.signal,
  )
}
await start().catch(() => {
  logEvent('error', 'backup.service_failed', { code: 'unavailable' })
  process.exitCode = 1
})
