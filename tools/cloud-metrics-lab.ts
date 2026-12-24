import { spawnSync } from 'node:child_process'
import { createHash, randomUUID, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Client } from 'pg'
import { z } from 'zod'
import { policy } from '@crawlfoundry/core'
import { mountedCard } from '@crawlfoundry/core/cloud-metrics'
import { cloudKeywordSource } from '@crawlfoundry/core/dataforseo'
import { readSupplierSecret } from '@crawlfoundry/core/market-supplier-secret'
import { openDatabase } from '@crawlfoundry/database'
import { migrate } from '@crawlfoundry/database/migrate'
import { createApp } from '@crawlfoundry/server/app'
import { sessions } from '@crawlfoundry/server/auth'
import { runCloudWorker } from '@crawlfoundry/worker/run'
import { cloudPreflight } from '../deploy/cloud-metrics-lab.ts'
import { disposablePostgres, root } from './postgres.ts'

const origin = 'https://cloud-metrics.example'
const serviceMode = 'cloud'
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

// Every rehearsal owns its keys, epoch and empty loopback database. No user
// input, installed secrets or database URL are accepted by this path.
export async function labProfile(stack: AsyncDisposableStack) {
  const base = join(root, '.agent-work', 'staging')
  await mkdir(base, { recursive: true })
  const home = await mkdtemp(join(base, 'cloud-metrics-'))
  stack.defer(() => rmdir(home))
  const directory = join(home, 'cloud-secrets')
  await mkdir(directory, { mode: 0o700 })
  stack.defer(() => rmdir(directory))
  const epoch = randomUUID()
  const env = {
    CF_ORIGIN: origin,
    CF_EPOCH: epoch,
    CF_SERVICE_MODE: serviceMode,
    CF_MARKET_MODE: serviceMode,
  }
  const login = randomUUID() + '@cloud.invalid'
  const card = {
    origin,
    epoch,
    approvedLoginHash: sha(login),
    connectLoginHash: sha(randomUUID() + '@relay.invalid'),
    priceVersion: 2,
    validUntil: Date.now() + 600000,
    eurPerUsd: '1',
    riskLimitCents: 1,
  }
  const supplier = { card, account: { login, password: randomBytes(32).toString('hex') } }
  for (const [name, value] of Object.entries({ 'cloud-card': card, 'cloud-supplier': supplier })) {
    const path = join(directory, name)
    await writeFile(path, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    stack.defer(() => unlink(path))
  }
  return { home, directory, epoch, env }
}

type Profile = Awaited<ReturnType<typeof labProfile>>
const mounts = {
  app: ['app', 'auth', 'signing', 'cloud-card'],
  market: ['worker', 'cloud-supplier'],
  worker: ['worker', 'valkey'],
  mail: ['worker', 'mail'],
  browser: [],
  postgres: ['postgres'],
  valkey: ['valkeyconf'],
}
const compose = z.object({
  networks: z.record(z.string(), z.object({ internal: z.literal(true) })),
  secrets: z.record(z.string(), z.object({ file: z.string() })),
  services: z.record(
    z.string(),
    z.object({
      secrets: z.array(z.object({ source: z.string(), target: z.string().optional() })).default([]),
      environment: z.record(z.string(), z.string()).default({}),
      ports: z.array(z.unknown()).max(0).optional(),
      pull_policy: z.literal('never'),
    }),
  ),
})
// Render only. No daemon, build, pull or container startup.
function checkCompose(profile: Profile) {
  const templates = join(root, 'deploy', 'templates')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(CF_|COMPOSE_|DOCKER_)/i.test(name)),
  )
  for (const image of ['APP', 'BROWSER', 'POSTGRES', 'VALKEY', 'WORKER'])
    env['CF_' + image + '_IMAGE'] = 'crawlfoundry.local/' + image.toLowerCase() + ':lab'
  const result = spawnSync(
    'docker',
    [
      'compose',
      '--project-name',
      'cfmetricslab',
      '--project-directory',
      profile.home,
      '-f',
      join(templates, 'compose.yaml'),
      '-f',
      join(templates, 'cloud-metrics.yaml'),
      '-f',
      join(templates, 'cloud-metrics-lab.yaml'),
      'config',
      '--format',
      'json',
    ],
    {
      encoding: 'utf8',
      env: { ...env, ...profile.env, COMPOSE_DISABLE_ENV_FILE: '1' },
      cwd: profile.home,
      windowsHide: true,
      timeout: 30000,
    },
  )
  if (result.status !== 0) throw new Error('Offline Compose validation failed')
  const model = compose.parse(JSON.parse(result.stdout))
  if (!isDeepStrictEqual(Object.keys(model.services).sort(), Object.keys(mounts).sort()))
    throw new Error('Unexpected service')
  for (const [name, allowed] of Object.entries(mounts)) {
    const service = model.services[name]
    if (
      !service ||
      !isDeepStrictEqual(service.secrets.map((s) => s.source).sort(), allowed.toSorted()) ||
      service.secrets.some(
        (s) => s.target && s.target !== '/run/secrets/' + s.source && s.target !== s.source,
      )
    )
      throw new Error('Unexpected secret mount')
    const e = service.environment
    if (
      ['app', 'market', 'worker', 'mail'].includes(name) &&
      (e.CF_SERVICE_MODE !== serviceMode || e.CF_EPOCH !== profile.epoch)
    )
      throw new Error('Invalid service mode')
    if (['app', 'market'].includes(name) && (e.CF_MARKET_MODE !== serviceMode || e.CF_ORIGIN !== origin))
      throw new Error('Invalid market mode')
  }
  for (const name of ['cloud-card', 'cloud-supplier'])
    if (model.secrets[name]?.file !== join(profile.directory, name))
      throw new Error('Incorrect secret path')
}

