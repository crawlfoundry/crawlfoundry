// Stands in for the own AI of a person: three ways to connect, a computer and its line. No real
// sign-in happens and no real key exists here.
import type { Route } from 'playwright'
import type { PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import { starterCommand, type StarterView } from '@crawlfoundry/contracts/computer'
import type { z } from 'zod'
import type { product } from './product.ts'

type Starter = z.infer<typeof StarterView>
const ways = ['chatgpt_plan', 'claude_computer', 'gemini_key'] as const
const origin = `https://${'installation-fuer-die-agentur.'.repeat(4)}garten.example:8443`
export const reopen = starterCommand(origin)
export const command = `${reopen} ${origin} ABCD-EFGH-JKLM-NPQR`

export async function aiServer({ page, site }: Awaited<ReturnType<typeof product>>) {
  const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
  const { a: workspaceId, org: organizationId } = site.fixture
  const server = {
    // What is connected, the newest first, with what stands in its way.
    links: new Map<PersonalWay, string | null>(),
    // Why a way cannot be connected here at all.
    closed: {} as Partial<Record<PersonalWay, string>>,
    preferred: null as PersonalWay | null,
    wallet: false,
    reopenCommand: reopen as Starter['reopenCommand'],
    device: null as Starter['device'],
    orders: [] as Starter['orders'],
    failures: [] as Starter['failures'],
    // What ChatGPT answers, and whether Google takes the key.
    chatgpt: 'connected',
    refuseKey: false,
    posts: [] as [path: string, body: unknown][],
    connect(way: PersonalWay, reason: string | null = null) {
      server.links = new Map([[way, reason], ...[...server.links].filter(([name]) => name !== way)])
      if (way === 'claude_computer')
        server.device = {
          ...{ id: '00e2312d-cd30-47d7-ad10-4d09695cadcf', platform: 'windows' },
          ...{ state: (reason ?? 'ready') as 'ready', seenAt: Date.now() - 3_600_000 },
          expiresAt: Date.now() + 86_400_000,
        }
    },
    order(state: 'waiting' | 'running' = 'waiting') {
      server.orders.push({
        ...{ id: crypto.randomUUID(), generation: 1, organizationId, workspaceId },
        ...{ kind: 'text', state, expiresAt: Date.now() + 86_400_000 },
      })
    },
    fail: (reason: Starter['failures'][number]['reason']) =>
      server.failures.unshift({ id: crypto.randomUUID(), workspaceId, reason }),
  }
  const payer = (feature: 'chat' | 'text') => {
    const way = server.preferred ?? [...server.links.keys()][0]
    if (!way)
      return server.wallet
        ? { way: 'wallet', provider: 'OpenRouter', ready: true, reason: null }
        : { way: 'own_key', provider: 'OpenRouter', ready: false, reason: 'setup' }
    let reason = server.links.has(way) ? (server.links.get(way) ?? null) : 'disconnected'
    if (feature === 'text' && way === 'claude_computer' && /^(offline|working)$/.test(reason ?? ''))
      reason = null
    return { way, provider: way, ready: !reason, reason }
  }
  const view = () => ({
    ...{ preferred: server.preferred, models: ['gemini-test'], wallet: server.wallet },
    ...{ chat: payer('chat'), text: payer('text') },
    ways: ways.map((way) => {
      const connected = server.links.has(way)
      const reason = server.closed[way] ?? (connected ? (server.links.get(way) ?? null) : 'disconnected')
      return {
        ...{ way, connected, reason, model: connected ? 'model' : null, next: 'none' },
        state: !connected ? 'disconnected' : reason ? 'unavailable' : 'ready',
      }
    }),
  })
  const cut = (way: PersonalWay) => {
    server.links.delete(way)
    if (server.preferred === way && way !== 'claude_computer') server.preferred = null
    if (way === 'claude_computer') server.device = null
  }
  const json = (route: Route, value: unknown, status = 200) =>
    route.fulfill({ status, headers: { 'X-Crawl-Release': release }, json: value })
  const context = page.context()
  await context.route('**/api/v1/workspaces/*/ai-payer', (route) => json(route, view()))
  await context.route(/\/api\/v1\/account\/(ai-payer|gemini\/|chatgpt|starter)/, (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.split('/account/')[1]!
    if (request.method() === 'POST') server.posts.push([path, request.postDataJSON()])
    const body = (request.method() === 'POST' ? request.postDataJSON() : {}) as Record<string, string>
    switch (path) {
      case 'ai-payer':
        server.preferred = body.way as PersonalWay | null
        return json(route, { ok: true })
      case 'gemini/connect':
        if (server.refuseKey)
          return json(route, { error: 'invalid_request', requestId: crypto.randomUUID() }, 400)
        server.connect('gemini_key')
        return json(route, { ok: true })
      case 'gemini/disconnect':
        cut('gemini_key')
        return json(route, { ok: true })
      case 'chatgpt/connect':
        if (server.chatgpt === 'connected') server.connect('chatgpt_plan')
        return json(route, { url: site.origin + '/?chatgpt=' + server.chatgpt })
      case 'chatgpt/models':
        return json(route, { models: ['model'] })
      case 'chatgpt/disconnect':
        cut('chatgpt_plan')
        return json(route, { revoked: false })
      case 'starter/code':
        return json(route, { command, expiresAt: Date.now() + 300_000 })
      default: {
        if (request.method() === 'GET')
          return json(route, {
            ...{ enabled: true, device: server.device, reopenCommand: server.reopenCommand },
            ...{ orders: server.orders, failures: server.failures },
          })
        if (body.action === 'remove') cut('claude_computer')
        else server.orders = server.orders.filter(({ id }) => id !== body.id)
        return json(route, { removed: true })
      }
    }
  })
  return server
}
