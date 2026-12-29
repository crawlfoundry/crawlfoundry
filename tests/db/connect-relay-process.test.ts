// The relay as its own process with a real database: start without a database,
// crash, outage, clean end. It sends nothing to suppliers.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect as dial, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { access, connectCloud, role } from './connect-link-fixture.ts'
import { linkClient, pairing } from '../../packages/core/src/connect-relay/client.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

// The Cloud database always has the same name. Port 5432 leads to the test database here.
async function forward(port: number, name: string) {
  const open = new Set<Socket>()
  const server: Server = createServer((client) => {
    const target = dial(port, '127.0.0.1')
    for (const socket of [client, target]) {
      open.add(socket)
      socket
        .on('error', () => undefined)
        .on('close', () => {
          open.delete(socket)
          client.destroy()
          target.destroy()
        })
    }
    client.once('data', (first) => {
      const text = first.toString('latin1').replace('database\0crawl\0', 'database\0' + name + '\0')
      const packet = Buffer.from(text, 'latin1')
      packet.writeInt32BE(packet.length, 0)
      target.write(packet)
      client.pipe(target)
      target.pipe(client)
    })
  })
  server.listen(5432, '127.0.0.1')
  await once(server, 'listening')
  return async () => {
    const closed = once(server, 'close')
    server.close()
    for (const socket of open) socket.destroy()
    await closed
  }
}

await test('the relay as a process', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const { admin, epoch, fixture } = cloud
  await admin.query(
    `SELECT billing.grant_paid($1,gen_random_uuid(),gen_random_uuid(),$2,10000,billing.now_ms()-1000,11900,1900,0,2,'tax-19','eur-1')`,
    [fixture.org, fixture.owner.subject],
  )
  await admin.query('SELECT billing.set_connect_supply_limit(5000,$1)', ['test'])
  const { port, password, pathname } = new URL(cloud.urls.app)

  const secrets = await mkdtemp(join(tmpdir(), 'cf-relay-'))
  stack.defer(() => rm(secrets, { recursive: true, force: true }))
  const key = identity()
  await writeFile(join(secrets, 'app'), password + '\n', { mode: 0o400 })
  await writeFile(
    join(secrets, 'connect-relay'),
    JSON.stringify({
      cloud: 'https://app.crawlfoundry.com',
      key: exportKey(key.privateKey),
      nextPublicKey: null,
      priceVersion: 2,
      eurPerUsd: '0.9',
      rateValidUntil: '2099-01-01',
      dataforseo: { login: 'test@example.com', password: 'not-real' },
      openrouter: null,
    }),
    { mode: 0o400 },
  )
  // Windows terminates a process outright on child.kill('SIGTERM'). Deliver the
  // event through a test-only pipe there. Linux exercises the native signal.
  const windows = process.platform === 'win32'
  const preload = windows ? ['--import', './tests/db/relay-stop-windows.ts'] : []
  let output = ''
  const start = (mode = 'cloud') => {
    const child = spawn(process.execPath, [...preload, 'apps/server/src/connect-relay-main.ts'], {
      env: {
        PATH: process.env.PATH,
        CF_SECRET_DIR: secrets,
        CF_EPOCH: epoch,
        CF_SERVICE_MODE: mode,
        CF_DB_HOST: '127.0.0.1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text) => {
        output += String(text)
      })
    stack.defer(() => {
      child.kill('SIGKILL')
    })
    return child
  }
  const health = () =>
    fetch('http://127.0.0.1:8360/health', { signal: AbortSignal.timeout(20_000) }).then(
      (r) => r.status,
      () => 0,
    )
  const until = async (status: number, seconds = 60) => {
    for (let i = 0; i < seconds * 4; i++) {
      if ((await health()) === status) return
      await pause(250)
    }
    assert.fail(`No status ${String(status)}: ${output.slice(-1500)}`)
  }
  const ended = async (child: ChildProcess) =>
    child.exitCode ?? ((await once(child, 'exit')) as [number | null])[0]
  const post = async (path: string, body: unknown) => {
    const reply = await fetch('http://127.0.0.1:8360' + path, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    return { status: reply.status, body: (await reply.json()) as unknown }
  }
  const me = { installation: randomUUID(), epoch: randomUUID() },
    own = identity(),
    pinned = [{ publicKey: key.publicKey }]
  let stop = async () => {}
  stack.defer(() => stop())
  let relay!: ChildProcess,
    client!: ReturnType<typeof linkClient>,
    operation = ''

  await suite.test('waits for the database at the start', async () => {
    relay = start()
    await pause(3000)
    assert.equal(relay.exitCode, null)
    assert.equal(await health(), 0)
    stop = await forward(Number(port), pathname.slice(1))
    await until(200)
  })
  await suite.test('pairs and sells', async () => {
    const pair = pairing(post, pinned, { ...me, origin: 'https://seo.example' }, own)
    assert.equal((await pair.open()).state, 'open')
    const app = await role(stack, cloud.urls.app, epoch)
    await app(fixture.owner, 'billing.connect_pair_decide($1,$2,$3,$4,true,5000,NULL,$5)', [
      ...(await access(admin, fixture.org, fixture.owner.subject)),
      pair.id,
      'test',
    ])
    const done = await pair.collect()
    assert.ok(done.state === 'approved')
    client = linkClient(post, pinned, { link: done.id, ...me, key: own })
    const offer = await client.price(['0.01'])
    assert.ok('maximumCents' in offer)
    operation = randomUUID()
    assert.deepEqual(
      await client.open({
        operation,
        product: 'organic',
        supplier: 'dataforseo',
        usd: '0.01',
        maximumCents: offer.maximumCents[0]!,
        priceVersion: offer.priceVersion,
      }),
      { state: 'open' },
    )
  })
  await suite.test('after a crash the new process goes on', async () => {
    relay.kill('SIGKILL')
    await ended(relay)
    relay = start()
    await until(200)
    assert.equal((await client.status()).state, 'active')
    assert.equal((await client.close(operation)).state, 'failed')
    assert.equal(
      (
        await admin.query<{ reserved: number }>(
          'SELECT reserved::int FROM billing.wallet WHERE organization_id=$1',
          [fixture.org],
        )
      ).rows[0]?.reserved,
      0,
    )
  })
  await suite.test('an outage of the database is reported and heals itself', async () => {
    await stop()
    await until(503)
    assert.equal(relay.exitCode, null)
    stop = await forward(Number(port), pathname.slice(1))
    await until(200)
    assert.equal((await client.status()).state, 'active')
  })
  await suite.test('ends cleanly', async () => {
    // A client that never finishes its headers must not hold shutdown open.
    const idle = dial(8360, '127.0.0.1')
    stack.defer(() => {
      idle.destroy()
    })
    await once(idle, 'connect')
    idle.on('error', () => undefined)
    idle.write('GET /health HTTP/1.1\r\n')
    const at = Date.now()
    if (windows) {
      assert.ok(relay.stdin)
      relay.stdin.end('stop')
    } else relay.kill('SIGTERM')
    assert.equal(await ended(relay), 0)
    assert.ok(Date.now() - at < 10_000)
  })
  await suite.test('does not start in a self-hosted installation and reveals nothing', async () => {
    assert.equal(await ended(start('selfhost')), 1)
    assert.ok(
      !output.includes(password) &&
        !output.includes('not-real') &&
        !output.includes(exportKey(key.privateKey)),
    )
  })
})
