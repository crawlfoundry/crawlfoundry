import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { ConnectEnvelope } from '@crawlfoundry/contracts/connect'
import { policy } from '@crawlfoundry/core'
import { cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { cloudKeywordSource } from '@crawlfoundry/core/dataforseo'
import type { Transport } from '@crawlfoundry/core/providers'
import { openDatabase } from '@crawlfoundry/database'
import { createApp } from '@crawlfoundry/server/app'
import { sessions } from '@crawlfoundry/server/auth'
import { runCloudWorker, runConnectWorker } from '@crawlfoundry/worker/run'
import { secret } from '../../tools/postgres.ts'
import { configuredConnect } from '../../packages/core/src/connect-live.ts'
import { Endpoint, httpsCall, listen } from './metrics-tls.ts'

const db = (role: 'app' | 'worker' | 'auth') =>
  z
    .string()
    .regex(
      new RegExp(
        '^postgresql://cf_' + role + ':[a-f0-9]{64}@127\\.0\\.0\\.1:\\d+/cf_(?:development|successor)$',
      ),
    )
const common = {
  epoch: z.uuid(),
  serviceMode: z.enum(['cloud', 'connect-local', 'connect-cloud']),
  config: z.unknown(),
  target: Endpoint.optional(),
}
const Input = z.discriminatedUnion('role', [
  z.strictObject({
    ...common,
    role: z.literal('app'),
    url: db('app'),
    auth: db('auth'),
    interrupt: z.boolean().optional(),
  }),
  z.strictObject({
    ...common,
    role: z.literal('worker'),
    url: db('worker'),
    target: Endpoint,
    interrupt: z.boolean(),
  }),
])
type Input = z.infer<typeof Input>
const hosts = {
  cloud: 'cloud.example.org',
  'connect-cloud': 'relay.example.org',
  'connect-local': 'site.example.org',
} as const

// Hold the reply after a real TLS round trip, before the process can store
// anything locally. The parent kills this specific fork at that checkpoint.
function transport(target: Endpoint, interrupt: boolean): Transport {
  return async ({ url, method, headers, body }) => {
    const address = new URL(url)
    let action: string
    if (target.host === 'relay.example.org') {
      assert.equal(url, 'https://relay.example.org/api/v1/connect')
      action = ConnectEnvelope.parse(JSON.parse(body ?? '')).request.call.action
    } else {
      assert.equal(target.host, 'supplier.example.org')
      assert.equal(address.origin, 'https://api.dataforseo.com')
      action = address.pathname
    }
    process.send?.({ action })
    const response = await httpsCall(target, address.pathname + address.search, {
      ...(headers && { headers }),
      ...(method && { method }),
      ...(body && { body }),
    })
    assert.equal(response.status, 200)
    const result = await response.text()
    if (interrupt && (action === 'metrics' || action.endsWith('/live'))) {
      process.send?.({ interrupted: true })
      await once(process, 'disconnect')
    }
    return result
  }
}

async function serve(input: Input) {
  await using resources = new AsyncDisposableStack()
  const { epoch, role, url, serviceMode, config, target } = input
  const host = hosts[serviceMode]
  const origin = 'https://' + host
  const database = await openDatabase({ url, role, epoch, policy, serviceMode })
  const send = target && transport(target, input.interrupt === true)
  let stop = () => database.close()
  resources.defer(() => stop())
  assert.equal(
    target?.host,
    serviceMode === 'connect-local'
      ? hosts['connect-cloud']
      : serviceMode === 'connect-cloud' || role === 'worker'
        ? 'supplier.example.org'
        : undefined,
  )
  const connect =
    serviceMode === 'cloud'
      ? undefined
      : configuredConnect(config, z.object({ id: z.uuid() }).parse(config).id, origin, epoch, send)
  if (input.role === 'app') {
    const auth = await sessions(input.auth, origin, secret(), epoch)
    resources.defer(() => auth.close())
    const service = await createApp({
      db: database,
      auth,
      origin,
      events: { listen: false },
      ...(connect ? { connect } : { cloudCard: cloudCard(config, origin, epoch) }),
    })
    resources.defer(() => service.close())
    const app = resources.use(await listen(host, service.app.fetch))
    process.send?.({ ready: true, endpoint: app.endpoint })
  } else {
    assert.ok(send && serviceMode !== 'connect-cloud')
    if (connect) {
      assert.equal(connect.side, 'local')
      stop = await runConnectWorker(database, connect)
    } else {
      stop = await runCloudWorker(database, cloudKeywordSource(config, origin, epoch, send))
    }
    process.send?.({ ready: true })
  }
  await once(process, 'message')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const nonce = z.uuid().parse(process.argv[2])
  process.once('disconnect', () => process.exit(1))
  process.send?.({ nonce, pid: process.pid })
  const input: unknown = (await once(process, 'message'))[0]
  await serve(Input.parse(input))
  process.exit(0)
}

export async function launch(resources: AsyncDisposableStack, input: Input) {
  const nonce = randomUUID()
  const child = fork(new URL(import.meta.url), [nonce], {
    env: {
      SystemRoot: process.env.SystemRoot,
      ProgramFiles: process.env.ProgramFiles,
      PATH: process.env.PATH,
    },
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const signal = AbortSignal.timeout(60000)
  const exited = once(child, 'exit')
  const actions: string[] = []
  const interrupted = Promise.withResolvers<void>()
  child.on('message', (message) => {
    const m = z
      .object({ action: z.string().optional(), interrupted: z.literal(true).optional() })
      .parse(message)
    if (m.action) actions.push(m.action)
    if (m.interrupted) interrupted.resolve()
  })
  const receive = async () =>
    (await Promise.race([once(child, 'message', { signal }), exited]))[0] as unknown
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const timeout = setTimeout(() => child.kill('SIGKILL'), 15000)
    try {
      child.send('stop')
      assert.equal((await exited)[0], 0)
    } finally {
      clearTimeout(timeout)
    }
  }
  resources.defer(stop)
  assert.ok(child.pid && child.pid !== process.pid)
  assert.deepEqual(await receive(), { nonce, pid: child.pid })
  child.send(Input.parse(input))
  const ready = z
    .strictObject({ ready: z.literal(true), endpoint: Endpoint.optional() })
    .parse(await receive())
  return {
    pid: child.pid,
    actions,
    stop,
    endpoint: ready.endpoint,
    async crash() {
      assert.ok(input.interrupt)
      const deadline = AbortSignal.timeout(60000)
      await Promise.race([interrupted.promise, exited, once(deadline, 'abort')])
      assert.ok(!deadline.aborted && child.connected && child.kill('SIGKILL'))
      assert.notEqual((await exited)[0], 0)
    },
  }
}
