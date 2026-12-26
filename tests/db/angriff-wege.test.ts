// The app has many more addresses than the interface for programs. A connection with every right
// sends one valid request to each of them and gets in nowhere (ADR 0020).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { agentConnections } from '@crawlfoundry/core'
import { capabilities } from '@crawlfoundry/server/capabilities'
import { everyRight, origin } from '../agent.ts'
import { setup } from '../setup.ts'
import { agentRequests, connectionRequests } from './route-access-agents.ts'
import { signIn, undoing } from './route-access-fixture.ts'
import { routeObjects } from './route-access-objects.ts'
import { requests } from './route-access-requests.ts'
import { accessServer } from './route-access-server.ts'
import { table } from './route-access-table.ts'

await test('a program opens no address of the app', async () => {
  await using t = await setup()
  const sessions = await signIn(t)
  const { db, state } = undoing(t.app)
  await using servers = new AsyncDisposableStack()
  const server = await accessServer(t, db, sessions, 'full')
  servers.defer(() => server.close())
  const objects = await routeObjects(t, sessions, server.send)
  const samples = { ...agentRequests(), ...connectionRequests(objects), ...requests(objects) }
  const named = Object.fromEntries(
    Object.entries(objects).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )
  // A connection may ask 300 times a minute.
  const { org, customerA, a, owner } = t.fixture
  const connect = async () => {
    const { token } = await agentConnections.createConnection(t.app, owner, org, origin, {
      ...{ kind: 'api', label: 'Angriff', customerId: customerA, sites: [a], rights: everyRight },
      ...{ lifetimeDays: null, requestId: randomUUID() },
    })
    return token
  }
  state.keep = false
  const own = new Set(
    capabilities.capabilities.flatMap(({ rest }) => (rest ? [rest.path.replace(/\{\w+\}/g, ':x')] : [])),
  )
  const isOwn = (path: string) =>
    own.has(
      path.replace(/^\/api\/v1(\/(?:sites|organizations)\/:\w+)?|^team/, '').replace(/:\w+/g, ':x'),
    )
  const inside = new Set<string>()
  let token = ''
  let asked = 0
  // Open without a sign-in, refused by the address of a program with the same shape, or empty.
  const harmless = [
    'POST /api/v1/logout: 200 ',
    'POST /api/v1/email-change: 400 invalid_request',
    'POST /api/v1/password-reset: 400 invalid_request',
    'GET /api/v1/google/callback: 400 invalid_request',
    'GET /api/v1/bing/callback: 400 invalid_request',
    'POST /oauth/token: 400 invalid_request',
    'POST /oauth/revoke: 400 invalid_request',
    'GET team/agents/readiness: 400 invalid_request',
    // The website a key belongs to, for readers of older versions.
    'GET /api/v1/workspace-binding: 200 ',
    'GET site/work-packages: 200 ',
  ]
  for (const { routes, who } of table)
    for (const key of routes) {
      const [, path = ''] = key.replace(/ \(.+\)$/, '').split(' ')
      if (who.includes('guest') || !server.routes.includes(key.replace(/ \(.+\)$/, '')) || isOwn(path))
        continue
      if (asked++ % 100 === 0) token = await connect()
      const sample = samples[key]
      for (const bare of [true, false] as const) {
        const { status, error } = await server.ask('guest', key.replace(/ \(.+\)$/, ''), {
          ...{ ...sample, at: { ...named, ...sample?.at }, ...(bare && { bare }) },
          headers: { ...sample?.headers, Authorization: 'Bearer ' + token },
        })
        if (![401, 403, 404].includes(status)) inside.add(`${key}: ${status} ${error}`)
      }
    }
  assert.ok(asked > 300, String(asked))
  assert.deepEqual(
    [...inside].filter((line) => !harmless.includes(line)),
    [],
  )
  token = await connect()
  const headers = { Authorization: 'Bearer ' + token }
  const read = async (path: string) =>
    JSON.parse((await server.send(null, 'GET', path, undefined, headers)).text) as object
  assert.partialDeepStrictEqual(await read(`/api/v1/workspaces/${a}/work-packages`), { packages: [] })
})
