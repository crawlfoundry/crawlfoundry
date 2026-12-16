import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
import { AuditDetails, WorkPackage } from '@crawlfoundry/contracts/evidence'
import { Capabilities, OperatorStatus, OperatorDiagnostics } from '@crawlfoundry/contracts/session'
import { z } from 'zod'
import { checkClientHost, readWithClient } from './agent.ts'
import { openTabs } from './browser.ts'

// Use only inside a dedicated, local Linux test machine with preloaded images.
if (process.platform !== 'linux' || process.env.CF_ISOLATED_INSTALL_TEST !== 'yes')
  throw new Error('Requires a disposable Linux host and CF_ISOLATED_INSTALL_TEST=yes')
const fresh = process.argv.includes('--fresh')
const tabsEnabled = process.env.CF_TEST_TABS === 'yes'
if (fresh && tabsEnabled) throw new Error('Fresh installation and old-tab upgrade require separate runs')
const proxy = z.enum(['caddy', 'nginx']).parse(process.env.CF_TEST_PROXY ?? 'caddy')
if (proxy === 'nginx' && !tabsEnabled)
  throw new Error('The Nginx upgrade case requires the browser fixture')
const binary = process.env.CF_TEST_CLAUDE
if (binary) checkClientHost(binary)
setDefaultResultOrder('ipv4first')
const tool = resolve('dist/cf.mjs')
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
function call(
  bin: string,
  args: string[],
  options: { status?: number; input?: string; cwd?: string } = {},
) {
  const run = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: 1200000,
    ...(options.input ? { input: options.input } : {}),
    cwd: options.cwd ?? process.cwd(),
  })
  if (run.status !== (options.status ?? 0)) {
    const name = bin === process.execPath ? args[1] : bin + ' ' + (args[0] ?? '')
    // Only print the CLI's sanitized error. Never dump a subprocess transcript.
    if (bin === process.execPath)
      console.error(
        run.stderr
          .split('\n')
          .at(0)
          ?.replace(/[A-Za-z0-9_-]{30,}/g, '[omitted]')
          .slice(0, 120),
      )
    throw new Error('Unexpected exit for ' + name + ': ' + String(run.status))
  }
  return run.stdout.trim()
}
const cli = (
  dir: string,
  action: string,
  args: string[] = [],
  options: { status?: number; input?: string } = {},
) => call(process.execPath, [tool, action, '--home', dir, ...args], options)
const docker = (...args: string[]) => call('docker', args)
const config = (dir: string) =>
  z
    .object({
      id: z.string().regex(/^cf[a-f0-9]{16}$/),
      epoch: z.uuid(),
      mode: z.enum(['nginx', 'caddy']),
      preview: z.object({ slot: z.int() }).optional(),
    })
    .parse(JSON.parse(readFileSync(join(dir, 'instance.json'), 'utf8')))
