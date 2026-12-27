import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { reportArgs, traceChild } from './node-reports.ts'
import { access, cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { Client } from 'pg'
import { developerPostgres, disposablePostgres, freePort, secret } from './postgres.ts'

const Credentials = z.object({
  id: z.uuid(),
  port: z.int().min(1024).max(65535),
  username: z.literal('cftracking'),
  password: z.string().min(32),
  appSecret: z.string().min(32),
})
async function fresh() {
  return Credentials.parse({
    id: randomUUID(),
    username: 'cftracking',
    password: secret(),
    appSecret: secret(),
    port: await freePort(),
  })
}
async function stored(home: string) {
  const raw = await readFile(join(home, 'identity.json'), 'utf8').catch((e: unknown) => {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return null
    throw e
  })
  return raw === null ? null : Credentials.parse(JSON.parse(raw))
}
function login(keys: z.infer<typeof Credentials>) {
  return { username: keys.username, password: keys.password, address: 'http://127.0.0.1:' + keys.port }
}
export async function trackingLogin(home: string) {
  const keys = await stored(home)
  return keys ? login(keys) : undefined
}

async function provision(source: string, url: string, keys: z.infer<typeof Credentials>) {
  const bcrypt = z
    .object({
      hashSync: z.custom<(plain: string, rounds: number) => string>((v) => typeof v === 'function'),
    })
    .parse(createRequire(join(source, 'package.json'))('bcryptjs'))
  const admin = new Client({ connectionString: url })
  await admin.connect()
  try {
    const { rows } = await admin.query<{ name: string }>('SELECT current_database() AS name')
    const name = rows[0]?.name
    if (!name || !/^cf_(development|test_[a-f0-9]{24})$/.test(name))
      throw new Error('Expected a separate local cluster')
    await admin.query('BEGIN')
    await admin.query('REVOKE ALL ON DATABASE ' + name + ' FROM cf_auth,cf_worker')
    await admin.query('GRANT CONNECT ON DATABASE ' + name + ' TO cf_app')
    await admin.query('GRANT USAGE ON SCHEMA public TO cf_app')
    await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cf_app')
    await admin.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cf_app')
    await admin.query('REVOKE ALL ON TABLE public._prisma_migrations FROM cf_app')
    const user = await admin.query<{ user_id: string; role: string }>(
      'SELECT user_id,role FROM "user" WHERE username=$1 FOR UPDATE',
      [keys.username],
    )
    if (!user.rowCount) {
      await admin.query('UPDATE "user" SET password=$1 WHERE username=$2 AND role=$3', [
        bcrypt.hashSync(secret(), 12),
        'admin',
        'admin',
      ])
      await admin.query('INSERT INTO "user"(user_id,username,password,role) VALUES($1,$2,$3,$4)', [
        keys.id,
        keys.username,
        bcrypt.hashSync(keys.password, 12),
        'user',
      ])
    } else if (user.rows[0]?.user_id !== keys.id || user.rows[0]?.role !== 'user')
      throw new Error('Unexpected local service account')
    await admin.query('COMMIT')
  } finally {
    await admin.end()
  }
}

// The operator supplies an already built official release. No packages are
// fetched and no credentials or private environment reach an installer.
export async function startTracking(directory: string, home?: string) {
  const source = resolve(directory)
  const info = z.object({ name: z.literal('umami'), version: z.literal('3.5.1') })
  info.parse(JSON.parse(await readFile(join(source, 'package.json'), 'utf8')))
  const bundle = join(source, '.next', 'standalone')
  await access(join(bundle, 'server.js'))
  for (const folder of ['public', '.next/static']) {
    const target = join(bundle, folder)
    if (
      !(await access(target)
        .then(() => true)
        .catch(() => false))
    )
      await cp(join(source, folder), target, { recursive: true, force: false, errorOnExist: true })
  }
  const resources = new AsyncDisposableStack()
  try {
    const existing = home ? await stored(home) : null
    const keys = existing ?? (await fresh())
    if (home && !existing) {
      await mkdir(home, { recursive: true, mode: 0o700 })
      await writeFile(join(home, 'identity.json'), JSON.stringify(keys), { flag: 'wx', mode: 0o600 })
    }
    const { urls } = home
      ? resources.use(await developerPostgres(join(home, 'postgres')))
      : await resources.use(await disposablePostgres()).create()
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) =>
        [
          'windir',
          'systemroot',
          'path',
          'userprofile',
          'localappdata',
          'appdata',
          'tmp',
          'temp',
          'comspec',
          'pathext',
        ].includes(k.toLowerCase()),
      ),
    )
    Object.assign(env, {
      PORT: String(keys.port),
      HOSTNAME: '127.0.0.1',
      NEXT_TELEMETRY_DISABLED: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_UPDATES: '1',
      CHECKPOINT_DISABLE: '1',
      DO_NOT_TRACK: '1',
      NODE_ENV: 'production',
    })
    const args = [...reportArgs(), 'node_modules/prisma/build/index.js', 'migrate', 'deploy']
    const db = spawn(process.execPath, args, {
      env: { ...env, DATABASE_URL: urls.migrate },
      windowsHide: true,
      cwd: source,
      stdio: 'ignore',
      timeout: 90000,
    })
    traceChild(db, 'tracking_migration')
    const code: unknown = (await once(db, 'exit'))[0]
    if (code !== 0) throw new Error('Local Umami migration failed')
    await provision(source, urls.migrate, keys)
    const server = spawn(process.execPath, [...reportArgs(), 'server.js'], {
      env: {
        ...env,
        ...(!home ? { DISABLE_BOT_CHECK: '1' } : {}),
        DATABASE_URL: urls.app,
        APP_SECRET: keys.appSecret,
      },
      windowsHide: true,
      cwd: bundle,
      stdio: 'ignore',
    })
    traceChild(server, 'tracking')
    resources.defer(async () => {
      if (server.exitCode !== null || server.signalCode !== null) return
      const stopped = once(server, 'exit')
      server.kill()
      await Promise.race([stopped, delay(5000, undefined, { ref: false })])
    })
    const tracking = login(keys)
    for (let i = 0; i < 120; i++) {
      if (server.exitCode !== null) break
      const request = async (path: string, body?: object) =>
        fetch(tracking.address + path, {
          signal: AbortSignal.timeout(3000),
          redirect: 'error',
          ...(body
            ? {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
              }
            : {}),
        })
      const response = await request('/api/heartbeat').catch(() => undefined)
      if (response?.ok) {
        const session = await request('/api/auth/login', {
          username: tracking.username,
          password: tracking.password,
        })
        z.object({
          token: z.string().min(1),
          user: z.object({ id: z.literal(keys.id), role: z.literal('user') }),
        }).parse(await session.json())
        if (!session.ok || !(await request('/script.js')).ok) break
        return { tracking, server, [Symbol.asyncDispose]: () => resources.disposeAsync() }
      }
      await delay(350)
    }
    throw new Error('Local Umami did not become ready')
  } catch (error) {
    await resources.disposeAsync()
    throw error
  }
}
