import { createPublicKey, randomUUID, verify, type KeyObject } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { Instruction } from '@crawlfoundry/contracts/agents'
import { localLink, PagePath } from '@crawlfoundry/contracts/fetch'
import { RepositoryConnection } from '@crawlfoundry/contracts/repository'
import { digest, Fault } from '@crawlfoundry/core'
import type { RepositoryIntegration } from '@crawlfoundry/core/repository'
import { boundedBytes, evidenceHeader, HttpsOrigin, type Exchange } from './github-runtime-http.ts'

export const Binding = z.strictObject({
  connection: RepositoryConnection.omit({ revision: true }),
  previewOrigin: HttpsOrigin.optional(),
  productionOrigin: HttpsOrigin.optional(),
})
type Binding = z.output<typeof Binding>
export const Token = z.string().regex(/^[0-9a-f]{64}$/)
export const PublicKey = z
  .string()
  .max(512)
  .startsWith('-----BEGIN PUBLIC KEY-----')
  .transform((pem) => {
    const key = createPublicKey(pem)
    if (key.asymmetricKeyType !== 'ed25519') throw new Fault('unavailable')
    return key
  })
export const Relay = z.strictObject({ origin: HttpsOrigin, token: Token, publicKey: PublicKey })
export const endpoint = '/v1/check-deployment'
export const maxBytes = 65_536
export const timeout = 30_000
export const evidencePrefix = 'crawl-foundry/site-evidence/v1\n'

export function bindings<T extends Binding>(rows: T[], reserved: string[]) {
  const byWorkspace = new Map<string, T>()
  const installations = new Map<number, string>()
  const origins = new Set([...reserved, 'https://github.com', 'https://api.github.com'])
  if (origins.size !== reserved.length + 2) throw new Fault('unavailable')
  for (const row of rows) {
    const { workspaceId, access, installationId, organizationId } = row.connection
    if (installations.has(installationId) && installations.get(installationId) !== organizationId)
      throw new Fault('unavailable')
    installations.set(installationId, organizationId)
    if (byWorkspace.has(workspaceId)) throw new Fault('unavailable')
    for (const origin of [row.previewOrigin, row.productionOrigin]) {
      if (!origin) {
        if (access === 'merge') throw new Fault('unavailable')
        continue
      }
      if (origins.has(origin)) throw new Fault('unavailable')
      origins.add(origin)
    }
    byWorkspace.set(workspaceId, row)
  }
  return (input: unknown) => {
    const parsed = RepositoryConnection.safeParse(input)
    if (!parsed.success) throw new Fault('forbidden')
    const row = byWorkspace.get(parsed.data.workspaceId)
    if (!row || !isDeepStrictEqual(parsed.data, { ...row.connection, revision: parsed.data.revision }))
      throw new Fault('forbidden')
    return row
  }
}

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const path = PagePath.refine(
  (value) =>
    localLink(value, 'https://origin.example', '/') === value &&
    !/\/\.|\/\//.test(decodeURIComponent(value)),
)
export const Challenge = z.strictObject({
  nonce: z.uuid(),
  requestedAt: z.int().positive(),
  purpose: z.enum(['preview', 'production']),
  connection: RepositoryConnection,
  packageId: z.uuid(),
  proposalId: z.uuid(),
  deployment: z.strictObject({
    head: z.string().regex(/^(?!0{40}$)[a-f0-9]{40}$/),
    deploymentId: z.int().positive(),
    url: z.string().max(300),
  }),
  paths: z
    .array(path)
    .min(1)
    .max(50)
    .refine((items) => new Set(items).size === items.length),
})
export type Challenge = z.output<typeof Challenge>
const Evidence = z.strictObject({
  requestHash: hash,
  observedAt: z.int().positive(),
  pages: z
    .array(
      z.strictObject({
        path,
        bodyHash: hash,
        title: hash.optional(),
        description: hash.optional(),
        h1: hash.optional(),
      }),
    )
    .min(1)
    .max(50),
})

export function target(row: Binding, challenge: Challenge) {
  const origin = challenge.purpose === 'preview' ? row.previewOrigin : row.productionOrigin
  const { url } = challenge.deployment
  if (!origin || row.connection.access !== 'merge' || (url !== origin && url !== origin + '/'))
    throw new Fault('forbidden')
  return origin
}

export function authentic(key: KeyObject, payload: string, signature: string | null) {
  if (!signature || !/^[a-zA-Z0-9_-]{86}$/.test(signature)) return false
  const bytes = Buffer.from(signature, 'base64url')
  return bytes.toString('base64url') === signature && verify(null, Buffer.from(payload), key, bytes)
}

export function fingerprint(text?: string) {
  const value = text?.normalize('NFC').trim().replace(/\s+/gu, ' ')
  return value && digest(value)
}

export function siteCheck(
  lookup: ReturnType<typeof bindings>,
  relay: z.output<typeof Relay> | undefined,
  send: Exchange,
): RepositoryIntegration['checkSite'] {
  return async ({ purpose, connection, domain, packageId, proposalId, instruction, deployment }) => {
    try {
      const row = lookup(connection)
      const { productionOrigin } = row
      if (!relay || !deployment || productionOrigin !== 'https://' + domain) return false
      const { pages } = Instruction.parse(instruction)
      const paths = pages.map(({ url }) => {
        const path = localLink(url, productionOrigin, '/')
        return path && (url === path || url === productionOrigin + path) ? path : undefined
      })
      const expected = pages.map(({ before, after }) => ({
        old: fingerprint(before),
        next: fingerprint(after),
      }))
      if (expected.some(({ old, next }) => !next || old === next)) return false
      const challenge = Challenge.parse({
        nonce: randomUUID(),
        requestedAt: Date.now(),
        purpose,
        connection,
        packageId,
        proposalId,
        deployment,
        paths,
      })
      target(row, challenge)
      const body = JSON.stringify(challenge)
      if (Buffer.byteLength(body) > maxBytes) return false
      const request = new Request(relay.origin + endpoint, {
        method: 'POST',
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
        headers: { authorization: 'Bearer ' + relay.token, 'content-type': 'application/json' },
      })
      const reply = await send(request, maxBytes)
      if (
        reply.status !== 200 ||
        reply.redirected ||
        reply.headers.get('content-type') !== 'application/json'
      ) {
        await reply.body?.cancel()
        return false
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await boundedBytes(reply, maxBytes))
      if (!authentic(relay.publicKey, evidencePrefix + text, reply.headers.get(evidenceHeader)))
        return false
      const result = Evidence.parse(JSON.parse(text))
      const now = Date.now()
      if (
        request.signal.aborted ||
        now < challenge.requestedAt ||
        now - challenge.requestedAt > timeout ||
        result.observedAt < challenge.requestedAt - 5000 ||
        result.observedAt > now + 5000 ||
        result.requestHash !== digest(body) ||
        result.pages.length !== paths.length
      )
        return false
      return result.pages.every((page, index) => {
        const change = expected[index]
        const values = [page.title, page.description, page.h1]
        return (
          page.path === paths[index] &&
          !!change?.next &&
          values.includes(change.next) &&
          (!change.old || !values.includes(change.old))
        )
      })
    } catch {
      return false
    }
  }
}