function cleanup(dir: string) {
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
      ...(i.preview ? ['-f', 'preview.yaml'] : []),
      'down',
      '--volumes',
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
async function localFolder(cookie: string, workspace: string) {
  const read = async () => Dashboard.parse(await body(await get(root + '/dashboard', { cookie })))
  const data = await read()
  const current = data.sites.find((s) => s.workspaceId === workspace)
  assert.ok(current)
  const headers = { 'X-Crawl-Session': data.identity.session, 'X-Crawl-Access': current.accessRevision }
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
  const site = (await read()).sites.find((s) => s.workspaceId === target.workspaceId)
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
      assert.equal(result.warningCount, 1)
      assert.equal(result.findingCount, 2)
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
async function interruptUpdate(args: string[]) {
  const state = join(source, 'update.json')
  const child = spawn(process.execPath, [tool, 'update', '--home', source, ...args], {
    stdio: 'ignore',
    timeout: 1200000,
  })
  const stopped = once(child, 'exit')
  const deadline = Date.now() + 1000 * 1000
  try {
    let tested = false
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() > deadline)
        throw new Error('Interrupted upgrade checkpoint not reached')
      if (existsSync(state)) {
        const { phase } = z.object({ phase: z.string() }).parse(JSON.parse(readFileSync(state, 'utf8')))
        if (phase === 'prepare' && !tested) {
          cli(source, 'update', args, { status: 1 })
          tested = true
        }
        if (phase === 'migrate') {
          assert.ok(tested)
          child.kill('SIGKILL')
          await stopped
          assert.ok(existsSync(state))
          const wrong = join(home, 'wrong.key')
          writeFileSync(wrong, randomBytes(32).toString('hex'), { mode: 0o600 })
          cli(source, 'update', [...args, '--key', wrong], { status: 1 })
          assert.ok(existsSync(state))
          cli(source, 'start', [], { status: 1 })
          step('exclusive upgrade, interrupted process and replacement key refusal passed')
          return
        }
      }
      await wait(10)
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await stopped
  }
}
const exported = join(home, 'export')
const address = 'http://studio.example'
const pageFile = join(exported, 'news', 'index.html')
function makeExport() {
  mkdirSync(exported, { mode: 0o755 })
  mkdirSync(dirname(pageFile), { mode: 0o755 })
  writeFileSync(
    join(exported, 'index.html'),
    '<html lang="en"><title>Home</title><h1>Home</h1><meta name="description" content="Home"><a href="/news/">News</a>',
    { mode: 0o644 },
  )
  writeFileSync(pageFile, '<html lang="en"><h1>News</h1><meta name="description" content="New">', {
    mode: 0o644,
  })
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
  const base = [
    'compose',
    '--project-name',
    settings.id,
    '--env-file',
    '.env',
    '-f',
    'compose.yaml',
    '-f',
    settings.mode + '.yaml',
    '-f',
    'preview.yaml',
  ]
  const up = ['up', '-d', '--wait', '--no-deps', 'preview-dns', 'preview-site']
  const fixtures = join(source, 'fixtures')
  mkdirSync(fixtures, { mode: 0o755 })
  const mode = (test: string) => writeFileSync(join(fixtures, 'mode'), test, { mode: 0o644 })
  writeFileSync(join(fixtures, 'origin.mjs'), readFileSync('tests/release/controlled-origin.mjs'), {
    mode: 0o644,
  })
  writeFileSync(
    join(source, 'controlled.yaml'),
    `services:
  preview-dns:
    command: [/lab/origin.mjs, dns]
    volumes: ['./fixtures:/lab:ro']
  preview-site:
    command: [/lab/origin.mjs, site]
    volumes: ['./fixtures:/lab:ro']
`,
  )
  mode('redirect')
  call('docker', [...base, '-f', 'controlled.yaml', ...up], { cwd: source })
  try {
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
    assert.equal(report.summary.coverage, 'partial')
    assert.deepEqual(
      report.pages.map((p) => p.path),
      ['/next'],
    )
    const logs = (name: string) => docker('logs', settings.id + '-preview-' + name + '-1')
    const dns = logs('dns')
    const site = logs('site')
    assert.match(dns, /CHANGED_DNS/)
    assert.match(dns, /MAPPED_DNS/)
    assert.doesNotMatch(dns, /PROTECTED_CONNECTION/)
    assert.match(site, /ALLOWED_REDIRECT/)
    assert.doesNotMatch(site, /BAD_REQUEST/)
    step('isolated DNS change, redirects, mixed answers, robots, size and MIME checks passed')
  } finally {
    call('docker', [...base, ...up], { cwd: source })
  }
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
    for (const page of pages) writeFileSync(join(exported, page), body, { mode: 0o644 })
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
async function exerciseSite(cookie: string, organization: string, sample: AuditSummary, ca: string) {
  makeExport()
  const id = await connect(source, cookie, organization)
  step('isolated HTTP connected. Checking manual correction')
  const first = await readAudit(cookie, id)
  assert.equal(first.report.summary.pagesChecked, 2)
  assert.equal(first.report.summary.findingCount, 1)
  const task = await makePackage(cookie, first.report)
  const link = packageRoute(task)
  const readTask = async () => WorkPackage.parse(await body(await get(root + link, { cookie })))
  await body(await post(link + '/decision', { decision: 'applied' }, cookie))
  for (let n = 0; n < 2; n++) {
    await readAudit(cookie, id, task.packageId)
    assert.equal((await readTask()).state, 'still_present')
  }
  writeFileSync(
    pageFile,
    '<html lang="en"><title>Local news</title><h1>News</h1><meta name="description" content="New">',
  )
  const last = await readAudit(cookie, id, task.packageId)
  assert.equal(last.report.summary.findingCount, 0)
  assert.equal((await get(first.url, { cookie })).status, 410)
  const fixed = await readTask()
  assert.equal(fixed.state, 'fixed')
  assert.deepEqual(fixed.before, task.before)
  assert.equal(fixed.after?.state, 'retained')
  assert.equal(fixed.after.snapshot?.excerpt, 'Local news')
  await compareMcp(fixed, readTask)
  step('four HTTP runs, raw detail expiry, immutable proof and MCP passed')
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
  const dashboard = Dashboard.parse(await body(await get(root + '/dashboard', { cookie })))
  assert.equal(dashboard.sites.find((w) => w.workspaceId === id)?.httpReady, false)
  assert.equal((await post(audits(id), httpInput, cookie)).status, 503)
  assert.equal(await connect(restored, cookie, organization), id)
  const fresh = await readAudit(cookie, id, proof.packageId)
  assert.equal(fresh.report.summary.findingCount, 0)
  step('post-backup erasure replayed. Restored evidence and explicit HTTP reconnection passed')
}
async function exercise() {
  assert.match(docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'), /^unix:\/\//)
  assert.equal(docker('image', 'inspect', '--format', '{{.Id}}', image), image)
  const activeVersion = z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync('dist/images/release.json', 'utf8'))).version
  step((fresh ? 'clean current installation via ' : 'empty predecessor installation via ') + proxy)
  const older = resolve('.agent-work/staging/test-predecessor/cf.mjs')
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
  assert.equal(caps.release, fresh ? activeVersion : '0.0.0')
  const priorAsset = 'previous-' + randomUUID() + '.js'
  writeFileSync(join(source, 'web', 'assets', priorAsset), 'export const previous=true')
  async function checkPrior() {
    const response = await get(origin + '/assets/' + priorAsset)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'export const previous=true')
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
  const user = { code, email, organization: 'River & Sea', password: initial }
  const claimed = await post('/setup', user)
  assert.equal(claimed.status, 200)
  const cookie = cookies(claimed)
  assert.equal((await post('/setup', user)).status, 403)
  const dashboard = Dashboard.parse(await body(await get(root + '/dashboard', { cookie })))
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
    cli(source, 'revoke', ['--grant', key.id])
    assert.equal((await get(url, auth)).status, 401)
    cli(source, 'backup', ['--archive', archive])
    cli(source, 'verify-backup', ['--archive', archive])
    cli(source, 'stop')
    cli(source, 'start')
    assert.equal((await ready()).release, activeVersion)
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
  step('cache outage and scoped key passed. Updating the test predecessor')
  const update = ['--archive', join(home, 'archives', 'previous.cfb'), '--offline']
  cli(source, 'update', ['--archive', join(home, 'source/instance.json'), '--offline'], { status: 1 })
  assert.equal((await ready()).release, caps.release)
  assert.deepEqual(await body(await get(url, auth)), result)
  await using tabs = tabsEnabled ? await openTabs(email, initial, source) : null
  if (tabs) step('two isolated browser contexts ready for the upgrade')
  await interruptUpdate(update)
  cli(source, 'update', update)
  step('update completed. Checking previous files and versions')
  assert.notEqual(activeVersion, caps.release)
  assert.equal((await ready()).release, activeVersion)
  const updated = await get(url, { cookie })
  assert.equal(updated.headers.get('X-Crawl-Release'), activeVersion)
  assert.deepEqual(await body(updated), result)
  await checkPrior()
  assert.deepEqual(await body(await get(url, auth)), result)
  if (tabs) {
    await tabs.upgrade(activeVersion)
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
  const externallyErased = await makePackage(
    cookie,
    AuditDetails.parse(await body(await get(firstExample.url + '/details', { cookie }))),
  )
  const lastReceipt = createHash('sha256')
    .update(externallyErased.workspaceId + ':' + externallyErased.packageId)
    .digest('hex')
  const boundaries = Array.from({ length: 32 }, () => [
    '--receipt',
    randomBytes(32).toString('hex'),
  ]).flat()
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
  const restore = [
    '--origin',
    origin,
    '--mode',
    'nginx',
    '--upstream',
    '3411',
    '--archive',
    archive,
    '--key',
    join(home, 'recovery', old.id + '.key'),
    '--offline',
  ]
  cli(restored, 'restore', restore, { status: 1 })
  assert.ok(!existsSync(restored))
  step('refused live source. Restoring to a new installation')
  cli(source, 'stop')
  cli(restored, 'restore', restore)
  assert.ok(config(restored).epoch !== old.epoch)
  cli(restored, 'start', [], { status: 1 })
  cli(restored, 'stop')
  const owners = z
    .object({ organizations: z.array(z.object({ id: z.uuid() })) })
    .parse(JSON.parse(cli(restored, 'candidates', ['--email', email])))
  assert.equal(owners.organizations[0]?.id, site.organizationId)
  const resume = ['--from', source, '--email', email, '--organization', site.organizationId]
  cli(restored, 'resume', resume, { input: changed, status: 1 })
  call(
    'docker',
    [
      'compose',
      '--project-name',
      old.id,
      '--env-file',
      '.env',
      '-f',
      'compose.yaml',
      '-f',
      old.mode + '.yaml',
      '-f',
      'preview.yaml',
      'down',
    ],
    { cwd: source },
  )
  cli(
    restored,
    'resume',
    ['--source-lost', '--email', email, '--organization', site.organizationId, '--reconciled'],
    { status: 1, input: changed },
  )
  step('quarantine and source volume checks passed. Reconciling with an explicit replacement credential')
  cli(restored, 'resume', [...resume, '--reconciled', ...boundaries, '--receipt', lastReceipt], {
    input: changed,
  })
  cli(restored, 'stop')
  // Recreate a stop after approval committed and before the marker was persisted.
  unlinkSync(join(restored, 'approved'))
  cli(restored, 'resume', [...resume, '--reconciled'], { status: 1, input: password() })
  cli(restored, 'start')
  cli(restored, 'resume', [...resume, '--reconciled'], { status: 1, input: changed })
  cli(source, 'start', [], { status: 1 })
  step('source retired. Checking the existing Nginx path')
  installNginx(restored)
  assert.equal((await ready()).setup, false)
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
  cleanup(restored)
  cleanup(source)
  if (dirname(home) === parent && realpathSync(home) === home) rmSync(home, { recursive: true })
}
