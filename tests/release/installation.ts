import {
  verifiedAutomaticArchive,
  call,
  docker,
  fixtureDirectory,
  checkEntrypoints,
  checkOperatorSlot,
} from './commands.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { interruptAfterMigration, interruptUpdate } from './interrupt.ts'
import { channelRequest, exerciseChannel } from './channel.ts'
import { recover } from './recover.ts'
import { localFile } from '../../deploy/files.ts'
import { ProviderSet, providerTemplates } from '../../deploy/providers.ts'
import { releaseChannel } from '../../tools/release-update.ts'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { setDefaultCACertificates } from 'node:tls'
import { setDefaultResultOrder } from 'node:dns'
import { setTimeout as wait } from 'node:timers/promises'
import { RegisteredSite } from '@crawlfoundry/contracts/settings'
import { Accepted, AuditSummary, Dashboard, Operation } from '@crawlfoundry/contracts/audit'
import { AuditCrawlLog } from '@crawlfoundry/contracts/audit-crawl-log'
import { AuditDetails, WorkPackage } from '@crawlfoundry/contracts/evidence'
import { withControlledSite } from './controlled-site.ts'
import { Capabilities, OperatorStatus, OperatorDiagnostics } from '@crawlfoundry/contracts/session'
import { z } from 'zod'
import { checkClientHost, readWithClient } from './agent.ts'
import { openTabs } from './browser.ts'
import { githubService } from './github.ts'

// Use only inside a dedicated, local Linux test machine with preloaded images.
if (process.platform !== 'linux' || process.env.CF_ISOLATED_INSTALL_TEST !== 'yes')
  throw new Error('Requires a disposable Linux host and CF_ISOLATED_INSTALL_TEST=yes')
const fresh = process.argv.includes('--fresh')
const rollback = process.argv[2] === '--rollback'
const lab = releaseChannel(fresh ? [] : process.argv.slice(rollback ? 3 : 2))
const tabsEnabled = process.env.CF_TEST_TABS === 'yes'
if (fresh && tabsEnabled) throw new Error('Fresh installation and old-tab upgrade require separate runs')
const proxy = z.enum(['caddy', 'nginx']).parse(process.env.CF_TEST_PROXY ?? 'caddy')
if (rollback && (fresh || tabsEnabled || proxy !== 'caddy'))
  throw new Error('Use a separate Caddy source for rollback')
if (proxy === 'nginx' && !tabsEnabled && !fresh)
  throw new Error('The Nginx upgrade case requires the browser fixture')
const binary = process.env.CF_TEST_CLAUDE
if (binary) checkClientHost(binary)
setDefaultResultOrder('ipv4first')
let tool = lab?.controller ?? resolve('dist/cf.mjs')
if (lab) {
  if (!rollback && !tabsEnabled) throw new Error('Require open browser contexts in the signed lab')
  process.env.CF_RELEASE_EVIDENCE = lab.proof
}
const image = z
  .object({ nginx: z.object({ id: z.string().regex(/^sha256:[0-9a-f]{64}$/) }) })
  .parse(JSON.parse(readFileSync('dist/templates/images.json', 'utf8'))).nginx.id
const origin = 'https://localhost:3410'
const root = origin + '/api/v1'
const staging = resolve('.agent-work/staging')
mkdirSync(staging, { recursive: true })
const parent = realpathSync(staging)
const home = mkdtempSync(join(parent, 'selfhost-'))
const source = join(home, 'source')
const restored = join(home, 'restored')
const archive = join(home, 'archives', 'check.cfb')
const email = 'owner@studio.example'
const password = () => randomBytes(24).toString('hex')
const initial = password()
const changed = password()
const nginx = 'cf-nginx-' + randomUUID()
const checkTime = Date.now()
const step = (name: string) => console.log(Math.round((Date.now() - checkTime) / 1000) + 's ' + name)
const cli = (
  dir: string,
  action: string,
  args: string[] = [],
  options: { status?: number; input?: string } = {},
) => call(process.execPath, [tool, action, '--home', dir, ...args], options)
const config = (dir: string) =>
  z
    .object({
      id: z.string().regex(/^cf[a-f0-9]{16}$/),
      epoch: z.uuid(),
      mode: z.enum(['nginx', 'caddy']),
      providers: ProviderSet.optional(),
      github: z.literal(true).optional(),
      preview: z.object({ slot: z.int() }).optional(),
    })
    .parse(JSON.parse(readFileSync(join(dir, 'instance.json'), 'utf8')))
