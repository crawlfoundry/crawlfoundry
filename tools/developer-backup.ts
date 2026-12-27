import { execFileSync, spawn } from 'node:child_process'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Client } from 'pg'
import { z } from 'zod'
import { release } from '@crawlfoundry/server/app'
import { schemaLevel } from '@crawlfoundry/database/migrate'
import { ensureKey } from '../deploy/archive.ts'
import { daily, pgEnvironment, type Archive } from '../deploy/automatic-backup.ts'
import { restoreDump } from '../deploy/dump.ts'
import type { Totals } from '../deploy/backup-counts.ts'
import { checkRestored } from '../deploy/backup-check.ts'
import { disposablePostgres, secret, root } from './postgres.ts'

export async function backupPrograms() {
  const platform = process.platform === 'win32' ? 'windows' : process.platform
  const { pg_ctl } = z
    .object({ pg_ctl: z.string() })
    .parse(await import('@embedded-postgres/' + platform + '-' + process.arch))
  for (const bin of [dirname(pg_ctl), '']) {
    try {
      if (
        ['pg_dump', 'pg_restore'].every((tool) =>
          /PostgreSQL\) 18\./.test(
            execFileSync(join(bin, tool), ['--version'], {
              env: pgEnvironment(),
              windowsHide: true,
              encoding: 'utf8',
              timeout: 5000,
              stdio: ['ignore', 'pipe', 'ignore'],
            }),
          ),
        )
      )
        return bin
    } catch {
      continue
    }
  }
  return undefined
}

async function verifyLocal(
  archive: Archive,
  epoch: string,
  bin: string,
  scratch: string,
  totals: Totals,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  await using pg = await disposablePostgres(scratch)
  signal.throwIfAborted()
  const admin = new Client({
    user: 'test_admin',
    password: pg.ownerPassword,
    host: '127.0.0.1',
    port: pg.port,
    database: 'postgres',
  })
  admin.on('error', () => undefined)
  try {
    await admin.connect()
    await admin.query('CREATE ROLE cf_backup NOLOGIN')
  } finally {
    await admin.end()
  }
  const { name, urls } = await pg.create()
  const pass = join(scratch, 'check.pass')
  const { hostname, port, password } = new URL(urls.migrate)
  await writeFile(pass, hostname + ':' + port + ':' + name + ':cf_migrate:' + password + '\n', {
    mode: 0o600,
  })
  try {
    await restoreDump(
      'crawl',
      archive.database(),
      ([, ...args]) => {
        const child = spawn(join(bin, 'pg_restore'), args, {
          env: { ...pgEnvironment(), PGPASSFILE: pass, PGHOST: hostname, PGPORT: port },
          windowsHide: true,
          signal,
        })
        child.stderr.resume()
        return child
      },
      name,
      'cf_migrate',
    )
    await checkRestored({ connectionString: urls.migrate }, archive, epoch, totals, signal)
  } finally {
    await unlink(pass)
  }
}

export async function developerBackups(
  home: string,
  app: {
    epoch: string
    urls: { migrate: string }
    prepareBackup?: ((password?: string) => Promise<void>) | undefined
  },
) {
  const controller = new AbortController()
  const bin = await backupPrograms()
  const password = bin === undefined ? undefined : secret()
  await app.prepareBackup?.(password)
  let running: Promise<void> | undefined
  if (bin !== undefined && password && app.prepareBackup) {
    const folder = join(home, 'backups'),
      scratch = join(home, 'backup-check')
    for (const dir of [folder, scratch]) await mkdir(dir, { recursive: true, mode: 0o700 })
    const key = join(home, 'recovery', 'developer.key')
    await ensureKey(key)
    const { epoch } = app
    const { hostname, port, pathname } = new URL(app.urls.migrate)
    running = daily(
      {
        profile: {
          source: 'cf' + epoch.replaceAll('-', '').slice(0, 16),
          version: release,
          schema: schemaLevel,
          at: Date.now(),
        },
        epoch,
        host: hostname,
        port: Number(port),
        database: pathname.slice(1),
        password,
        bin,
        key,
        folder,
        scratch,
        assets: join(root, 'apps/web/dist/assets'),
        verify: (archive, totals, signal) => verifyLocal(archive, epoch, bin, scratch, totals, signal),
      },
      controller.signal,
    )
  }
  return {
    async [Symbol.asyncDispose]() {
      controller.abort()
      await running
    },
  }
}
