// Nobody is signed in where a program registers and opens the consent page. One sender cannot
// lock out the others or fill the database, and what it sends never raises a budget.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { ConnectRequest } from '@crawlfoundry/contracts/agent/connections'
import { usualBudget } from '@crawlfoundry/contracts/agent/budgets'
import { agentConnections } from '@crawlfoundry/core'
import { work } from '@crawlfoundry/database'
import { agentServer } from '../agent.ts'
import { buying, sampled } from '../purchases.ts'
import { setup } from '../setup.ts'

const redirect = 'https://program.example/callback'
const challenge = createHash('sha256')
  .update('angriff-last-verifier-abcdefghijklmnopqrstuvwxyz')
  .digest('base64url')

await test('one sender does not lock out the others', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t, { proxyAddress: true })
  const register = (address: string, more: object = {}) =>
    server.request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-crawl-address': address },
      body: JSON.stringify({ client_name: 'Programm', redirect_uris: [redirect], ...more }),
    })
  assert.equal((await register('203.0.113.1', { budget: 1_000_000 })).status, 400)
  const made = await register('203.0.113.1')
  assert.equal(made.status, 201)
  const { client_id } = (await made.json()) as { client_id: string }
  const authorize = (address: string, more: Record<string, string> = {}) =>
    server.request(
      '/oauth/authorize?' +
        new URLSearchParams({
          ...{ client_id, redirect_uri: redirect, response_type: 'code', scope: 'mcp offline_access' },
          ...{ code_challenge: challenge, code_challenge_method: 'S256', ...more },
        }).toString(),
      { headers: { 'x-crawl-address': address } },
    )

  await suite.test('what a program sends never reaches the budget', async () => {
    const more = { budget: '1000000', perPurchaseCents: '1000000', days: '3650', rights: 'buy' }
    const opened = await authorize('203.0.113.1', more)
    assert.equal(opened.status, 303)
    const place = opened.headers.get('location') ?? ''
    assert.doesNotMatch(place, /1000000|3650|buy/)
    const request = decodeURIComponent(/[A-Za-z0-9_-]{43}/.exec(place)?.[0] ?? '')
    const seen = await agentConnections.connectRequest(t.app, t.fixture.owner, { request })
    const { clientName, redirectUri } = ConnectRequest.parse(seen)
    assert.deepEqual({ clientName, redirectUri }, { clientName: 'Programm', redirectUri: redirect })
    assert.doesNotMatch(JSON.stringify(seen), /1000000|3650/)
    assert.partialDeepStrictEqual(usualBudget, {
      ...{ perPurchaseCents: 200, perPeriodCents: 2000, totalCents: 6000, days: 90 },
    })
  })
  for (const [name, call, good] of [
    ['register', register, 201],
    ['authorize', authorize, 303],
  ] as const)
    await suite.test(name, async () => {
      // One household owns a whole /64 network.
      const answers: number[] = []
      for (let n = 0; n < 70; n++) answers.push((await call(`2001:db8::${n.toString(16)}`)).status)
      assert.deepEqual([...new Set(answers)], [good, 429])
      assert.equal(answers.filter((status) => status === good).length, 60)
      const refused = await call('2001:db8::1')
      assert.equal(refused.headers.get('retry-after'), '600')
      assert.equal((await call('2001:db8:1::1')).status, good)
    })
})

await test('without our proxy a sender cannot name its own address', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const statuses = new Set<number>()
  for (let n = 0; n < 2001; n++)
    statuses.add(
      (
        await server.request('/oauth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-crawl-address': `198.51.100.${n % 250}` },
          body: '{}',
        })
      ).status,
    )
  assert.deepEqual([...statuses], [400, 429])
})

await test('what never became a connection goes again', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const kept = await server.connect('mcp')
  await t.admin.query(
    `INSERT INTO app.oauth_client(client_id,client_name,token_endpoint_auth_method,redirect_uris,grant_types,response_types,scope,created_at)
     SELECT 'cfc_'||repeat(n::text,32),'Programm','none','["https://program.example/"]','["authorization_code"]','["code"]','mcp offline_access',
      clock_timestamp()-make_interval(days=>CASE n WHEN 3 THEN 29 ELSE 31 END) FROM generate_series(1,4) n`,
  )
  // The second one is waiting for an answer right now, the fourth has a connection.
  await t.admin.query(
    `INSERT INTO app.oauth_auth_request(request_hash,client_id,redirect_uri,resource,scope,code_challenge,code_challenge_method,expires_at)
     SELECT repeat(n::text,64),'cfc_'||repeat(c::text,32),'https://program.example/','https://app.example/mcp','mcp offline_access',$1,'S256',
      clock_timestamp()+make_interval(hours=>h) FROM (VALUES(1,1,-25),(2,2,1),(3,3,-23)) v(n,c,h)`,
    [challenge],
  )
  await t.admin.query(
    `INSERT INTO app.oauth_connection(grant_id,client_id,client_name,epoch,family_id,scope)
     SELECT id,'cfc_'||repeat('4',32),'Programm',epoch,gen_random_uuid(),'mcp offline_access' FROM app.access_grant WHERE id=$1`,
    [kept.connection.id],
  )
  const worker = await t.worker()
  try {
    await work.cleanup(worker)
  } finally {
    await worker.close()
  }
  const { rows } = await t.admin.query<{ left: string }>(
    `SELECT substr(client_id,5,1) AS left FROM app.oauth_client UNION ALL SELECT 'request '||substr(request_hash,1,1) FROM app.oauth_auth_request ORDER BY 1`,
  )
  assert.deepEqual(
    rows.map(({ left }) => left),
    ['2', '3', '4', 'request 2', 'request 3'],
  )
})

await test('a connection keeps at most a hundred open previews', async () => {
  await using resources = new AsyncDisposableStack()
  const installation = await sampled(resources)
  const t = await buying(resources, installation)
  const program = await t.server.connect('api')
  const other = await t.server.connect('api')
  for (const one of [program, other]) await t.agree(one)
  const keywordIds = await t.add(['hecke schneiden', 'rasen mähen'])
  const first = await t.preview(program, { keywordIds })
  const strange = await t.preview(other, { keywordIds })
  const { rows: columns } = await installation.admin.query<{ list: string }>(
    `SELECT string_agg(quote_ident(attname),',') AS list FROM pg_attribute
     WHERE attrelid='jobs.agent_offer'::regclass AND attnum>0 AND NOT attisdropped AND attgenerated='' AND attname NOT IN ('id','created_at')`,
  )
  const list = columns[0]?.list ?? assert.fail()
  await installation.admin.query(
    `INSERT INTO jobs.agent_offer(${list},created_at) SELECT ${list},created_at+n FROM jobs.agent_offer CROSS JOIN generate_series(1,150) n WHERE id=$1`,
    [first.previewId],
  )
  const last = await t.preview(program, { keywordIds: keywordIds.slice(0, 1) })
  const { rows } = await installation.admin.query<{ id: string; own: boolean }>(
    `SELECT id,grant_id=$1 AS own FROM jobs.agent_offer`,
    [program.connection.id],
  )
  assert.equal(rows.filter(({ own }) => own).length, 100)
  const left = new Set(rows.map(({ id }) => id))
  assert.deepEqual(
    [left.has(last.previewId ?? ''), left.has(strange.previewId ?? ''), left.has(first.previewId ?? '')],
    [true, true, false],
  )
})