function removeContainers(dir: string, volumes: 'keep' | 'discard') {
  if (dirname(dir) !== home || !existsSync(join(dir, 'instance.json'))) return
  const i = config(dir)
  call(
    'docker',
    [
      'compose',
      '--project-name',
      i.id,
      '--env-file',
      '.env',
      '-f',
      'compose.yaml',
      '-f',
      i.mode + '.yaml',
      ...providerTemplates(i.providers).flatMap((file) => ['-f', file]),
      ...(i.preview ? ['-f', 'preview.yaml'] : []),
      ...(i.github ? ['-f', 'github.yaml'] : []),
      // Compose skips inactive profiles even with --remove-orphans.
      '--profile',
      'backup',
      'down',
      // Optional provider workers can still belong to this disposable project.
      '--remove-orphans',
      ...(volumes === 'discard' ? ['--volumes'] : []),
    ],
    { cwd: dir },
  )
}
const body = async (res: Response, status = 200): Promise<unknown> => {
  assert.equal(res.status, status)
  return res.json()
}
const get = (address: string, headers: Record<string, string> = {}) =>
  fetch(address, { headers, signal: AbortSignal.timeout(60000), redirect: 'error' })
const post = (path: string, data: unknown, cookie = '', headers: Record<string, string> = {}) =>
  fetch(root + path, {
    method: 'POST',
    headers: {
      origin,
      cookie,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
      ...headers,
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(60000),
    redirect: 'error',
  })
function cookies(res: Response) {
  const all = res.headers.getSetCookie()
  assert.ok(all.some((c) => /; Secure/i.test(c) && /; HttpOnly/i.test(c)))
  return all.map((c) => c.split(';')[0]).join('; ')
}
async function ready() {
  for (let n = 0; n < 40; n++) {
    const res = await get(root + '/capabilities').catch(() => undefined)
    if (res?.ok) return Capabilities.parse(await res.json())
    await wait(1000)
  }
  throw new Error('Proxy did not serve the application over verified TLS')
}
async function assets() {
  const res = await get(origin + '/')
  assert.equal(res.status, 200)
  const paths = Array.from(
    (await res.text()).matchAll(/(?:href|src)="(\/assets\/[a-zA-Z0-9_.-]+)"/g),
    (m) => m[1],
  ).filter((x) => x !== undefined)
  assert.ok(paths.some((p) => p.endsWith('.js')) && paths.some((p) => p.endsWith('.css')))
  for (const path of paths) {
    const asset = await get(origin + path)
    assert.equal(asset.status, 200)
    assert.ok(!asset.headers.get('content-type')?.includes('html'))
    assert.ok((await asset.arrayBuffer()).byteLength > 0)
  }
}
async function watch(cookie: string) {
  const res = await get(root + '/events', { cookie })
  assert.equal(res.status, 200)
  assert.ok(res.headers.get('content-type')?.startsWith('text/event-stream'))
  assert.ok(res.body)
  const reader = res.body.getReader()
  try {
    let data = ''
    for (let n = 0; n < 5 && !data.includes('revision'); n++) {
      const part = await reader.read()
      if (part.done) break
      data += new TextDecoder().decode(part.value)
    }
    assert.ok(data.includes('revision'))
  } finally {
    await reader.cancel()
  }
}
const readDashboard = async (cookie: string) =>
  Dashboard.parse(await body(await get(root + '/dashboard', { cookie })))
async function sessionHeaders(cookie: string, workspace: string) {
  const data = await readDashboard(cookie)
  const current = data.sites.find((s) => s.workspaceId === workspace)
  assert.ok(current)
  const headers = { 'X-Crawl-Session': data.identity.session, 'X-Crawl-Access': current.accessRevision }
  return { headers, current }
}
async function localFolder(cookie: string, workspace: string) {
  const { headers, current } = await sessionHeaders(cookie, workspace)
  const create = '/workspaces/' + workspace + '/settings/sites'
  const domain = 'export.test'
  const target = RegisteredSite.parse(
    await body(
      await post(
        create,
        { domain, organizationId: current.organizationId, confirmed: true },
        cookie,
        headers,
      ),
    ),
  )
  const site = (await readDashboard(cookie)).sites.find((s) => s.workspaceId === target.workspaceId)
  assert.ok(site && site.offline && !site.latest)
  const url = '/workspaces/' + site.workspaceId + '/imports'
  const files = ['/', '/books/', '/shop/'].map((path) => ({
    path,
    html: '<h1>Books</h1><!--' + 'x'.repeat(400 * 1024) + '-->',
  }))
  const upload = { mode: 'export', pageLimit: 3, files }
  assert.equal((await post(url, upload, cookie, headers)).status, 403)
  headers['X-Crawl-Access'] = site.accessRevision
  assert.equal(
    (
      await post(
        url,
        { ...upload, files: Array.from({ length: 4 }, () => files).flat() },
        cookie,
        headers,
      )
    ).status,
    413,
  )
  const job = Accepted.parse(await body(await post(url, upload, cookie, headers), 202))
  for (let n = 0; n < 80; n++) {
    const op = Operation.parse(await body(await get(origin + job.statusPath, { cookie })))
    if (op.status === 'completed') {
      assert.ok(op.auditId)
      const result = AuditDetails.parse(
        await body(
          await get(root + audits(site.workspaceId) + '/' + op.auditId + '/details', { cookie }),
        ),
      )
      assert.equal(result.summary.source, 'export')
      assert.equal(result.pages.length, 3)
      assert.ok(
        result.pages.every(
          (p) => p.status === null && p.findings.some((f) => f.rule === 'title_missing'),
        ),
      )
      step('local export, real worker, proxy upload and scope boundaries passed')
      return
    }
    assert.ok(['queued', 'running'].includes(op.status), op.status + ' ' + (op.reason ?? ''))
    await wait(1000)
  }
  throw new Error('Local export timeout')
}
async function audit(cookie: string, workspace: string) {
  const route = '/workspaces/' + workspace + '/audits'
  const accepted = Accepted.parse(
    await body(await post(route, { mode: 'sample', pageLimit: 25 }, cookie), 202),
  )
  for (let i = 0; i < 80; i++) {
    const operation = Operation.parse(await body(await get(origin + accepted.statusPath, { cookie })))
    if (operation.status === 'completed') {
      assert.ok(operation.auditId)
      const url = root + route + '/' + operation.auditId
      const result = AuditSummary.parse(await body(await get(url, { cookie })))
      // The three sample pages also exercise the current on-page warning rules.
      assert.equal(result.source, 'sample')
      assert.equal(result.pagesChecked, 3)
      assert.equal(result.warningCount, 20)
      assert.equal(result.findingCount, 21)
      return { url, result }
    }
    assert.ok(
      ['queued', 'running'].includes(operation.status),
      operation.status + ' ' + (operation.reason ?? ''),
    )
    await wait(1000)
  }
  throw new Error('Audit timeout')
}
function installNginx(dir: string) {
  const folder = join(home, 'proxy')
  mkdirSync(folder)
  const crt = join(folder, 'tls.crt')
  call('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost',
    '-keyout',
    join(folder, 'tls.key'),
    '-out',
    crt,
  ])
  const location = readFileSync(join(dir, 'nginx-location.conf'), 'utf8')
  writeFileSync(
    join(folder, 'nginx.conf'),
    'events{} http { server { listen 127.0.0.1:3410 ssl; ssl_certificate /test/tls.crt; ssl_certificate_key /test/tls.key;\n' +
      location +
      '\n} }',
  )
  docker(
    'run',
    '--name',
    nginx,
    '--pull=never',
    '--network=host',
    '--read-only',
    '--tmpfs',
    '/var/cache/nginx',
    '--tmpfs',
    '/var/run',
    '-v',
    folder + ':/test:ro',
    '--entrypoint',
    'nginx',
    '-d',
    image,
    '-c',
    '/test/nginx.conf',
    '-g',
    'daemon off;',
  )
  setDefaultCACertificates([readFileSync(crt, 'utf8')])
  return crt
}
const exported = join(home, 'export')
const address = 'http://studio.example'
const pageFile = join(exported, 'news', 'index.html')
function makeExport() {
  fixtureDirectory(exported)
  fixtureDirectory(dirname(pageFile))
  localFile(
    join(exported, 'index.html'),
    '<html lang="en"><title>Home</title><h1>Home</h1><meta name="description" content="Home"><a href="/news/">News</a>',
    0o644,
  )
  localFile(pageFile, '<html lang="en"><h1>News</h1><meta name="description" content="New">', 0o644)
}
async function connect(dir: string, cookie: string, organization: string) {
  const args = [
    '--email',
    email,
    '--organization',
    organization,
    '--directory',
    exported,
    '--origin',
    address,
  ]
  const line = cli(dir, 'site', args).split('\n').at(-1)
  const { workspace } = z.object({ workspace: z.uuid() }).parse(JSON.parse(line ?? ''))
  for (let turn = 0; turn < 60; turn++) {
    const current = Dashboard.parse(await body(await get(root + '/dashboard', { cookie }))).sites.find(
      (w) => w.workspaceId === workspace,
    )
    assert.equal(current?.origin, address)
    if (current.httpReady) return workspace
    await wait(1000)
  }
  throw new Error('No HTTP heartbeat')
}
const collection = (id: string) => '/workspaces/' + id + '/work-packages'
const packageRoute = (task: WorkPackage) => collection(task.workspaceId) + '/' + task.packageId
async function makePackage(cookie: string, audit: AuditDetails) {
  const found = audit.pages.flatMap((p) => p.findings).find((f) => f.rule === 'title_missing')
  assert.ok(found)
  const { urlId, rule } = found
  return WorkPackage.parse(
    await body(
      await post(
        collection(audit.summary.workspaceId),
        { auditId: audit.summary.auditId, urlId, rule },
        cookie,
      ),
    ),
  )
}
const httpInput = { mode: 'http', pageLimit: 25 }
const audits = (id: string) => '/workspaces/' + id + '/audits'
async function sendAudit(cookie: string, id: string, packageId?: string) {
  const accepted = Accepted.parse(
    await body(await post(audits(id), { ...httpInput, packageId }, cookie), 202),
  )
  for (let i = 0; i < 80; i++) {
    const record = Operation.parse(await body(await get(origin + accepted.statusPath, { cookie })))
    if (!['queued', 'running'].includes(record.status)) return record
    await wait(1000)
  }
  throw new Error('HTTP audit timeout')
}
async function readAudit(cookie: string, id: string, packageId?: string) {
  const row = await sendAudit(cookie, id, packageId)
  assert.equal(row.status, 'completed', row.reason ?? 'missing result')
  assert.ok(row.auditId)
  const url = root + audits(id) + '/' + row.auditId + '/details'
  return { url, report: AuditDetails.parse(await body(await get(url, { cookie }))) }
}
async function controlledCases(cookie: string, id: string) {
  const settings = config(source)
  assert.ok(settings.preview)
  await withControlledSite(source, settings, async (mode) => {
    for (const [name, reason] of [
      ['redirect', 'fetch_denied'],
      ['metadata', 'fetch_denied'],
      ['rebind', 'fetch_denied'],
      ['mapped', 'fetch_denied'],
      ['oversize', 'oversize'],
      ['unsupported', 'unsupported'],
    ] as const) {
      mode(name)
      const row = await sendAudit(cookie, id)
      assert.equal(row.status, 'failed', name)
      assert.equal(row.reason, reason, name)
      assert.equal(row.auditId, null)
    }
    mode('allowed')
    const { report } = await readAudit(cookie, id)
    // The accessible site is complete. A robots exclusion must still be recorded.
    assert.equal(report.summary.coverage, 'complete')
    const query = new URLSearchParams({ part: 'timeline', auditId: report.summary.auditId })
    const logUrl = root + '/workspaces/' + id + '/audit-crawl-log?' + query.toString()
    assert.equal((await get(logUrl, { cookie })).status, 403)
    const { headers } = await sessionHeaders(cookie, id)
    const log = AuditCrawlLog.parse(await body(await get(logUrl, { cookie, ...headers })))
    assert.equal(log.part, 'timeline')
    assert.equal(log.auditId, report.summary.auditId)
    assert.equal(log.crawl?.stop, 'skipped')
    assert.equal(log.crawl.blocked, 1)
    assert.deepEqual(log.crawl.blockedPaths, ['/closed'])
    assert.deepEqual(
      report.pages.map((p) => p.path),
      ['/next'],
    )
  })
  step('isolated DNS change, redirects, mixed answers, robots, size and MIME checks passed')
}
const grant = (client: string, workspace: string, kind: 'mcp' | 'api' = 'mcp') =>
  cli(source, 'grant', ['--kind', kind, '--email', email, '--workspace', workspace, '--client', client])
