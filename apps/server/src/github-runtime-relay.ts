import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  timingSafeEqual,
  type KeyObject,
} from 'node:crypto'
import { z } from 'zod'
import { digest, Fault } from '@crawlfoundry/core'
import { analyze } from '@crawlfoundry/core/worker'
import {
  boundedBytes,
  challengeHeader,
  edgeHeader,
  evidenceHeader,
  HttpsOrigin,
  pinnedHttps,
  type Exchange,
} from './github-runtime-http.ts'
import {
  authentic,
  Binding,
  bindings,
  Challenge,
  endpoint,
  evidencePrefix,
  maxBytes,
  PublicKey,
  target,
  timeout,
  Token,
} from './github-runtime-site.ts'

// Independently hosted. Never mount this handler in the application or pass
// the relay or hosting keys to the GitHub App, a site build, or an agent.
const Config = z.strictObject({
  origin: HttpsOrigin,
  token: Token,
  privateKey: z.string().max(512),
  repositories: z
    .array(Binding.extend({ edgePublicKey: PublicKey }))
    .min(1)
    .max(100),
})
type EdgePage = Pick<Challenge['deployment'], 'head' | 'deploymentId'> & {
  purpose: Challenge['purpose']
  url: string
  body: Uint8Array
  nonce: string
}
function edgePayload(page: EdgePage) {
  return JSON.stringify([
    'crawl-foundry/deployment/v1',
    page.nonce,
    page.purpose,
    page.url,
    page.head,
    page.deploymentId,
    createHash('sha256').update(page.body).digest('hex'),
  ])
}

// For the trusted hosting layer only. Only the nonce is request-derived.
// The URL, environment and deployment identity must come from the serving edge.
export function signDeploymentPage(key: KeyObject, page: EdgePage) {
  if (
    key.type !== 'private' ||
    key.asymmetricKeyType !== 'ed25519' ||
    !z.uuid().safeParse(page.nonce).success
  )
    throw new Fault('unavailable')
  return sign(null, Buffer.from(edgePayload(page)), key).toString('base64url')
}

async function observe(
  challenge: Challenge,
  origin: string,
  key: KeyObject,
  send: Exchange,
  signal: AbortSignal,
) {
  const pages = []
  let remaining = 8_388_608
  for (const path of challenge.paths) {
    signal.throwIfAborted()
    const url = origin + path
    const limit = Math.min(1_048_576, remaining)
    if (!limit) throw new Fault('unavailable')
    const request = new Request(url, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: { accept: 'text/html', 'cache-control': 'no-cache', [challengeHeader]: challenge.nonce },
    })
    const response = await send(request, limit)
    if (
      response.status !== 200 ||
      response.redirected ||
      response.headers.has('refresh') ||
      !/^text\/html(?:;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '')
    ) {
      await response.body?.cancel()
      throw new Fault('unavailable')
    }
    const body = await boundedBytes(response, limit)
    remaining -= body.length
    request.signal.throwIfAborted()
    const payload = edgePayload({
      ...challenge.deployment,
      purpose: challenge.purpose,
      url,
      body,
      nonce: challenge.nonce,
    })
    if (!authentic(key, payload, response.headers.get(edgeHeader))) throw new Fault('unavailable')
    const html = new TextDecoder('utf-8', { fatal: true }).decode(body)
    const { signals, facts } = analyze(html, origin, path)
    if (facts.technical?.refresh || facts.titles > 1 || facts.descriptions > 1 || facts.headings > 1)
      throw new Fault('unavailable')
    const { title, description, h1 } = signals
    pages.push({
      path,
      bodyHash: createHash('sha256').update(body).digest('hex'),
      title,
      description,
      h1,
    })
  }
  return pages
}

function configuration(input: unknown) {
  try {
    const { origin, token, privateKey, repositories } = Config.parse(input)
    const key = createPrivateKey(privateKey)
    if (key.asymmetricKeyType !== 'ed25519') throw new Fault('unavailable')
    const publicKey = createPublicKey(key)
    if (
      repositories.some(
        (row) => row.edgePublicKey.equals(publicKey) || row.connection.access !== 'merge',
      )
    )
      throw new Fault('unavailable')
    return {
      origin,
      key,
      authorization: Buffer.from('Bearer ' + token),
      lookup: bindings(repositories, [origin]),
    }
  } catch {
    throw new Error('Invalid deployment relay configuration')
  }
}

export function createDeploymentRelay(input: unknown, send: Exchange = pinnedHttps) {
  const { origin, key, authorization, lookup } = configuration(input)
  return async (request: Request): Promise<Response> => {
    try {
      const credential = Buffer.from(request.headers.get('authorization') ?? '')
      if (
        request.method !== 'POST' ||
        request.url !== origin + endpoint ||
        request.headers.get('content-type') !== 'application/json' ||
        request.headers.has('content-encoding') ||
        credential.length !== authorization.length ||
        !timingSafeEqual(credential, authorization)
      )
        throw new Fault('forbidden')
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeout)])
      const text = new TextDecoder('utf-8', { fatal: true }).decode(
        await boundedBytes(request, maxBytes),
      )
      const challenge = Challenge.parse(JSON.parse(text))
      const row = lookup(challenge.connection)
      const start = Date.now()
      if (Math.abs(challenge.requestedAt - start) > 5000) throw new Fault('forbidden')
      const pages = await observe(challenge, target(row, challenge), row.edgePublicKey, send, signal)
      signal.throwIfAborted()
      const observedAt = Date.now()
      if (observedAt < start || observedAt - start > timeout) throw new Fault('unavailable')
      const body = JSON.stringify({ requestHash: digest(text), observedAt, pages })
      const signature = sign(null, Buffer.from(evidencePrefix + body), key).toString('base64url')
      return new Response(body, {
        headers: {
          'cache-control': 'no-store',
          'content-type': 'application/json',
          [evidenceHeader]: signature,
        },
      })
    } catch {
      return new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } })
    }
  }
}
