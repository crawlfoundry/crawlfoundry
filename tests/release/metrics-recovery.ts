import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import type { Client } from 'pg'
import { Challenge, Consent } from '@crawlfoundry/contracts/connect'
import { secret } from '../../tools/postgres.ts'
import { expectProblem } from '../client.ts'
import { expireLease, simulatedSupplier } from '../cloud-metrics.ts'
import { installation } from '../connect-installation.ts'
import { connectSettings } from '../connect-profile.ts'
import { metricsSession, purchase } from '../metrics-session.ts'
import { launch, launchInside } from './metrics-process.ts'
import { httpsCall, listen, type Endpoint } from './metrics-tls.ts'

export async function supplier(account: { login: string; password: string }, requests: string[]) {
  let recorded = false
  const send = simulatedSupplier(requests, () => {
    recorded = true
  })
  const expected = 'Basic ' + Buffer.from(account.login + ':' + account.password).toString('base64')
  const server = await listen('supplier.example.org', async (request) => {
    if (request.headers.get('authorization') !== expected) return new Response(null, { status: 401 })
    const body = await request.text()
    const reply = await send({ url: request.url, ...(body && { body }) })
    return new Response(reply, { headers: { 'content-type': 'application/json' } })
  })
  return { ...server, recorded: () => recorded }
}

export async function login(
  endpoint: Endpoint | undefined,
  fixture: { org: string; a: string },
  password: string,
  checkEditor = true,
) {
  assert.ok(endpoint)
  await assert.rejects(httpsCall({ ...endpoint, cert: '' }, '/health'), {
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  })
  await assert.rejects(httpsCall({ ...endpoint, host: 'supplier.example.org' }, '/health'), {
    code: 'ERR_TLS_CERT_ALTNAME_INVALID',
  })
  assert.equal((await httpsCall(endpoint, '/health')).status, 204)
  const session = (role: 'owner' | 'editor') =>
    metricsSession(
      (path, init) => httpsCall(endpoint, '/api/v1/' + path, init),
      fixture,
      'https://' + endpoint.host,
      password,
      role,
    )
  if (checkEditor && endpoint.host !== 'cloud.example.org') {
    const member = await session('editor')
    await expectProblem(await member.command({ action: 'overview' }), 403)
  }
  return session('owner')
}

export async function settled(db: Client, id: string, expected: string, generation: number) {
  const limit = AbortSignal.timeout(45000)
  for (;;) {
    const { rows } = await db.query(
      'SELECT state,generation FROM jobs.keyword_order WHERE id=$1 AND settled_at IS NOT NULL',
      [id],
    )
    if (rows.length) {
      assert.deepEqual(rows, [{ state: expected, generation }])
      return
    }
    await delay(100, undefined, { signal: limit })
  }
}

type Installation = Pick<Awaited<ReturnType<typeof installation>>, 'epoch' | 'urls' | 'fixture'>
export type Session = Awaited<ReturnType<typeof metricsSession>>

// Without separate processes only a worker that is killed on purpose gets its own.
export async function connectApps(resources: AsyncDisposableStack, separate = true) {
  const start: typeof launch = (stack, input) =>
    separate || input.interrupt ? launch(stack, input) : launchInside(stack, input)
  const password = secret()
  const payerPassword = secret()
  const site = await installation(resources, 'connect-local', password)
  const cloud = await installation(resources, 'connect-cloud', payerPassword)
  const { org } = site.fixture
  for (const { sql, fixture } of [site, cloud])
    await sql.query('UPDATE app.installation SET operator_id=$1', [fixture.owner.subject])
  const config = connectSettings(cloud.fixture.org)
  const relay = { ...config.relay, epoch: cloud.epoch }
  const client = { ...config.client, epoch: site.epoch, organizationId: org }
  const requests: string[] = []
  const provider = resources.use(await supplier(relay.account, requests))
  function remoteApp(target: Installation, interrupt = false) {
    return start(resources, {
      role: 'app',
      serviceMode: 'connect-cloud',
      interrupt,
      epoch: target.epoch,
      config: { ...relay, epoch: target.epoch },
      url: target.urls.app,
      auth: target.urls.auth,
      target: provider.endpoint,
    })
  }
  async function localApp(
    remote: Awaited<ReturnType<typeof launch>>,
    target: Installation = site,
    credential = password,
    fresh = false,
  ) {
    assert.ok(remote.endpoint)
    const { id, privateKey } = fresh ? connectSettings().client : client
    const common = {
      serviceMode: 'connect-local',
      epoch: target.epoch,
      config: { ...client, epoch: target.epoch, id, privateKey },
      target: remote.endpoint,
    } as const
    const local = await start(resources, {
      ...common,
      role: 'app',
      url: target.urls.app,
      auth: target.urls.auth,
    })
    const operator = await login(local.endpoint, target.fixture, credential, target.epoch === site.epoch)
    const worker = (interrupt: boolean) =>
      start(resources, { ...common, role: 'worker', url: target.urls.worker, interrupt })
    return { local, remote, operator, worker }
  }
  async function apps(interruptRelay = false) {
    return localApp(await remoteApp(cloud, interruptRelay))
  }
  return { site, cloud, requests, provider, relay, password, payerPassword, remoteApp, localApp, apps }
}

export type Running = { operator: Session; worker: (interrupt: boolean) => ReturnType<typeof launch> }

export async function pair(buyer: Session, operator: Session, epoch: string) {
  const challenge = Challenge.parse(await operator.manage({ action: 'begin' }))
  const terms = Consent.parse({ ...challenge, dailyLimit: 7 })
  assert.equal(terms.installation, epoch)
  assert.deepEqual(await buyer.manage({ action: 'approve', terms, confirmed: true }), terms)
  assert.deepEqual(await operator.manage({ action: 'activate', terms, confirmed: true }), terms)
  await operator.manage({ action: 'allocate', id: terms.id, dailyLimit: 5, confirmed: true })
  return terms.id
}

export async function interruptedOrder(running: Running, phrase: string) {
  const order = await purchase(running.operator, phrase, 'connect')
  const first = await running.worker(true)
  await first.crash()
  assert.deepEqual(first.actions, ['metrics'])
  assert.equal((await order.replay()).state, 'acceptance_unknown')
  return { order, first }
}

export async function recoverOrder(running: Running, sql: Client, id: string) {
  await expireLease(sql, id)
  const next = await running.worker(false)
  await settled(sql, id, 'completed', 2)
  await next.stop()
  assert.deepEqual(next.actions, ['status'])
  return next
}
