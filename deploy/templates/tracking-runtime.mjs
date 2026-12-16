// Mounted read-only into the pinned Umami image. No database URL, password or
// application secret is put into Compose, Docker's environment or its command line.
import { readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import process from 'node:process'

function secret(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw new Error()
  return value
}
async function fromController() {
  let value = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    value += chunk
    if (value.length > 64) throw new Error()
  }
  return secret(value)
}
async function request(path, body) {
  const response = await fetch('http://127.0.0.1:3000' + path, {
    // Login verifies the bcrypt hash. Keep the two health probes short.
    signal: AbortSignal.timeout(body ? 30000 : 4000),
    redirect: 'error',
    ...(body
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
  })
  if (!response.ok) throw new Error()
  return response
}

async function start(mode) {
  const env = process.env
  if (env.DISABLE_TELEMETRY !== '1' || env.DISABLE_UPDATES !== '1') throw new Error()
  if (mode === 'migrate') {
    env.DATABASE_URL =
      'postgresql://cf_umami_owner:' + (await fromController()) + '@postgres:5432/cf_umami'
    const result = spawnSync(
      process.execPath,
      ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
      {
        cwd: '/app',
        stdio: 'ignore',
        timeout: 240000,
      },
    )
    if (result.status !== 0) throw new Error()
    return
  }
  if (mode === 'serve') {
    const keys = JSON.parse(await readFile('/run/secrets/umami', 'utf8'))
    if (!keys.id || keys.id !== env.CF_TRACKING_ID || !keys.epoch || keys.epoch !== env.CF_EPOCH)
      throw new Error()
    env.DATABASE_URL = 'postgresql://cf_umami:' + secret(keys.database) + '@postgres:5432/cf_umami'
    env.APP_SECRET = secret(keys.appSecret)
    env.HOSTNAME = '0.0.0.0'
    env.PORT = '3000'
    // The upstream Docker entry point also migrates. Never run it in the server.
    await import('/app/server.js')
    return
  }
  if (mode === 'probe') {
    if (
      (await (await request('/api/heartbeat')).json()).ok !== true ||
      !(await (await request('/script.js')).text()).length
    )
      throw new Error()
    return
  }
  if (mode !== 'verify') throw new Error()
  const response = await request('/api/auth/login', {
    username: 'cftracking',
    password: await fromController(),
  })
  const { token, user } = await response.json()
  if (
    typeof token !== 'string' ||
    !token ||
    !user?.id ||
    user.id !== env.CF_TRACKING_ID ||
    user.username !== 'cftracking' ||
    user.role !== 'user' ||
    user.isAdmin !== false ||
    user.passwordChangeRequired !== false
  )
    throw new Error()
}

try {
  await start(process.argv[2])
} catch {
  process.exitCode = 1
}
