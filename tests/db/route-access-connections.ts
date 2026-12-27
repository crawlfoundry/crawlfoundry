import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { budgetOf } from '../agent.ts'
import type { TestSystem } from '../setup.ts'
import { part, text, type Json, type Send } from './route-access-objects.ts'

type Calls = {
  call: (method: string, path: string) => Promise<Json>
  post: (path: string, body: unknown) => Promise<Json>
  send: Send
}
// Programs that wait for a person, a connection with a budget and a purchase it asked for.
export async function connectionObjects(t: TestSystem, { call, post, send }: Calls, keywordId: unknown) {
  const { a, org, customerA } = t.fixture
  let clientId = ''
  const oauthRequestFor = async (scope: string) => {
    const redirect = 'http://127.0.0.1:3999/callback'
    const client = JSON.parse(
      (
        await send(null, 'POST', '/oauth/register', {
          client_name: 'Client',
          redirect_uris: [redirect],
        })
      ).text,
    ) as Json
    clientId = String(client.client_id)
    const answer = await send(
      null,
      'GET',
      '/oauth/authorize?' +
        new URLSearchParams({
          client_id: String(client.client_id),
          redirect_uri: redirect,
          response_type: 'code',
          code_challenge: createHash('sha256').update('v'.repeat(50)).digest('base64url'),
          code_challenge_method: 'S256',
          resource: 'http://127.0.0.1:3100/mcp',
          scope,
          state: 'x',
        }).toString(),
    )
    assert.equal(answer.status, 303, answer.text)
    return decodeURIComponent(answer.location?.split('#')[1] ?? '')
  }
  const connectRequest = await oauthRequestFor('mcp offline_access')
  const oauthRequest = await oauthRequestFor('audit:read offline_access')
  const connected = await post('team/connections', {
    kind: 'api',
    label: 'Agent',
    customerId: customerA,
    sites: [a],
    rights: { sites: ['read'], keywords: ['read', 'buy'] },
    lifetimeDays: null,
    requestId: randomUUID(),
    // The test system has only example data, and those are paid from the balance.
    budget: budgetOf('wallet', [a]),
  })
  const connectionId = text(part(connected.connection).id)
  const budget = await call('GET', `team/connections/${connectionId}/budget`)
  // What the program would have asked.
  const input = { data: 'metrics', depth: null, fresh: false, ids: [keywordId] }
  const shown = {
    ...{ kind: 'keywords.data', items: [], running: [], schedule: null },
    ...{
      payer: 'supplier',
      currency: 'EUR',
      maximumCents: 5,
      supplierUsd: '0.05',
      availableCents: null,
    },
    reused: { count: 0, oldestAt: null, newestAt: null },
  }
  await t.admin.query(
    `INSERT INTO jobs.agent_offer(grant_id,workspace_id,organization_id,customer_id,epoch,stamp,kind,fingerprint,input,
       terms,shown,payer,maximum_cents,fresh,created_at,expires_at,state,reason,number,note,asked_at,open_until)
     VALUES($1,$2,$3,$4,$5,'x','keywords.data',$6,$7,'{}',$9,'supplier',5,false,$8::bigint,
       $8::bigint+300000,'waiting','per_purchase',1,'Neue Themen',$8::bigint,$8::bigint+86400000)`,
    [connectionId, a, org, customerA, t.epoch, '0'.repeat(64), input, Date.now(), shown],
  )
  return {
    ...{ clientId, oauthRequest, connectRequest, connectionId },
    budgetId: text(part(budget.budget).id),
  }
}
