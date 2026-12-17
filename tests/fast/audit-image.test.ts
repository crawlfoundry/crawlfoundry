import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { test } from 'node:test'
import { AuditImageInput, auditImagePath, imagePreviewLimit } from '@crawlfoundry/contracts/audit-image'
import {
  FetchJob,
  Fetched,
  HttpsBinding,
  ImageRequestPath,
  PublicHttpsBinding,
  imagePreviewBytes,
  sniffImage,
} from '@crawlfoundry/contracts/fetch'
import { imagePreviewGuard } from '@crawlfoundry/core/audit-image'
import { readResponse, siteGateway } from '@crawlfoundry/worker/gateway'

// Fictitious site, in-memory responses only. No listener, DNS or outbound connection.
const domain = 'orchard.auditfixture'
const origin = 'https://' + domain
const ip = '93.184.216.30'
const own = ['93.184.216.31']
const contact = 'crawler@operator.auditfixture'
const binding = PublicHttpsBinding.parse({
  ...HttpsBinding.parse({
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
  }),
  kind: 'public',
})
const job = { run: randomUUID(), origin, path: '/bilder/apfel.png', binding, resource: 'image' } as const
const allow = () => Promise.resolve(true)
const isolated = () => undefined
const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(64, 7)])

function message(
  type: string,
  body: string | Buffer,
  fields: Record<string, string[]> = {},
  status = 200,
) {
  const response = new IncomingMessage(new Socket())
  response.statusCode = status
  const headers = { 'content-type': [type], ...fields }
  Object.defineProperties(response, {
    headersDistinct: { value: headers },
    headers: {
      value: Object.fromEntries(Object.entries(headers).map(([name, values]) => [name, values[0]])),
    },
  })
  response.complete = true
  response.push(typeof body === 'string' ? Buffer.from(body) : body)
  response.push(null)
  return response
}

await test('a preview names a stored image by position and never by address', () => {
  const ref = { workspaceId: randomUUID(), auditId: randomUUID(), urlId: randomUUID(), index: '2' }
  assert.equal(AuditImageInput.parse(ref).index, 2)
  for (const bad of [
    { ...ref, url: origin + '/x.png' },
    { ...ref, index: '-1' },
    { ...ref, index: '150' },
    { ...ref, workspaceId: 'x' },
  ])
    assert.equal(AuditImageInput.safeParse(bad).success, false)
  assert.match(
    auditImagePath(AuditImageInput.parse(ref)),
    /^\/api\/v1\/workspaces\/[0-9a-f-]{36}\/audits\//,
  )
  // Raster images only. SVG can carry script and is refused.
  assert.ok(ImageRequestPath.safeParse('/bilder/apfel.webp').success)
  for (const path of ['/logo.svg', '/a.ico', '/doc.pdf', '/page', '/private/a.png'])
    assert.equal(ImageRequestPath.safeParse(path).success, false, path)
  // Only a public site crawl binding may request an image.
  assert.ok(FetchJob.safeParse(job).success)
  assert.equal(FetchJob.safeParse({ ...job, binding: undefined }).success, false)
  assert.equal(FetchJob.safeParse({ ...job, path: '/logo.svg' }).success, false)
  assert.equal(FetchJob.safeParse({ ...job, origin: 'https://10.0.0.1' }).success, false)
})

await test('only a proven raster image within the size limit passes', async () => {
  assert.equal(sniffImage(png), 'image/png')
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), undefined)
  const reply = await readResponse(message('image/png', png), false, 'image')
  assert.equal(reply.image?.type, 'image/png')
  assert.deepEqual(reply.image?.data, png)
  const refused: [string, string | Buffer, Record<string, string[]>][] = [
    ['text/html', '<html></html>', {}],
    ['image/svg+xml', '<svg/>', {}],
    // The declared type must match the leading bytes.
    ['image/png', '<html><script>alert(1)</script></html>', {}],
    ['image/jpeg', png, {}],
    ['image/png', png, { 'content-encoding': ['gzip'] }],
  ]
  for (const [type, body, fields] of refused)
    await assert.rejects(readResponse(message(type, body, fields), false, 'image'), {
      message: 'unsupported',
    })
  // The size limit applies to a declared length and to the bytes received.
  await assert.rejects(
    readResponse(
      message('image/png', png, { 'content-length': [String(imagePreviewBytes + 1)] }),
      false,
      'image',
    ),
    { message: 'oversize' },
  )
  const large = Buffer.concat([png, Buffer.alloc(imagePreviewBytes)])
  await assert.rejects(readResponse(message('image/png', large), false, 'image'), {
    message: 'oversize',
  })
})