async function compareMcp(task: WorkPackage, readTask: () => Promise<WorkPackage>) {
  const client = 'audit-reader'
  const { token } = z
    .object({ token: z.string().min(32) })
    .parse(JSON.parse(grant(client, task.workspaceId)))
  const target = { workspaceId: task.workspaceId, packageId: task.packageId }
  const version = '2026-07-28'
  const name = 'work_package'
  const method = 'tools/call'
  const _meta = {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientInfo': { name: client, version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': {},
  }
  const response = await fetch(origin + '/mcp', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'X-Crawl-Client': client,
      'MCP-Protocol-Version': version,
      'Mcp-Method': method,
      'Mcp-Name': name,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name, arguments: target, _meta } }),
    signal: AbortSignal.timeout(60000),
    redirect: 'error',
  })
  assert.equal(response.status, 200)
  const raw = await response.text()
  const data = response.headers.get('content-type')?.startsWith('text/event-stream')
    ? raw
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .find((l) => l.includes('"result"'))
    : raw
  assert.ok(data)
  const parsed = z
    .object({ result: z.object({ structuredContent: WorkPackage }) })
    .parse(JSON.parse(data))
  // Issuing the read grant is itself a workspace change. Compare both
  // transports at that revision and prove the underlying proof did not move.
  const current = await readTask()
  assert.deepEqual(current, { ...task, revision: task.revision + 1 })
  assert.deepEqual(parsed.result.structuredContent, current)
}
async function measureHttp(cookie: string, id: string) {
  const html = join(exported, 'index.html')
  const original = readFileSync(html)
  const pages = Array.from({ length: 25 }, (_, i) => 'file-' + i + '.html')
  const menu = '<nav>' + pages.map((p) => '<a href="/' + p + '">' + p + '</a>').join('') + '</nav>'
  const body =
    '<html lang="en"><title>Updates</title><h1>Updates</h1><meta name="description" content="Updates">' +
    menu
  try {
    for (const page of pages) localFile(join(exported, page), body, 0o644)
    writeFileSync(html, body)
    const start = Date.now()
    const { report } = await readAudit(cookie, id)
    const elapsed = Date.now() - start
    assert.equal(report.summary.coverage, 'partial')
    assert.equal(report.summary.pagesChecked, 25)
    assert.equal(report.pages[0]?.outgoing, 25)
    assert.equal(
      report.pages.some((p) => p.path === '/file-24.html'),
      false,
    )
    const peak = (service: string) => {
      const container = config(source).id + '-' + service + '-1'
      const bytes = docker(
        'exec',
        container,
        'sh',
        '-c',
        'cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo unavailable',
      )
      return /^\d+$/.test(bytes) ? String(Math.ceil(Number(bytes) / 1048576)) : 'unavailable'
    }
    step(
      'HTTP wall ms ' +
        elapsed +
        ' for 25 of 26 pages. Cgroup peaks MiB worker ' +
        peak('worker') +
        ' gateway ' +
        peak('browser') +
        ' database ' +
        peak('postgres'),
    )
  } finally {
    writeFileSync(html, original)
  }
}
function checkNews({ summary, pages }: AuditDetails, fixed: boolean) {
  // The title repair removes the only error. Both short pages still have six warnings.
  assert.equal(summary.source, 'http')
  assert.equal(summary.pagesChecked, 2)
  assert.equal(summary.warningCount, 12)
  assert.equal(summary.findingCount, fixed ? 12 : 13)
  assert.deepEqual(pages.map((page) => page.path).sort(), ['/', '/news/'])
  const findings = pages.flatMap((page) => page.findings)
  const errors = findings.filter((f) => f.severity === 'error').map((f) => [f.path, f.rule])
  assert.deepEqual(errors, fixed ? [] : [['/news/', 'title_missing']])
  for (const page of pages) assert.equal(page.findings.filter((f) => f.severity === 'warning').length, 6)
}
async function exerciseSite(cookie: string, organization: string, sample: AuditSummary, ca: string) {
  makeExport()
  const id = await connect(source, cookie, organization)
  step('isolated HTTP connected. Checking manual correction')
  const first = await readAudit(cookie, id)
  checkNews(first.report, false)
  const task = await makePackage(cookie, first.report)
  const link = packageRoute(task)
  const readTask = async () => WorkPackage.parse(await body(await get(root + link, { cookie })))
  await body(await post(link + '/decision', { decision: 'applied' }, cookie))
  let later = 0
  for (let n = 0; n < 2; n++) {
    const { report } = await readAudit(cookie, id, task.packageId)
    checkNews(report, false)
    if (report.summary.coverage === 'complete') later++
    assert.equal((await readTask()).state, 'still_present')
  }
  writeFileSync(
    pageFile,
    '<html lang="en"><title>Local news</title><h1>News</h1><meta name="description" content="New">',
  )
  const last = await readAudit(cookie, id, task.packageId)
  checkNews(last.report, true)
  // ADR 0008 retains ten whole-site runs. Partial rechecks use a separate slot.
  if (last.report.summary.coverage === 'complete') later++
  for (; later < 10; later++) {
    if (later === 3 || later === 9) {
      const retained = AuditDetails.parse(await body(await get(first.url, { cookie })))
      checkNews(retained, false)
    }
    const { report } = await readAudit(cookie, id)
    assert.equal(report.summary.coverage, 'complete')
    checkNews(report, true)
  }
  assert.equal((await get(first.url, { cookie })).status, 410)
  const fixed = await readTask()
  assert.equal(fixed.state, 'fixed')
  assert.deepEqual(fixed.before, task.before)
  assert.equal(fixed.after?.state, 'retained')
  assert.equal(fixed.after.snapshot?.excerpt, 'Local news')
  await compareMcp(fixed, readTask)
  step('ten whole-site runs retained, older details expired, immutable proof and MCP passed')
  if (binary)
    await readWithClient({
      binary,
      ca,
      home,
      sample,
      task: fixed,
      grant,
      revoke: (id) => {
        cli(source, 'revoke', ['--grant', id])
      },
      step,
    })
  const policy = join(exported, 'robots.txt')
  symlinkSync('index.html', policy)
  try {
    assert.equal((await sendAudit(cookie, id)).reason, 'robots')
  } finally {
    unlinkSync(policy)
  }
  await measureHttp(cookie, id)
  await controlledCases(cookie, id)
  return readTask()
}
async function afterRecovery(
  cookie: string,
  organization: string,
  proof: WorkPackage,
  erased: WorkPackage,
) {
  const id = proof.workspaceId
  assert.equal((await get(root + packageRoute(erased), { cookie })).status, 404)
  const current = WorkPackage.parse(await body(await get(root + packageRoute(proof), { cookie })))
  assert.deepEqual(current.before, proof.before)
  assert.deepEqual(current.after, proof.after)
  assert.equal(current.state, 'fixed')
  const dashboard = await readDashboard(cookie)
  assert.equal(dashboard.sites.find((w) => w.workspaceId === id)?.httpReady, false)
  assert.equal((await post(audits(id), httpInput, cookie)).status, 503)
  assert.equal(await connect(restored, cookie, organization), id)
  const fresh = await readAudit(cookie, id, proof.packageId)
  checkNews(fresh.report, true)
  step('post-backup erasure replayed. Restored evidence and explicit HTTP reconnection passed')
}
async function exercise() {
  assert.match(docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'), /^unix:\/\//)
  assert.equal(docker('image', 'inspect', '--format', '{{.Id}}', image), image)
  const activeVersion = z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync('dist/images/release.json', 'utf8'))).version
  step((fresh ? 'clean current installation via ' : 'empty predecessor installation via ') + proxy)
  const older = lab?.controller ?? resolve('.agent-work/staging/test-predecessor/cf.mjs')
  const setup = call(process.execPath, [
    fresh ? tool : older,
    'install',
    '--home',
    source,
    '--origin',
    origin,
    '--mode',
    proxy,
    ...(proxy === 'nginx' ? ['--upstream', '3411'] : []),
    '--offline',
  ])
  const code = z.string().length(32).parse(setup.split('\n').at(-1))
  const old = config(source)
  checkEntrypoints(old.id, fresh ? tool : older)
  const container = (name: string) => old.id + '-' + name + '-1'
  const ca = proxy === 'nginx' ? installNginx(source) : join(home, 'ca.crt')
  if (proxy === 'caddy') {
    // The proxy process starts before Caddy has created this installation's CA.
    const deadline = Date.now() + 60000
    const server = container('proxy')
    for (;;) {
      const copy = spawnSync(
        'docker',
        ['cp', server + ':/data/caddy/pki/authorities/local/root.crt', ca],
        { timeout: 10000, stdio: 'ignore' },
      )
      if (copy.status === 0) break
      if (copy.status !== 1 || Date.now() >= deadline)
        throw new Error('Caddy root certificate unavailable')
      assert.equal(docker('inspect', '--format', '{{.State.Status}}', server), 'running')
      await wait(1000)
    }
    setDefaultCACertificates([readFileSync(ca, 'utf8')])
  }
  const caps = await ready()
  assert.ok(caps.setup && !caps.sample)
  assert.equal(caps.release, fresh ? activeVersion : (lab?.previous ?? '0.0.0'))
  const assetsDir = join(source, 'web', 'assets')
  const priorAsset =
    lab && !rollback
      ? readdirSync(assetsDir).find((name) => name.endsWith('.js'))
      : 'previous-' + randomUUID() + '.js'
  assert.ok(priorAsset)
  // An extra retained asset can only return from the archive, never from a clean image.
  if (!lab || rollback) localFile(join(assetsDir, priorAsset), 'export const previous=true', 0o644)
  const original = readFileSync(join(assetsDir, priorAsset))
  async function checkPrior() {
    const response = await get(origin + '/assets/' + priorAsset)
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), original)
    assert.equal((await get(origin + '/assets/absent-' + randomUUID() + '.js')).status, 404)
  }
  await assets()
  assert.equal(
    docker('inspect', '--format', '{{.HostConfig.NetworkMode}}', container('browser')),
    'none',
  )
  for (const service of ['browser', 'worker', 'app']) {
    assert.equal(
      docker('inspect', '--format', '{{.HostConfig.ReadonlyRootfs}}', container(service)),
      'true',
    )
    assert.equal(
      docker('port', container(service)),
      proxy === 'nginx' && service === 'app' ? '3000/tcp -> 127.0.0.1:3411' : '',
    )
  }
  assert.equal(
    docker(
      'inspect',
      '--format',
      '{{range .Mounts}}{{println .Destination}}{{end}}',
      container('browser'),
    ),
    '/srv/crawl/bridge',
  )
  step('TLS, assets and isolation passed. Claiming the first account')
  // The account language overrides the browser locale after login.
  const user = { code, email, organization: 'River & Sea', password: initial, language: 'de' }
  const claimed = await post('/setup', user)
  assert.equal(claimed.status, 200)
  const cookie = cookies(claimed)
  assert.equal((await post('/setup', user)).status, 403)
  const dashboard = await readDashboard(cookie)
  const site = dashboard.sites[0]
  assert.ok(site && !site.latest && !site.operations.length && dashboard.sites.length === 1)
  const status = OperatorStatus.parse(await body(await get(root + '/operator', { cookie })))
  assert.ok(status.worker && status.browser && !status.backupAt)
  await watch(cookie)
  const firstExample = await audit(cookie, site.workspaceId)
  step('SSE and worker passed. Stopping Valkey')
  docker('stop', container('valkey'))
  const { url, result } = await audit(cookie, site.workspaceId)
  docker('start', container('valkey'))
  const client = 'audit-reader'
  const key = z
    .object({ id: z.uuid(), token: z.string().min(32) })
    .parse(JSON.parse(grant(client, site.workspaceId, 'api')))
  const auth = { authorization: 'Bearer ' + key.token, 'X-Crawl-Client': client }
  assert.deepEqual(await body(await get(url, auth)), result)
  if (fresh) {
    await localFolder(cookie, site.workspaceId)
    checkOperatorSlot(old, (status) => cli(source, 'revoke', ['--grant', key.id], { status }))
    assert.equal((await get(url, auth)).status, 401)
    const github = githubService(source, old.id)
    github.enable(tool)
    await ready()
    cli(source, 'backup', ['--archive', archive])
    cli(source, 'verify-backup', ['--archive', archive])
    cli(source, 'stop')
    cli(source, 'start')
    assert.equal((await ready()).release, activeVersion)
    github.kept()
    github.finish(tool)
    await ready()
    assert.equal((await get(url, auth)).status, 401)
    const signedIn = await post('/login', { email, password: initial })
    assert.equal(signedIn.status, 200)
    const session = { cookie: cookies(signedIn) }
    assert.deepEqual(await body(await get(url, session)), result)
    const health = OperatorStatus.parse(await body(await get(root + '/operator', session)))
    assert.ok(health.backupAt && health.verifiedAt && health.verifiedAt >= health.backupAt)
    step('fresh installation, verified backup, restart, evidence and revocation passed')
    return
  }
  step('cache outage and scoped key passed. Updating the predecessor')
  const previousArchive = join(home, 'archives', 'previous.cfb')
  const update = ['--archive', previousArchive, '--offline']
  const keyFile = join(home, 'recovery', old.id + '.key')
  const channel = (args: string[], status: number, env: NodeJS.ProcessEnv) =>
    call(process.execPath, [tool, ...args, '--home', source], { status, env })
  const restoreAndCheck = async (file: string, lastReceipt: string, fingerprint?: string) => {
    const release = z
      .object({ version: z.string(), schema: z.int().positive() })
      .parse(JSON.parse(readFileSync(join(dirname(tool), 'images/release.json'), 'utf8')))
    assert.equal(release.version, rollback ? caps.release : activeVersion)
    step('checking live-source refusal, quarantine and reconciliation in a separate installation')
    await recover(
      cli,
      {
        source,
        restored,
        old,
        origin,
        archive: file,
        key: keyFile,
        ...release,
        ...(fingerprint && { fingerprint }),
        email,
        organization: site.organizationId,
        password: changed,
        receipts: [...Array.from({ length: 32 }, () => randomBytes(32).toString('hex')), lastReceipt],
      },
      () => removeContainers(source, 'keep'),
    )
    step('source retired. Checking the existing Nginx path')
    installNginx(restored)
    const online = await ready()
    assert.equal(online.setup, false)
    assert.equal(online.release, release.version)
    await checkPrior()
    await assets()
    assert.equal((await get(url, { cookie })).status, 401)
    assert.equal((await get(url, auth)).status, 401)
    assert.equal((await post('/login', { email, password: initial })).status, 401)
    const login = await post('/login', { email, password: changed })
    assert.equal(login.status, 200)
    const active = cookies(login)
    const recovered = OperatorStatus.parse(await body(await get(root + '/operator', { cookie: active })))
    assert.equal(recovered.backupAt, null)
    assert.equal(recovered.verifiedAt, null)
    const { diagnostics } = OperatorDiagnostics.parse(
      await body(await get(root + '/operator', { cookie: active, 'X-Crawl-Diagnostics': '1' })),
    )
    assert.ok(
      diagnostics?.recoveredAt &&
        diagnostics.sourceBackupAt &&
        diagnostics.recoveredAt >= diagnostics.sourceBackupAt,
    )
    cli(restored, 'status', [], { status: 2 })
    await watch(active)
    assert.deepEqual(await body(await get(url, { cookie: active })), result)
    await audit(active, site.workspaceId)
    step('verified Nginx, restore, revoked access, stable result and new work')
    return active
  }
  const erasedByReceipt = async () => {
    const externallyErased = await makePackage(
      cookie,
      AuditDetails.parse(await body(await get(firstExample.url + '/details', { cookie }))),
    )
    const lastReceipt = createHash('sha256')
      .update(externallyErased.workspaceId + ':' + externallyErased.packageId)
      .digest('hex')

    return { externallyErased, lastReceipt }
  }
  if (rollback) {
    const { externallyErased, lastReceipt } = await erasedByReceipt()
    const retained = await makePackage(
      cookie,
      AuditDetails.parse(await body(await get(url + '/details', { cookie }))),
    )
    const request = lab
      ? await channelRequest(lab, previousArchive, channel)
      : { args: ['update', ...update], env: {} }
    const fingerprint = await interruptAfterMigration(
      tool,
      source,
      request,
      previousArchive,
      keyFile,
      activeVersion,
    )
    cli(source, 'start', [], { status: 1 })
    tool = older
    const active = await restoreAndCheck(previousArchive, lastReceipt, fingerprint)
    assert.equal((await get(root + packageRoute(externallyErased), { cookie: active })).status, 404)
    const recovered = WorkPackage.parse(
      await body(await get(root + packageRoute(retained), { cookie: active })),
    )
    assert.deepEqual(recovered.before, retained.before)
    step(
      'interrupted upgrade restored the predecessor, matching archive, file, work package and erasure',
    )
    return
  }
  if (!lab)
    cli(source, 'update', ['--archive', join(home, 'source/instance.json'), '--offline'], { status: 1 })
  assert.equal((await ready()).release, caps.release)
  assert.deepEqual(await body(await get(url, auth)), result)
  const github = lab || tabsEnabled ? undefined : githubService(source, old.id)
  github?.enable(older)
  await using tabs = tabsEnabled ? await openTabs(email, initial, source, lab?.previous) : null
  if (tabs) step('two isolated browser contexts ready for the upgrade')
  if (lab) {
    await exerciseChannel(lab, previousArchive, channel)
    tool = join(source, 'updates', activeVersion, 'dist', 'cf.mjs')
    process.env.CF_RELEASE_EVIDENCE = join(source, 'updates', activeVersion, 'evidence')
  } else {
    await interruptUpdate(tool, source, update, cli)
    step('exclusive upgrade, interrupted process and replacement key refusal passed')
    cli(source, 'update', update)
  }
  github?.kept()
  github?.finish(tool)
  step('update completed. Checking previous files and versions')
  checkEntrypoints(old.id, tool)
  assert.notEqual(activeVersion, caps.release)
  assert.equal((await ready()).release, activeVersion)
  const updated = await get(url, { cookie })
  assert.equal(updated.headers.get('X-Crawl-Release'), activeVersion)
  assert.deepEqual(await body(updated), result)
  await checkPrior()
  assert.deepEqual(await body(await get(url, auth)), result)
  if (tabs) {
    await tabs.upgrade(activeVersion)
    if (lab) {
      await assets()
      await watch(cookie)
      cli(source, 'revoke', ['--grant', key.id])
      assert.equal((await get(url, auth)).status, 401)
      step(
        'signed ' + lab.index.automation + ' channel, backup, tabs and revocation passed via ' + proxy,
      )
      return
    }
    step(
      'retained old lazy module, real 404 after withdrawal and a single manual reload passed via ' +
        proxy,
    )
  }
  step('old asset retained. Connecting the static export')
  const proof = await exerciseSite(cookie, site.organizationId, result, ca)
  if (tabs) {
    await tabs.evidence(proof)
    step('verified the same HTTP proof in the browser via ' + proxy)
  }
  await localFolder(cookie, site.workspaceId)
  if (tabs && proxy === 'nginx') return
  const erased = await makePackage(
    cookie,
    AuditDetails.parse(await body(await get(url + '/details', { cookie }))),
  )
  const { externallyErased, lastReceipt } = await erasedByReceipt()
  step('backing up including packages')
  cli(source, 'backup', ['--archive', archive])
  step('archive bytes ' + statSync(archive).size)
  cli(source, 'status', [], { status: 2 })
  cli(source, 'verify-backup', ['--archive', archive, '--key', join(home, 'wrong.key')], { status: 1 })
  const failure = OperatorStatus.parse(await body(await get(root + '/operator', { cookie })))
  assert.ok(failure.events.some((e) => e.event === 'backup_failed'))
  step('checking the encrypted backup in a temporary installation')
  cli(source, 'verify-backup', ['--archive', archive])
  const observed = OperatorStatus.parse(await body(await get(root + '/operator', { cookie })))
  assert.ok(observed.backupAt && observed.verifiedAt)
  cli(source, 'status')
  const { headers: backupHeaders } = await sessionHeaders(cookie, site.workspaceId)
  const automatic = await verifiedAutomaticArchive(
    old.id,
    home,
    async () => body(await get(root + '/operator/backup', { cookie, ...backupHeaders })),
    async () => {
      assert.deepEqual(await body(await post('/operator/backup', {}, cookie, backupHeaders), 202), {
        requested: true,
      })
    },
    (action, args) => cli(source, action, args),
  )
  const erase = [
    '--email',
    email,
    '--organization',
    site.organizationId,
    '--workspace',
    site.workspaceId,
    '--package',
    erased.packageId,
  ]
  cli(source, 'erase', erase, { status: 1 })
  z.object({ receipt: z.string().regex(/^[0-9a-f]{64}$/) }).parse(
    JSON.parse(cli(source, 'erase', [...erase, '--confirm'])),
  )
  assert.equal((await get(root + packageRoute(erased), { cookie })).status, 404)
  cli(source, 'revoke', ['--grant', key.id])
  assert.equal((await get(url, auth)).status, 401)
  const active = await restoreAndCheck(proxy === 'nginx' ? automatic : archive, lastReceipt)
  assert.equal((await get(root + packageRoute(externallyErased), { cookie: active })).status, 404)
  await afterRecovery(active, site.organizationId, proof, erased)
}
try {
  await exercise()
} finally {
  if (
    existsSync(join(home, 'proxy/nginx.conf')) &&
    docker('ps', '-aq', '--filter', 'name=^/' + nginx + '$')
  )
    docker('rm', '-f', nginx)
  removeContainers(restored, 'discard')
  removeContainers(source, 'discard')
  if (dirname(home) === parent && realpathSync(home) === home) rmSync(home, { recursive: true })
}
