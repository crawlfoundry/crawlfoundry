import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { chatgptLink } from '@crawlfoundry/core/chatgpt-link'
import { planEndpoints } from '@crawlfoundry/core/chatgpt-plan'
import assert from 'node:assert/strict'
import { type ChatSettings } from '@crawlfoundry/contracts/chat'
import { chatSettings } from '@crawlfoundry/core'
import { chatTiers } from '@crawlfoundry/core/providers'
import {
  bind,
  chat,
  listScopes,
  organizations,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { type TestSystem } from '../setup.ts'

export const question = {
  question: 'Which pages changed?',
  view: null,
  model: 'local',
  instructionVersion: 1,
  priceReceipt: null,
}
export const text = { kind: 'text', text: 'Ab😀' } as const
export const forbidden = { code: 'forbidden' }
export const allowed = () => Promise.resolve(true)
export const denied = (work: Promise<unknown>) => assert.rejects(work, forbidden)

export async function scoped<T>(
  t: TestSystem,
  actor: Principal,
  run: (tx: Tx, s: Scope) => Promise<T>,
  writing = false,
  site = t.fixture.a,
) {
  const inside = async (tx: Tx) => {
    const [scope] = await listScopes(tx, site)
    assert.ok(scope)
    await bind(tx, scope, writing ? 'start' : 'read')
    return run(tx, scope)
  }
  return writing ? t.app.write(actor, inside) : t.app.read(actor, inside)
}

export type Team = Pick<TestSystem, 'app' | 'admin'> & {
  fixture: Pick<TestSystem['fixture'], 'owner' | 'org'>
}

export async function options(t: Team, who = t.fixture.owner) {
  const { org } = t.fixture
  const info = await t.app.read(who, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const actor = { ...who, expectedAccess: info.accessRevision }
  const { models, usable, organizationId, ready, ...settings } = await chatSettings(t.app, actor, org)
  return {
    actor,
    models,
    usable,
    settings,
    ready,
    save: (patch: Partial<ChatSettings>) =>
      chatSettings(t.app, actor, organizationId, { ...settings, ...patch }),
  }
}

export const endpoint = { host: '127.0.0.1', port: 11434, model: 'garden' }
export async function enable(t: Team, fast: string = 'local') {
  if (fast === 'local')
    await t.admin.query('UPDATE app.installation SET local_chat=$1,local_chat_version=1', [
      { endpoint, contextTokens: 128000 },
    ])
  return (await options(t)).save({ enabled: true, fast, deep: chatTiers.deep })
}

export async function start(t: TestSystem, stack: AsyncDisposableStack) {
  await enable(t)
  const { editor, a, org } = t.fixture
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const record = await scoped(
    t,
    editor,
    (tx, s) => chat.create(tx, s, { title: 'Private', area: 'audit', tier: 'fast' }),
    true,
  )
  const turn = await scoped(t, editor, (tx) => chat.accept(tx, record.id, question), true)
  const job: chat.ChatJob = {
    turnId: turn.id,
    generation: turn.generation,
    organizationId: org,
    workspaceId: a,
  }
  const claimed = await worker.process((tx) => chat.claim(tx, job))
  assert.ok(claimed)
  const { lease } = claimed
  const actor = chat.principal(lease, 'audit', 'audit.pages')
  return { worker, record, turn, job, lease, actor }
}

export async function planFixture(t: TestSystem) {
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const requests = {
    scope: 'openid chatgpt.tokens.use.direct',
    refreshes: 0,
    revocations: 0,
    sends: 0,
    revokeStatus: 200,
    rejected: false,
    nonce: '',
    challenge: '',
    expires: 3600,
    stream: () =>
      [
        { type: 'response.output_text.delta', delta: 'Reply' },
        { type: 'response.completed', response: { status: 'completed' } },
      ] as object[],
  }
  const key = randomBytes(32)
  const origin = 'http://127.0.0.1:3100'
  const send: typeof fetch = (url, init) => {
    if (url === planEndpoints.keys)
      return Promise.resolve(
        Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'one' }] }),
      )
    if (url === planEndpoints.revoke) {
      requests.revocations++
      return Promise.resolve(new Response(null, { status: requests.revokeStatus }))
    }
    if (url === planEndpoints.models)
      return Promise.resolve(Response.json({ data: [{ id: 'test-model' }] }))
    if (url === planEndpoints.responses) {
      requests.sends++
      const body = requests
        .stream()
        .map((e) => 'data: ' + JSON.stringify(e) + '\n\n')
        .join('')
      return Promise.resolve(new Response(body))
    }
    assert.equal(url, planEndpoints.token)
    assert.ok(typeof init?.body === 'string')
    const params = new URLSearchParams(init.body)
    const refresh = params.get('grant_type') === 'refresh_token'
    if (refresh) {
      requests.refreshes++
      if (requests.rejected)
        return Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }))
    } else {
      assert.equal(
        createHash('sha256').update(params.get('code_verifier')!).digest('base64url'),
        requests.challenge,
      )
    }
    const now = Math.floor(Date.now() / 1000)
    const signed =
      encode({ kid: 'one', alg: 'RS256' }) +
      '.' +
      encode({
        iss: planEndpoints.issuer,
        aud: 'test-client',
        sub: 'test-subject',
        exp: now + 300,
        iat: now,
        nonce: requests.nonce,
      })
    const response = Response.json({
      access_token: 'synthetic-access',
      refresh_token: 'synthetic-rotation-' + requests.refreshes,
      expires_in: refresh ? 3600 : requests.expires,
      client_id: 'test-client',
      token_type: 'Bearer',
      scope: requests.scope,
      id_token: signed + '.' + sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url'),
    })
    return Promise.resolve(response)
  }
  const link = chatgptLink(t.app, origin, key, { send })
  const begin = async () => {
    const params = new URL((await link.start(owner)).url).searchParams
    requests.nonce = params.get('nonce')!
    requests.challenge = params.get('code_challenge')!
    assert.equal(params.get('redirect_uri'), origin + '/auth/callback')
    assert.equal(params.get('code_challenge_method'), 'S256')
    return { params, callback: new URLSearchParams({ state: params.get('state')!, code: 'synthetic' }) }
  }
  const connect = async () => {
    const { callback } = await begin()
    assert.equal(await link.finish(owner, callback), 'connected')
  }
  return { link, requests, begin, connect, key, origin }
}
