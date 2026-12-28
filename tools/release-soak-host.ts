import { execFile } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { PublicHttpsOrigin } from '@crawlfoundry/contracts/fetch'
import { ImageRef } from '../deploy/manifest.ts'
import { expectedSample } from './measure-sample.ts'
import { type build, buildId } from './release-load.ts'

export const burst = 1000
export const daily = 50_000
export const jobLimit = burst + daily
export const memoryLimitBytes = 8589934592
export class InvalidRun extends Error {}
const uuid = z.uuid().toLowerCase()
const target = z.strictObject({ site: uuid, origin: PublicHttpsOrigin })

// An explicit list of all websites in the disposable account. Keep the queue
// budget separate from both sets of HTTP crawls and never visit another site.
export const configuration = z
  .strictObject({
    project: z.string().regex(/^cf[a-f0-9]{16}$/),
    origin: z.string().refine((value) => {
      try {
        const url = new URL(value)
        return (
          value === url.origin &&
          url.protocol === 'https:' &&
          ['localhost', '127.0.0.1'].includes(url.hostname)
        )
      } catch {
        return false
      }
    }),
    group: z.string().regex(/^[A-Za-z0-9_-]+\.slice$/),
    renderer: ImageRef,
    email: z.email(),
    password: z.string().min(1),
    queue: z.strictObject({ organization: uuid, budget: uuid, site: uuid }),
    websites: z.strictObject({
      organization: uuid,
      baseline: target,
      parallel: z.array(target).length(4),
    }),
  })
  .refine(({ queue, websites }) => {
    const sites = [websites.baseline, ...websites.parallel]
    return (
      queue.organization !== websites.organization &&
      new Set([queue.site, ...sites.map((s) => s.site)]).size === 6 &&
      new Set(sites.map((s) => s.origin)).size === 5
    )
  })
export type Config = z.infer<typeof configuration>

const run = promisify(execFile)
const docker = async (...args: string[]) =>
  (
    await run('docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
      timeout: 45_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    })
  ).stdout.trim()
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const container = z.object({
  Id: z.string().regex(/^[a-f0-9]{64}$/),
  Image: digest,
  State: z.object({ Running: z.literal(true), Pid: z.int().positive(), StartedAt: z.iso.datetime() }),
  Config: z.object({ Labels: z.record(z.string(), z.string()), Env: z.array(z.string()).nullable() }),
  NetworkSettings: z.object({
    Ports: z.record(
      z.string(),
      z.array(z.object({ HostIp: z.string(), HostPort: z.string() })).nullable(),
    ),
  }),
  LogPath: z.string(),
})
const counters = z.strictObject({
  active: z.int().nonnegative(),
  queued: z.int().nonnegative(),
  held: z.int().nonnegative(),
  used: z.int().nonnegative(),
  databaseBytes: z.int().positive(),
  due: z.int().nonnegative(),
  free: z.literal(true),
})
export function capacity(cpu: string, memory: string, events: string) {
  const [quota, period] = cpu.trim().split(/\s+/).map(Number)
  if (
    !period ||
    quota !== 4 * period ||
    Number(memory.trim()) !== memoryLimitBytes ||
    !/^oom_kill 0$/m.test(events)
  )
    throw new InvalidRun('Review cgroup v2 limits or memory kills')
}

