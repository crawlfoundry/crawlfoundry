import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { X509Certificate, randomUUID, randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import { Agent, createServer } from 'node:https'
import { test } from 'node:test'
import { connect, rootCertificates, type ConnectionOptions } from 'node:tls'
import { pinnedRequest } from '../../apps/worker/src/gateway/http.ts'
import { verificationPath, PublicHttpsProfile } from '@crawlfoundry/contracts/fetch'
import { publicHttpsGateway } from '@crawlfoundry/worker/gateway'

// Use the release lab's OpenSSL. The temporary key never leaves memory.
await test('pinned HTTPS checks both trust and hostname before sending static requests', async (t) => {
  const generated = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=garden.example',
      '-addext',
      'subjectAltName=DNS:garden.example,DNS:garden.auditfixture',
      '-keyout',
      '-',
      '-out',
      '-',
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  if (generated.status !== 0) throw new Error('OpenSSL could not create the temporary lab certificate')
  const cert = new X509Certificate(generated.stdout).toString()
  const requests: string[] = []
  const file = randomBytes(32).toString('hex')
  let contents = file + '\r\n'
  await using server = createServer({ cert, key: generated.stdout }, (req, res) => {
    requests.push(req.headers.host + (req.url ?? ''))
    assert.equal(req.method, 'GET')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    if (req.headers.host === 'garden.auditfixture')
      assert.equal(
        req.headers['user-agent'],
        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; CrawlFoundry/0.1; +mailto:crawler@garden.auditfixture)',
      )
    assert.equal(req.headers['accept-encoding'], 'identity')
    if (req.url === '/robots.txt' || req.url === verificationPath) {
      assert.equal(req.headers.accept, 'text/plain')
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(req.url === verificationPath ? contents : 'User-agent: *\nAllow: /')
      return
    }
    if (req.url === '/encoded') res.setHeader('Content-Encoding', 'gzip')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    if (req.url === '/large') res.write(Buffer.alloc(524288))
    res.end('<title>Garden</title>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  let trusted = false
  // Keep the original TLS name, trust checks and HTTP Host. Only the ephemeral
  // loopback port and the test's own trust anchor differ from the actual client.
  t.mock.method(Agent.prototype, 'createConnection', (options: ConnectionOptions) => {
    assert.equal(options.host, '127.0.0.1')
    assert.equal(options.port, 443)
    assert.equal(options.rejectUnauthorized, true)
    if (options.servername?.endsWith('.auditfixture')) {
      assert.equal(options.minVersion, 'TLSv1.2')
      assert.deepEqual(options.ca, rootCertificates)
    }
    return connect({ ...options, port: address.port, ca: trusted ? [cert] : [] })
  })
  const send = (host: string, path = '/news') =>
    pinnedRequest(
      new URL('https://' + host + path),
      '127.0.0.1',
      false,
      AbortSignal.timeout(3000),
      host.endsWith('.auditfixture') ? 'crawler@' + host : undefined,
    )
  await assert.rejects(send('garden.example'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
  await assert.rejects(send('garden.auditfixture'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
  trusted = true
  await assert.rejects(send('foreign.example'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
  await assert.rejects(send('foreign.auditfixture'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
  assert.deepEqual(requests, [])
  assert.deepEqual(await send('garden.example'), { status: 200, body: '<title>Garden</title>' })
  assert.deepEqual(await send('garden.auditfixture'), { status: 200, body: '<title>Garden</title>' })
  assert.deepEqual(requests, ['garden.example/news', 'garden.auditfixture/news'])
  await assert.rejects(send('garden.auditfixture', '/large'), { reason: 'oversize' })
  await assert.rejects(send('garden.auditfixture', '/encoded'), { reason: 'unsupported' })
  const profile = PublicHttpsProfile.parse({
    kind: 'public',
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
    origin: 'https://garden.auditfixture',
    expiresAt: Date.now() + 60000,
  })
  const { kind, organizationId, workspaceId, approvalId, origin } = profile
  const ip = '93.184.216.10'
  const gateway = publicHttpsGateway(
    profile,
    {
      approvalId,
      nameserver: '93.184.216.11',
      destinations: [ip],
      own: ['93.184.216.12'],
      contact: 'crawler@garden.auditfixture',
    },
    {
      isolated: () => undefined,
      resolve: () => Promise.resolve([ip]),
      send: (url, _address, policy, signal, contact) =>
        pinnedRequest(url, '127.0.0.1', policy, signal, contact),
    },
  )
  const job = {
    run: randomUUID(),
    origin,
    path: verificationPath,
    verification: createHash('sha256').update(file).digest('hex'),
    binding: { kind, organizationId, workspaceId, approvalId },
  }
  const read = (path = verificationPath as string) =>
    gateway.fetchPage({ ...job, path }, AbortSignal.timeout(6000), () => Promise.resolve(true))
  const before = requests.length
  assert.deepEqual(await read('/'), { ok: false, reason: 'denied' })
  assert.equal(requests.length, before)
  assert.deepEqual(await read(), {
    ok: true,
    path: verificationPath,
    redirects: 0,
    status: 200,
    html: '',
  })
  assert.deepEqual(requests.slice(before), [
    'garden.auditfixture/robots.txt',
    'garden.auditfixture' + verificationPath,
  ])
  contents = file + '   '
  assert.deepEqual(await read(), { ok: false, reason: 'oversize' })
})
