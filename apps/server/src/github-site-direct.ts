import { randomUUID } from 'node:crypto'
import type { Instruction } from '@crawlfoundry/contracts/agents'
import { localLink } from '@crawlfoundry/contracts/fetch'
import { analyze } from '@crawlfoundry/core/worker'
import { Refused } from '@crawlfoundry/core/github-forge'
import type { RepositoryIntegration } from '@crawlfoundry/core/repository'
import {
  asksForSignIn,
  boundedBytes,
  HttpsOrigin,
  Moved,
  SignIn,
  type Exchange,
} from './github-runtime-http.ts'
import { fingerprint } from './github-runtime-site.ts'
import type { PreviewState } from './github-store.ts'

// Without the separately hosted relay the broker reads the pages itself. That
// proves what visitors see, not which build served it. The merge therefore also
// needs a successful preview of the exact version from GitHub.
// old and next as fingerprints of a text or, for a corrected link, as targets.
type Expected = { path: string; old: string | undefined; next: string; link?: true }

// A page may also change where its links lead. Only a pair of two plain
// addresses of this website counts as such a change.
function linkTargets(origin: string, path: string, before?: string, after?: string) {
  const [old, next] = [before, after].map((value) =>
    value && /^(?:\/|https:\/\/)\S*$/.test(value) ? localLink(value, origin, path) : undefined,
  )
  return old && next && old !== next ? { old, next, link: true as const } : undefined
}

function expectations({ pages }: Instruction, hosts: string[]) {
  const expected: Expected[] = []
  for (const { url, before, after } of pages) {
    const host = hosts.find((item) => localLink(url, item, '/'))
    const path = host && localLink(url, host, '/')
    const targets = path && linkTargets(host, path, before, after)
    if (targets) {
      expected.push({ path, ...targets })
      continue
    }
    const next = fingerprint(after)
    const old = fingerprint(before)
    if (!path || !next || old === next) return []
    expected.push({ path, old, next })
  }
  return expected
}

// Vercel's "Protection Bypass for Automation". It opens every deployment of the
// project, so it goes only to the one address that Vercel itself reported. The
// transport follows no redirect, and no answer, log or error contains it.
export type Bypass = { origin: string; secret: string }

const visit = (origin: string, address: string, signal: AbortSignal, bypass?: Bypass) =>
  new Request(origin + address, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers: {
      accept: 'text/html',
      'cache-control': 'no-cache',
      'user-agent': 'Crawl-Foundry',
      ...(bypass?.origin === origin && { 'x-vercel-protection-bypass': bypass.secret }),
    },
  })

// Whether the preview asks for a sign-in, and whether the secret gets past it.
// The secret is only shown to a host that asked. Null: nobody can tell.
export async function lookAt(
  origin: string,
  send: Exchange,
  signal: AbortSignal,
  secret?: string,
): Promise<PreviewState | null> {
  if (!HttpsOrigin.safeParse(origin).success) return null
  const ask = async (bypass?: Bypass) => {
    try {
      const reply = await send(visit(origin, '/', signal, bypass), 2_097_152)
      await reply.body?.cancel()
      if (asksForSignIn(reply.status, reply.headers.get('location'))) return 'sign-in'
      return reply.status < 400 ? 'page' : reply.status < 500 ? 'refusal' : null
    } catch (error) {
      if (error instanceof SignIn) return 'sign-in'
      // A website may lead from its start page to a language or another page.
      return error instanceof Moved ? 'page' : error instanceof Refused ? 'refusal' : null
    }
  }
  const plain = await ask()
  // A deleted preview answers 404 without asking for anything.
  if (plain !== 'sign-in') return plain === 'page' ? 'open' : null
  if (!secret) return 'protected'
  const known = await ask({ origin, secret })
  return known && (known === 'sign-in' ? 'refused' : 'accepted')
}

// Undefined when the host does not serve every page as a plain HTML document.
async function matches(
  origin: string,
  expected: Expected[],
  send: Exchange,
  signal: AbortSignal,
  { query = '', bypass }: { query?: string; bypass?: Bypass | undefined } = {},
) {
  let remaining = 8_388_608
  let found = true
  for (const { path, old, next, link } of expected) {
    signal.throwIfAborted()
    const limit = Math.min(2_097_152, remaining)
    const response = await send(visit(origin, path + query, signal, bypass), limit)
    if (response.status !== 200 || !/^text\/html\b/i.test(response.headers.get('content-type') ?? ''))
      return undefined
    const body = await boundedBytes(response, limit)
    remaining -= body.length
    const { signals, facts, links, limited } = analyze(body.toString('utf8'), origin, path)
    if (facts.technical?.refresh) return undefined
    // An incomplete list cannot prove that the old target is gone.
    if (link && limited) return undefined
    const values = link
      ? links.map((item) => item.path)
      : [signals.title, signals.description, signals.h1]
    found &&= values.includes(next) && (!old || !values.includes(old))
  }
  return found
}

export function directSiteCheck(
  lookup: (connection: unknown) => unknown,
  send: Exchange,
  bypass?: Bypass,
): RepositoryIntegration['checkSite'] {
  return async ({ purpose, connection, domain, instruction, deployment }) => {
    lookup(connection)
    const bare = domain.replace(/^www\./, '')
    const hosts = ['https://' + domain, 'https://' + (bare === domain ? 'www.' + bare : bare)]
    const expected = expectations(instruction, hosts)
    if (!expected.length || (purpose === 'preview' && !deployment)) return false
    const signal = AbortSignal.timeout(60_000)
    const origins = deployment && purpose === 'preview' ? [new URL(deployment.url).origin] : hosts
    for (const origin of origins) {
      if (!HttpsOrigin.safeParse(origin).success) return null
      const known = purpose === 'preview' ? { bypass } : {}
      const seen = await matches(origin, expected, send, signal, known).catch(() => undefined)
      if (seen === undefined) continue
      if (seen || purpose === 'preview') return seen
      // Visitors still get the old page. A new address asks the host itself.
      const query = '?crawl-foundry=' + randomUUID()
      const fresh = await matches(origin, expected, send, signal, { query }).catch(() => undefined)
      return fresh ? 'cached' : false
    }
    return null
  }
}