export async function connectLab(config: Config, identity: z.infer<typeof build>) {
  if (
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    process.env.CF_ISOLATED_INSTALL_TEST !== 'yes' ||
    process.env.CF_SOAK_BUILD !== buildId(identity) ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
    process.env.NODE_USE_ENV_PROXY === '1'
  )
    throw new Error('Use an approved isolated Linux amd64 lab')
  const root = join('/sys/fs/cgroup', config.group)
  if ((await realpath(root)) !== root) throw new Error('Expected a dedicated service slice')
  const refs = { ...identity.images, renderer: config.renderer }
  const expected = new Map<string, string>()
  for (const [service, ref] of Object.entries(refs)) {
    const id = await docker('image', 'inspect', '--format', '{{.Os}}/{{.Architecture}} {{.Id}}', ref)
    if (!id.startsWith('linux/amd64 ')) throw new Error('Unexpected image platform')
    expected.set(service, digest.parse(id.split(' ')[1]))
  }
  const limits = (name: string) => readFile(join(root, name), 'utf8')
  const ids = new Map<string, string>()
  let slots = 0
  async function inspect() {
    capacity(await limits('cpu.max'), await limits('memory.max'), await limits('memory.events'))
    const members = (
      await docker(
        'ps',
        '--quiet',
        '--no-trunc',
        '--filter',
        'label=com.docker.compose.project=' + config.project,
      )
    ).split(/\s+/)
    if (members.length !== expected.size) throw new Error('Use only the dedicated lab services')
    const rows = z
      .array(container)
      .length(expected.size)
      .parse(JSON.parse(await docker('inspect', '--type=container', ...members)))
    const seen = new Set<string>()
    let logBytes = 0
    let workerStartedMs = 0
    for (const item of rows) {
      const service = item.Config.Labels['com.docker.compose.service']
      if (
        !service ||
        seen.has(service) ||
        item.Config.Labels['com.docker.compose.project'] !== config.project ||
        item.Image !== expected.get(service) ||
        (service !== 'browser' && ids.has(service) && ids.get(service) !== item.Id)
      )
        throw new InvalidRun('Unexpected lab identity')
      const cgroup = await readFile('/proc/' + item.State.Pid + '/cgroup', 'utf8')
      if (!cgroup.startsWith('0::/' + config.group + '/'))
        throw new InvalidRun('Container outside the lab slice')
      if (item.LogPath) logBytes += (await stat(item.LogPath)).size
      if (service === 'worker') {
        workerStartedMs = Date.parse(item.State.StartedAt)
        const configured = item.Config.Env?.find((line) => line.startsWith('CF_AUDIT_JOBS='))?.split(
          '=',
        )[1]
        slots = z.coerce.number().int().min(4).max(8).parse(configured)
      }
      if (service === 'proxy') {
        const port = new URL(config.origin).port || '443'
        const bindings = item.NetworkSettings.Ports[port + '/tcp']
        if (
          bindings?.length !== 1 ||
          bindings[0]?.HostIp !== '127.0.0.1' ||
          bindings[0].HostPort !== port
        )
          throw new InvalidRun('Bind the lab proxy to loopback')
      }
      seen.add(service)
      ids.set(service, item.Id)
    }
    return {
      workerStartedMs,
      peakBytes: Number((await limits('memory.peak')).trim()),
      logBytes,
      oomKills: 0 as const,
    }
  }
  await inspect()
  const pg = ids.get('postgres')!
  const worker = ids.get('worker')!
  const sql = async (query: string): Promise<unknown> =>
    JSON.parse(
      await docker(
        'exec',
        '--user',
        'postgres',
        pg,
        'psql',
        '-XAtq',
        '--set',
        'ON_ERROR_STOP=1',
        '-d',
        'crawl',
        '-c',
        'BEGIN READ ONLY; ' + query + '; COMMIT',
      ),
    )
  // Only validated UUIDs enter SQL. Never write directly to the installation.
  const queue = config.queue
  async function meter() {
    const data = await sql(`
      SELECT json_build_object(
        'active', count(*) FILTER(WHERE status='running'),
        'queued', count(*) FILTER(WHERE status='queued'),
        'due', (SELECT count(*) FROM pgboss.job WHERE name='audit-v1' AND state='created' AND start_after<=now()),
        'databaseBytes',pg_database_size(current_database()),
        'held', (SELECT coalesce(sum(reserved),0) FROM billing.counter WHERE budget='${queue.budget}'),
        'used', (SELECT coalesce(sum(consumed),0) FROM billing.counter WHERE budget='${queue.budget}'),
        'free', (SELECT count(*)=1 FROM app.installation WHERE enabled AND NOT paused AND service_mode='selfhost')
          AND billing.compute_rates() IS NULL
          AND (SELECT count(*)=2 FROM billing.wallet WHERE organization_id IN
            ('${queue.organization}','${config.websites.organization}') AND price=0 AND price_version=1)
          AND EXISTS (SELECT FROM billing.budget WHERE id='${queue.budget}' AND kind='organization'
            AND subject='${queue.organization}' AND period='lifetime' AND unit='jobs' AND maximum=${jobLimit})
          AND NOT EXISTS (SELECT FROM billing.budget WHERE unit='jobs'
            AND (kind='installation' OR (kind='workspace' AND subject='${queue.site}') OR
              (kind='person' AND subject=(SELECT operator_id FROM app.installation WHERE enabled)))
            AND maximum < CASE WHEN period='parallel' THEN ${burst} ELSE ${jobLimit} END))
        FROM jobs.operation`)
    const row = counters.parse(data)
    if (row.active > slots || row.used + row.held > jobLimit)
      throw new InvalidRun('Service limit exceeded')
    return row
  }
  async function health() {
    const stats = await inspect()
    const { active, queued, held, used, databaseBytes } = await meter()
    return { ...stats, active, queued, held, used, databaseBytes }
  }
  async function completed(ids: string[]) {
    const selected = z.array(uuid).min(1).max(1000).parse(ids)
    const { pagesChecked, warningCount, findingCount } = expectedSample
    const rows = await sql(`
      SELECT coalesce(json_agg(j.id),'[]') FROM jobs.operation j
      JOIN data.audit a ON j.result_id=a.id AND j.workspace_id=a.workspace_id AND a.operation_id=j.id
      JOIN jobs.intent t ON t.operation_id=j.id AND t.resolved_at IS NOT NULL AND t.receipt IS NOT NULL AND t.attempts=1
      JOIN billing.journal x ON x.operation_id=j.id AND x.entry='capture' AND x.amount=0
      WHERE j.status='completed' AND j.generation=1 AND a.source='sample' AND a.coverage='complete'
        AND a.pages_checked=${pagesChecked} AND a.warning_count=${warningCount} AND a.finding_count=${findingCount}
        AND j.organization_id='${queue.organization}' AND j.workspace_id='${queue.site}'
        AND j.id IN ('${selected.join("','")}')`)
    return z.array(uuid).parse(rows)
  }
  return {
    health,
    meter,
    completed,
    slots,
    async paused<T>(work: () => Promise<T>) {
      await inspect()
      await docker('pause', worker)
      try {
        return await work()
      } finally {
        await docker('unpause', worker)
      }
    },
    async restart() {
      const before = await inspect()
      await docker('restart', '--time=30', worker)
      const after = await inspect()
      if (before.workerStartedMs >= after.workerStartedMs) throw new Error('Missing worker restart')
    },
  }
}
export type Lab = Awaited<ReturnType<typeof connectLab>>