async function startWorker(stack: AsyncDisposableStack, profile: Profile, url: string) {
  const { epoch, directory } = profile
  let calls = 0
  const source = cloudKeywordSource(
    await readSupplierSecret(join(directory, 'cloud-supplier')),
    origin,
    epoch,
    () => {
      calls++
      throw new Error('No external transport in this laboratory')
    },
  )
  const db = await openDatabase({ url, epoch, policy, serviceMode, role: 'worker' })
  let stop = () => db.close()
  stack.defer(() => stop())
  stop = await runCloudWorker(db, source)
  return () => calls
}

async function probeApp(stack: AsyncDisposableStack, profile: Profile, url: string, authUrl: string) {
  const { epoch, directory } = profile
  const db = await openDatabase({ url, epoch, policy, serviceMode, role: 'app' })
  stack.defer(() => db.close())
  const auth = await sessions(authUrl, origin, randomBytes(32).toString('hex'), epoch)
  stack.defer(() => auth.close())
  const server = await createApp({
    db,
    origin,
    cloudCard: await mountedCard(origin, epoch, directory),
    auth,
  })
  stack.defer(() => server.close())
  const result = await server.app.request(
    new Request(origin + '/health', { headers: { host: new URL(origin).host } }),
  )
  if (result.status !== 204) throw new Error('Cloud app unavailable')
}

export async function rehearse(withCompose: boolean) {
  await using stack = new AsyncDisposableStack()
  const profile = await labProfile(stack)
  const preflight = await cloudPreflight(profile.directory, profile.env)
  if (withCompose) checkCompose(profile)
  const pg = stack.use(await disposablePostgres())
  const urls = await pg.developer(true)
  await migrate(urls.migrate, profile.epoch, policy, { serviceMode })
  const calls = await startWorker(stack, profile, urls.worker)
  await probeApp(stack, profile, urls.app, urls.auth)
  const client = new Client({ connectionString: urls.migrate })
  await client.connect()
  stack.defer(() => client.end())
  const check = await client.query(
    `SELECT FROM app.installation WHERE service_mode='cloud' AND epoch=$1
    AND billing.cloud_metrics_profile($2)=$3
    AND NOT EXISTS(SELECT FROM billing.supplier_contract)
    AND NOT EXISTS(SELECT FROM billing.cloud_approval)
    AND NOT EXISTS(SELECT FROM billing.cloud_entry)
    AND NOT EXISTS(SELECT FROM jobs.keyword_order)`,
    [profile.epoch, preflight.accountId, preflight.accountHash],
  )
  if (check.rowCount !== 1 || calls() !== 0) throw new Error('Unexpected commercial activity')
  return {
    app: 'ready',
    market: 'ready',
    compose: withCompose ? 'checked' : 'skipped',
    providerCalls: 0,
    purchases: 0,
  }
}

async function main(args: string[]) {
  if (args.length === 2 && args[0] === 'check' && args[1]) return cloudPreflight(args[1], process.env)
  if (args[0] === 'rehearse' && (args.length === 1 || (args.length === 2 && args[1] === '--compose')))
    return rehearse(args.length === 2)
  throw new Error('Invalid command')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result)))
    .catch(() => {
      process.stderr.write(
        'Cloud metrics lab refused. Check the command, isolated files and local prerequisites.\n',
      )
      process.exitCode = 1
    })