await test('the crawler fetch service refuses private targets and passes an image in memory', async () => {
  const never = () => assert.fail('Unexpected outbound request')
  for (const answers of [['10.0.0.1'], ['169.254.169.254'], [ip, '127.0.0.1']]) {
    const service = siteGateway(
      { contact, own },
      { isolated, resolve: () => Promise.resolve(answers), send: never, explain: () => {} },
    )
    assert.deepEqual(await service.fetchPage(job, AbortSignal.timeout(5000), allow), {
      ok: false,
      reason: 'dns',
    })
  }
  const seen: { path: string; address: string; contact?: string | undefined }[] = []
  const service = siteGateway(
    { contact, own },
    {
      isolated,
      resolve: () => Promise.resolve([ip]),
      send: (target, address, policy, _signal, from, resource) => {
        seen.push({ path: target.pathname, address, contact: from })
        if (policy)
          return readResponse(message('text/plain', 'User-agent: *\nDisallow: /intern/'), policy)
        if (target.pathname === '/alt.png')
          return Promise.resolve({ status: 301, location: '/bilder/apfel.png', body: '' })
        if (target.pathname === '/seite.png')
          return readResponse(message('text/html', '<html></html>'), false, resource)
        return readResponse(message('image/png', png), false, resource)
      },
    },
  )
  const reply = Fetched.parse(await service.fetchPage(job, AbortSignal.timeout(5000), allow))
  assert.ok(reply.ok && reply.image)
  assert.equal(reply.image.type, 'image/png')
  assert.deepEqual(Buffer.from(reply.image.data, 'base64'), png)
  // Pinned to the validated address, with the crawler's user agent contact.
  assert.ok(seen.every((call) => call.address === ip && call.contact === contact))
  // A same-origin redirect is followed. robots.txt and non-images are refused.
  const moved = await service.fetchPage({ ...job, path: '/alt.png' }, AbortSignal.timeout(5000), allow)
  assert.ok(moved.ok && moved.image && moved.redirects === 1)
  assert.deepEqual(
    await service.fetchPage({ ...job, path: '/intern/a.png' }, AbortSignal.timeout(5000), allow),
    { ok: false, reason: 'robots' },
  )
  assert.deepEqual(
    await service.fetchPage({ ...job, path: '/seite.png' }, AbortSignal.timeout(5000), allow),
    { ok: false, reason: 'unsupported' },
  )
  // A revoked permission stops before the request.
  assert.deepEqual(
    await service.fetchPage({ ...job, path: '/b.png' }, AbortSignal.timeout(5000), () =>
      Promise.resolve(false),
    ),
    { ok: false, reason: 'denied' },
  )
})

await test('previews are limited per workspace and minute and in parallel', () => {
  let time = 0
  const admit = imagePreviewGuard(() => time)
  const a = randomUUID()
  const held = Array.from({ length: imagePreviewLimit.parallel }, () => admit(a))
  assert.throws(() => admit(a), { message: 'limit_reached' })
  // Another workspace keeps its own budget.
  admit(randomUUID())()
  for (const release of held) release()
  for (let n = imagePreviewLimit.parallel; n < imagePreviewLimit.perMinute; n++) admit(a)()
  assert.throws(() => admit(a), { message: 'limit_reached' })
  time += 60_000
  admit(a)()
})

await test('the preview path stores nothing: no file, cache, object store or database write', async () => {
  for (const file of ['packages/core/src/audit-image.ts', 'apps/server/src/routes/audit-image.ts']) {
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(
      source,
      /node:fs|writeFile|createWriteStream|connectCache|\.put\(|\.insert\(|\.update\(|workspaceCommand/,
      file,
    )
    assert.match(source, /workspaceQuery|auditImagePreview/, file)
  }
  const route = await readFile('apps/server/src/routes/audit-image.ts', 'utf8')
  assert.match(route, /respondImage\(c, type, bytes, imagePreviewMaxAge\)/)
  const adapter = await readFile('apps/server/src/transport.ts', 'utf8')
  assert.match(adapter, /'Cache-Control': `private, max-age=/)
  assert.match(adapter, /'X-Content-Type-Options': 'nosniff'/)
  assert.match(adapter, /'Content-Security-Policy': "default-src 'none'/)
})
