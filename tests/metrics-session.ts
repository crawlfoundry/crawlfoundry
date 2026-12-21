import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import type { ConnectAction } from '@crawlfoundry/contracts/connect'
import { KeywordOrder, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { Detail, MutationResult } from '@crawlfoundry/contracts/keywords'
import { expectProblem } from './client.ts'
import { confirmation } from './keyword-orders.ts'
import { ok } from './features.ts'

export async function metricsSession(
  request: (path: string, init: RequestInit) => Promise<Response>,
  { org, a }: { org: string; a: string },
  origin: string,
  password: string,
  person: 'owner' | 'editor',
) {
  const headers = { origin, 'content-type': 'application/json' }
  const login = await request('login', {
    method: 'POST',
    headers,
    body: JSON.stringify({ email: person + '@demo.example', password }),
  })
  assert.deepEqual(await ok(login), { authenticated: true })
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  const data = Dashboard.parse(await ok(await request('dashboard', { headers: { cookie } })))
  const team = data.directory?.organizations.find((row) => row.organizationId === org)
  const workspace = data.sites.find((row) => row.workspaceId === a)
  assert.ok(team && workspace)
  const call = (path: string, access: string, body?: unknown, key?: string) =>
    request(path, {
      headers: {
        ...headers,
        cookie,
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': access,
        ...(key && { 'Idempotency-Key': key }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
  const command = (body: ConnectAction, target = org, stamp = team.accessRevision) =>
    call('organizations/' + target + '/connect', stamp, body)
  return {
    command,
    manage: async (body: ConnectAction) => ok(await command(body)),
    keywords: (path: string, body?: unknown, key?: string) =>
      call('workspaces/' + a + '/keywords/' + path, workspace.accessRevision, body, key),
  }
}

type Session = Awaited<ReturnType<typeof metricsSession>>
export async function purchase(session: Session, phrase: string, channel: 'cloud' | 'connect') {
  const { keywords } = session
  const {
    ids: [id],
  } = MutationResult.parse(
    await ok(
      await keywords('import', {
        market: 'DE',
        language: 'de',
        device: 'mobile',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        maximumCents: 0,
        tracked: true,
        entries: [{ phrase, topic: null }],
      }),
    ),
  )
  assert.ok(id)
  const offer = async (version: number, current: Session) =>
    KeywordQuote.parse(
      await ok(
        await current.keywords('quotes', {
          kind: 'metrics',
          depth: null,
          fresh: false,
          targets: [{ id, version }],
        }),
      ),
    )
  const quote = await offer(0, session)
  assert.partialDeepStrictEqual(quote, {
    maximumCents: 2,
    priceVersion: 2,
    externalUsd: null,
    channel,
    simulated: false,
  })
  const approved = confirmation(quote)
  for (const change of [{ priceVersion: 3 }, { maximumCents: 3 }])
    await expectProblem(await keywords('orders', { ...approved, ...change }, randomUUID()), 409)
  const key = randomUUID()
  const replay = async (current = session) => {
    const reply = await current.keywords('orders', approved, key)
    assert.equal(reply.status, 202)
    return KeywordOrder.parse(await reply.json())
  }
  const queued = await replay()
  assert.partialDeepStrictEqual(queued, { id: quote.id, state: 'queued' })
  const detail = async (current = session) => Detail.parse(await ok(await current.keywords(id))).entry
  const cached = (current = session) => offer(1, current)
  return { id: quote.id, quote, queued, replay, detail, cached }
}
