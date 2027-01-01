import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { z } from 'zod'
import { planEndpoints, planError, planJson, type PlanHttp } from './chatgpt-plan.ts'

export const directScope = 'chatgpt.tokens.use.direct'
export const dynamicClient = 'dynamic_agent_client'
const random = () => randomBytes(32).toString('base64url')
export const challenge = (value: string) => createHash('sha256').update(value).digest('base64url')
export const clientName = z.string().regex(/^[A-Za-z0-9._:-]{1,256}$/)
export const Login = z.strictObject({
  verifier: z.string(),
  nonce: z.string(),
  redirect: z.string(),
})
export const Tokens = z.strictObject({
  access: z.string().min(1),
  refresh: z.string().min(1),
  subject: z.string().min(1),
  scope: z.string(),
})
export type Tokens = z.infer<typeof Tokens>
const Returned = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  token_type: z.string().regex(/^bearer$/i),
  expires_in: z.int().positive().max(31_536_000),
  client_id: clientName.optional(),
  id_token: z.string().optional(),
  scope: z.string().optional(),
})

export function newLogin(redirect: string) {
  return { state: random(), login: { redirect, verifier: random(), nonce: random() } }
}

export function authorization(
  http: PlanHttp,
  host: string,
  client: string,
  { state, login }: ReturnType<typeof newLogin>,
) {
  const url = new URL((http.endpoints ?? planEndpoints).authorize)
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: client,
    redirect_uri: login.redirect,
    state,
    nonce: login.nonce,
    scope: 'openid offline_access ' + directScope,
    code_challenge_method: 'S256',
    code_challenge: challenge(login.verifier),
    host_id: host,
    client_name: 'Crawl Foundry',
  }).toString()
  return url.href
}

async function identity(http: PlanHttp, jwt: string, client: string, nonce?: string) {
  const [header, payload, signature, ...rest] = jwt.split('.')
  if (!header || !payload || !signature || rest.length) return null
  const decode = (part: string): unknown => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
  const { kid } = z.object({ alg: z.literal('RS256'), kid: z.string().min(1) }).parse(decode(header))
  const endpoints = http.endpoints ?? planEndpoints
  const res = await (http.send ?? fetch)(endpoints.keys, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  if (!res.ok) return null
  const { keys } = z
    .object({ keys: z.array(z.object({ kid: z.string() }).passthrough()) })
    .parse(await planJson(res))
  const key = z
    .object({
      kty: z.literal('RSA'),
      n: z.string(),
      e: z.string(),
      use: z.literal('sig').optional(),
      alg: z.literal('RS256').optional(),
    })
    .parse(keys.find((entry) => entry.kid === kid))
  const publicKey = createPublicKey({ format: 'jwk', key: { kty: key.kty, n: key.n, e: key.e } })
  if (
    !verify(
      'RSA-SHA256',
      Buffer.from(header + '.' + payload),
      publicKey,
      Buffer.from(signature, 'base64url'),
    )
  )
    return null
  const now = Math.floor(Date.now() / 1000)
  const claims = z
    .object({
      sub: z.string().min(1),
      iss: z.literal(endpoints.issuer),
      aud: z.literal(client),
      nonce: z.string().optional(),
      exp: z.int().gt(now),
      iat: z.int().max(now + 60),
      nbf: z
        .int()
        .max(now + 60)
        .optional(),
    })
    .parse(decode(payload))
  return nonce && claims.nonce !== nonce ? null : claims.sub
}

function post(http: PlanHttp, endpoint: 'revoke' | 'token', values: Record<string, string>) {
  return (http.send ?? fetch)((http.endpoints ?? planEndpoints)[endpoint], {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values).toString(),
  })
}

export async function revoke(http: PlanHttp, client: string, refresh: string) {
  try {
    const response = await post(http, 'revoke', {
      client_id: client,
      token: refresh,
      token_type_hint: 'refresh_token',
    })
    await response.body?.cancel()
    return response.ok
  } catch {
    return false
  }
}

type Exchange = { login: z.infer<typeof Login>; code: string } | { previous: Tokens }

export async function exchange(http: PlanHttp, client: string, host: string, input: Exchange) {
  const fields: Record<string, string> =
    'previous' in input
      ? { grant_type: 'refresh_token', refresh_token: input.previous.refresh }
      : {
          grant_type: 'authorization_code',
          code: input.code,
          code_verifier: input.login.verifier,
          redirect_uri: input.login.redirect,
        }
  const rejected = (reason: 'scope' | 'reconnect' | 'ineligible' | 'quota' | 'unavailable') => ({
    ok: false as const,
    reason,
  })
  try {
    const send = () => post(http, 'token', { client_id: client, host_id: host, ...fields })
    let response = await send()
    if (response.status === 503) {
      const first = await planError(response)
      if (first === 'unavailable') response = await send()
      else return rejected(first === 'invalid' || first === 'limit' ? 'reconnect' : first)
    }
    if (!response.ok) {
      const reason = await planError(response)
      return rejected(reason === 'invalid' || reason === 'limit' ? 'reconnect' : reason)
    }
    const result = Returned.parse(await planJson(response))
    const registered = result.client_id ?? client
    const previous = 'previous' in input ? input.previous : undefined
    const scope = result.scope ?? previous?.scope
    const subject = result.id_token
      ? await identity(
          http,
          result.id_token,
          registered,
          'login' in input ? input.login.nonce : undefined,
        ).catch(() => null)
      : previous?.subject
    if (
      !subject ||
      (previous && previous.subject !== subject) ||
      registered === dynamicClient ||
      (client !== dynamicClient && client !== registered) ||
      !scope?.split(/\s+/).includes(directScope)
    ) {
      await revoke(http, registered, result.refresh_token)
      return rejected(!scope?.split(/\s+/).includes(directScope) ? 'scope' : 'reconnect')
    }
    const tokens = Tokens.parse({
      subject,
      scope,
      access: result.access_token,
      refresh: result.refresh_token,
    })
    return {
      ok: true as const,
      tokens,
      client: registered,
      expiresAt: Date.now() + result.expires_in * 1000,
    }
  } catch {
    return rejected('unavailable')
  }
}
