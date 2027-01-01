import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { serve } from '@hono/node-server'
import { PackageId } from '@crawlfoundry/contracts/access'
import { AgentEnvironment, AgentsView, TaskDetail } from '@crawlfoundry/contracts/agents'
import { digest, Fault, getAuditDetails, getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { addInstruction, ProposerIssued } from '@crawlfoundry/core/tasks'
import { listScopes, organizations } from '@crawlfoundry/database'
import { createApp } from '@crawlfoundry/server/app'
import { freePort } from '../../tools/postgres.ts'
import { standard, type TestSystem } from '../setup.ts'
import { agent, task } from './action-agent-fixture.ts'

export async function launchResult(
  env: NodeJS.ProcessEnv,
  exit = 0,
  entry = 'apps/external-agent/src/main.ts',
  watch = false,
) {
  const permissions = entry.endsWith('.mjs') && watch ? ['--permission'] : []
  const proc = spawn(process.execPath, [...permissions, entry, ...(watch ? ['--watch'] : [])], {
    env: { SystemRoot: process.env.SystemRoot, ...env },
    windowsHide: true,
    timeout: Number(env.CF_AGENT_TIMEOUT_MS ?? 5_000) + 20_000,
  })
  let output = ''
  let errors = ''
  proc.stdout.on('data', (data: Buffer) => {
    output += data.toString()
  })
  proc.stderr.on('data', (data: Buffer) => {
    errors += data.toString()
  })
  await once(proc, 'close')
  for (const secret of [env.CF_AGENT_KEY, env.CF_AGENT_MODEL_TOKEN])
    if (secret) assert.ok(!(output + errors).includes(secret))
  assert.equal(proc.exitCode, exit, output + errors)
  return JSON.parse(output) as { status: string; released?: boolean }
}

export async function launch(...args: Parameters<typeof launchResult>) {
  return (await launchResult(...args)).status
}

type Intercept = (request: Request, send: () => Promise<Response>) => Promise<Response>

export async function externalAgentServer(
  t: TestSystem,
  stack: AsyncDisposableStack,
  intercept?: Intercept,
) {
  const { owner } = t.fixture
  const cloud = t.app.serviceMode === 'cloud'
  const port = cloud ? 0 : await freePort()
  const origin = cloud ? 'https://cloud.example' : 'http://127.0.0.1:' + port
  let dispatch: (url: string, init: RequestInit) => Promise<Response> = fetch
  const start = async () => {
    const app = await createApp({
      db: t.app,
      origin,
      auth: {
        login: () => Promise.resolve([]),
        logout: () => Promise.resolve([]),
        renewed: () => [],
        close: () => Promise.resolve(),
        actor: (headers) => {
          const found = [owner, t.fixture.editor, t.fixture.reader].find(
            (user) => digest(user.sessionId) === headers.get('x-crawl-session'),
          )
          if (!found) throw new Fault('unauthorized')
          return Promise.resolve(found)
        },
      },
    })
    const handle = (request: Request) =>
      intercept ? intercept(request, async () => app.app.fetch(request)) : app.app.fetch(request)
    // Cloud requires an HTTPS origin. Keep its requests inside Hono and name the host like a browser.
    if (cloud) {
      dispatch = async (url, init) => {
        const request = new Request(url, init)
        request.headers.set('host', new URL(origin).host)
        return handle(request)
      }
      return () => app.close()
    }
    const remote = serve({
      fetch: handle,
      port,
      hostname: '127.0.0.1',
    })
    await once(remote, 'listening')
    return async () => {
      const closed = once(remote, 'close')
      // Like the real server: a kept connection must not hold up the restart.
      remote.close()
      if ('closeAllConnections' in remote) remote.closeAllConnections()
      await closed
      await app.close()
    }
  }
  let close = await start()
  stack.defer(() => close())
  const restart = async () => {
    await close()
    close = await start()
  }
  return { origin, restart, send: (url: string, init: RequestInit) => dispatch(url, init) }
}

export async function externalAgentLab(
  t: TestSystem,
  stack: AsyncDisposableStack,
  inferencePort: number,
  secret: string,
  model: string,
  intercept?: Intercept,
) {
  const { owner, org: team, a } = t.fixture
  const domain = 'garten.example'
  const { origin, restart, send } = await externalAgentServer(t, stack, intercept)
  const request = (
    path: string,
    access: string,
    body?: object,
    user = owner,
    method = body ? 'POST' : 'GET',
  ) =>
    send(origin + '/api/v1' + path, {
      method,
      headers: {
        origin,
        'X-Crawl-Session': digest(user.sessionId),
        'X-Crawl-Access': access,
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    })
  const api = async (path: string, body?: object, user = owner, site = a) => {
    const [scope] = await t.app.read(user, (tx) => listScopes(tx, site))
    return request('/workspaces/' + site + path, scope?.stamp ?? 'none', body, user)
  }
  const organization = async (path: string, body?: object, method?: string): Promise<unknown> => {
    const info = await t.app.read(owner, (tx) => organizations.info(tx, team))
    assert.ok(info)
    const response = await request(
      '/organizations/' + team + path,
      info.accessRevision,
      body,
      owner,
      method,
    )
    assert.equal(response.status, 200)
    return response.json()
  }
  const lead = {
    ...agent('strategist', 0),
    model: { policy: 'fixed' as const, fixedModel: { provider: 'crawlfoundry' as const, model } },
  }
  const auditWork = async () => {
    const worker = await t.worker()
    try {
      const { operationId } = await startAudit(t.app, owner, a, randomUUID(), standard)
      await processAudit(worker, sampleSource, operationId)
      const { auditId } = await getOperation(t.app, owner, a, operationId)
      assert.ok(auditId)
      const audit = await getAuditDetails(t.app, owner, { workspaceId: a, auditId })
      const tasks = []
      for (const row of audit.pages.flatMap((page) => page.findings).slice(0, 2)) {
        const reply = await api('/work-packages', { auditId, urlId: row.urlId, rule: row.rule })
        assert.equal(reply.status, 200)
        tasks.push(PackageId.parse(((await reply.json()) as { packageId: unknown }).packageId))
      }
      assert.equal(tasks.length, 2)
      return tasks
    } finally {
      await worker.close()
    }
  }
  await organization('/agents', lead)
  const issue = async (client: string) => {
    const response = await api('/proposers', {
      requestId: randomUUID(),
      client,
      domain,
      confirmed: true,
    })
    assert.equal(response.status, 200)
    return ProposerIssued.parse(await response.json())
  }
  const current = async (id: string) => TaskDetail.parse(await (await api('/tasks/' + id)).json())
  const assignment = async (
    id: string,
    agentId: string,
    model: string,
    grantId: string,
    text?: string,
  ) => {
    const { revision, briefVersion } = await current(id)
    const view = AgentsView.parse(await organization('/agents'))
    const selected = view.agents.find((row) => row.agentId === agentId)
    assert.ok(selected)
    return {
      key: randomUUID(),
      revision,
      briefVersion,
      environmentRevision: view.environment.revision,
      agentId: selected.agentId,
      agentRevision: selected.revision,
      model,
      grantId,
      text,
    }
  }
  const work = async (text = 'Shorten the category title.') => {
    const { id } = await task(t, a)
    await addInstruction(t.app, owner, a, id, { key: randomUUID(), text })
    return id
  }
  const environment = async (kind: 'own_server' | 'own_computer', revision: number) =>
    AgentEnvironment.parse(await organization('/agent-environment', { kind, revision }, 'PUT'))
  const config = (grant: Awaited<ReturnType<typeof issue>>, location: string) => ({
    CF_AGENT_CONSENT: 'self-hosted-inference-and-proposals',
    CF_AGENT_CLIENT: grant.client,
    CF_AGENT_MCP: grant.resource,
    CF_AGENT_KEY: grant.token,
    CF_AGENT_WORKSPACE: a,
    CF_AGENT_DOMAIN: domain,
    CF_AGENT_ENVIRONMENT: location,
    CF_AGENT_ID: lead.agentId,
    CF_AGENT_MODEL_URL: 'http://127.0.0.1:' + inferencePort + '/v1/chat/completions',
    CF_AGENT_MODEL_TOKEN: secret,
    CF_AGENT_MODEL: model,
  })

  return {
    domain,
    issue,
    work,
    environment,
    config,
    restart,
    lead,
    api,
    auditWork,
    current,
    assignment,
    origin,
    dispatch: send,
  }
}
