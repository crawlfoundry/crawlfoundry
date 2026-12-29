// Run only on an offline, disposable amd64 Linux guest. A deterministic
// loopback Messages endpoint drives a real CLI. No model or account is used.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { ReaderKey } from '@crawlfoundry/contracts/settings'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { WorkPackage } from '@crawlfoundry/contracts/evidence'

const version = '2.1.346'
export const readerClient = 'claude-code'
const endpoint = 'https://localhost:3410/mcp'
const Grant = z.object({
  id: z.uuid(),
  workspace: z.uuid(),
  token: ReaderKey,
  client: z.literal(readerClient),
  resource: z.literal(endpoint),
})
const Input = z.object({
  model: z.string(),
  stream: z.literal(true),
  tools: z.array(z.object({ name: z.string() })),
  messages: z.array(z.object({ content: z.unknown() })),
})
const Result = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  is_error: z.boolean().optional(),
  content: z.unknown(),
})
type Read = {
  name: string
  input: Record<string, string>
  includes: string[]
  excludes: string[]
  denied?: boolean
  before?: () => void
}
function answer(res: ServerResponse, model: string, id: string, item?: Read) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (type: string, props: Record<string, unknown> = {}) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...props }) + '\n\n')
  send('message_start', {
    message: {
      id: 'msg_' + id,
      type: 'message',
      role: 'assistant',
      content: [],
      model,
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: 100,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    },
  })
  send('content_block_start', {
    index: 0,
    content_block: item
      ? { type: 'tool_use', id, name: item.name, input: {} }
      : { type: 'text', text: '' },
  })
  send('content_block_delta', {
    index: 0,
    delta: item
      ? { type: 'input_json_delta', partial_json: JSON.stringify(item.input) }
      : { type: 'text_delta', text: 'Done' },
  })
  send('content_block_stop', { index: 0 })
  send('message_delta', {
    delta: { stop_reason: item ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 10 },
  })
  send('message_stop')
  res.end()
}
function checkResult(body: z.infer<typeof Input>, id: string, item: Read) {
  const results = body.messages
    .flatMap((m) => (Array.isArray(m.content) ? (m.content as unknown[]) : []))
    .map((value) => Result.safeParse(value))
    .filter((r) => r.success && r.data.tool_use_id === id)
  assert.equal(results.length, 1, 'Missing client result')
  const value = results[0]?.data
  assert.ok(value)
  const content = JSON.stringify(value.content)
  assert.ok(Boolean(value.is_error) === Boolean(item.denied), 'Unexpected client decision')
  for (const match of item.includes) assert.ok(content.includes(match), 'Missing authorized evidence')
  for (const match of item.excludes) assert.ok(!content.includes(match), 'Unexpected evidence')
}
type Options = {
  binary: string
  home: string
  ca: string
  sample: AuditSummary
  task: WorkPackage
  grant: (client: string, workspace: string) => string
  revoke: (id: string) => void
  step: (message: string) => void
}
export function checkClientHost(binary: string) {
  assert.equal(process.platform, 'linux')
  assert.ok(process.env.CF_ISOLATED_INSTALL_TEST === 'yes' && isAbsolute(binary))
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (addresses?.some((a) => !a.internal) && !/^(docker0|br-[a-f0-9]{12}|veth[a-f0-9]+)$/.test(name))
      throw new Error('Use an offline guest without an external network interface')
  }
}
export async function readWithClient({ binary, ca, home, sample, task, grant, revoke, step }: Options) {
  checkClientHost(binary)
  const dir = mkdtempSync(join(home, 'reader-'))
  const environment = {
    HOME: dir,
    PATH: process.env.PATH,
    LANG: 'C.UTF-8',
    CLAUDE_CONFIG_DIR: join(dir, '.profile'),
    NODE_EXTRA_CA_CERTS: ca,
    SSL_CERT_FILE: ca,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    ENABLE_TOOL_SEARCH: 'false',
  }
  const checked = spawnSync(binary, ['--version'], {
    env: environment,
    encoding: 'utf8',
    timeout: 120_000,
    cwd: dir,
  })
  assert.equal(checked.status, 0)
  assert.ok(checked.stdout.startsWith(version + ' '), 'Unexpected reader version')
  const issue = (id: string) => {
    const result = Grant.parse(JSON.parse(grant(readerClient, id)))
    assert.equal(result.workspace, id)
    return result
  }
  const a = issue(sample.workspaceId)
  const b = issue(task.workspaceId)
  const file = join(dir, 'servers.json')
  const entry = (token: string) => ({
    type: 'http',
    url: endpoint,
    headers: { Authorization: 'Bearer ' + token, 'X-Crawl-Client': readerClient },
  })
  writeFileSync(
    file,
    JSON.stringify({ mcpServers: { garden: entry(a.token), studio: entry(b.token) } }),
    { mode: 0o600 },
  )
  const garden = 'mcp__garden__',
    studio = 'mcp__studio__'
  const proof = {
    name: studio + 'work_package',
    input: { workspaceId: b.workspace, packageId: task.packageId },
    includes: [task.packageId, b.workspace, 'fixed', 'Local news'],
    excludes: [a.workspace, sample.domain],
  }
  const summary = {
    name: garden + 'audit_summary',
    input: { workspaceId: a.workspace, auditId: sample.auditId },
    includes: [sample.auditId, a.workspace, sample.domain],
    excludes: [b.workspace, task.packageId],
  }
  const denied = {
    name: studio + 'audit_summary',
    input: { workspaceId: b.workspace, auditId: sample.auditId },
    includes: ['not_found'],
    excludes: [sample.auditId, a.workspace, sample.domain],
    denied: true,
  }
  const locked = {
    ...summary,
    denied: true,
    includes: [],
    excludes: [sample.auditId, sample.domain, a.workspace],
    before: () => revoke(a.id),
  }
  async function session(reads: Read[], revoked = false) {
    const prompt = 'Read local fixtures ' + randomUUID()
    const marker = randomBytes(24).toString('hex')
    let index = 0,
      complete = false,
      failure: unknown,
      available = false
    const toolId = () => 'toolu_trial_' + String(index)
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (part: Buffer) => {
        size += part.byteLength
        if (size > 4 * 1024 * 1024) req.destroy()
        else chunks.push(part)
      })
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        if (
          !req.url?.startsWith('/v1/messages') ||
          !raw.includes(prompt) ||
          req.headers['x-api-key'] !== marker ||
          complete ||
          failure
        ) {
          res.writeHead(400).end()
          return
        }
        try {
          if (raw.includes(a.token) || raw.includes(b.token))
            throw new Error('Grant reached the model fixture')
          const body = Input.parse(JSON.parse(raw))
          const offered = body.tools.map((t) => t.name)
          if (index === 0) {
            available = offered.includes(summary.name)
            assert.ok(offered.includes(proof.name), 'Studio was not connected')
            if (!revoked) assert.ok(available, 'Garden was not connected')
            else if (available) reads.push({ ...locked, before: () => {} })
          }
          const prior = reads[index - 1]
          if (prior) checkResult(body, toolId(), prior)
          const next = reads[index++]
          if (next) {
            assert.ok(offered.includes(next.name), 'Missing allowed tool')
            next.before?.()
          } else complete = true
          answer(res, body.model, toolId(), next)
        } catch (error) {
          failure = error
          res.writeHead(400).end()
        }
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      assert.ok(address && typeof address !== 'string')
      const child = spawn(
        binary,
        [
          '-p',
          prompt,
          '--strict-mcp-config',
          '--mcp-config',
          file,
          '--allowedTools',
          summary.name,
          proof.name,
          denied.name,
          '--tools',
          '',
          '--no-session-persistence',
          '--output-format',
          'json',
          '--max-turns',
          '8',
          '--setting-sources',
          '',
        ],
        {
          cwd: dir,
          env: {
            ...environment,
            ANTHROPIC_API_KEY: marker,
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + address.port,
          },
          stdio: 'ignore',
          timeout: 240_000,
        },
      )
      await once(child, 'close')
      const code = child.exitCode
      if (failure)
        throw new Error(
          'Reader check at step ' +
            index +
            ' failed: ' +
            (failure instanceof assert.AssertionError
              ? failure.message.slice(0, 55)
              : 'unexpected response'),
        )
      if (code !== 0 || !complete) throw new Error('Reader did not complete step ' + index)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  }
  step(
    'checking two simultaneous connections with Claude Code ' + version + ' and a local model fixture',
  )
  await session([summary, proof, denied, locked, proof])
  await session([proof], true)
  revoke(b.id)
  step('native client verified both sites, foreign ID denial, revocation and reconnection')
}
