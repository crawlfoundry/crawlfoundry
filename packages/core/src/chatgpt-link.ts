import { z } from 'zod'
import { personalSession } from './account.ts'
import { chatgpt, type Database, type Principal, type Tx, type chat } from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { appPaths, appUrl } from './addresses.ts'
import { agentKey } from './provider-profile.ts'
import { openSealed, seal } from './sources.ts'
import type { ChatRequest } from './providers/agent-models.ts'
import type { StreamOptions } from './providers/chat-stream.ts'
import {
  authorization,
  challenge,
  clientName,
  dynamicClient,
  exchange,
  Login,
  newLogin,
  revoke,
  Tokens,
} from './providers/chatgpt-auth.ts'
import {
  chatgptResponse,
  planEndpoints,
  planModels,
  type PlanHttp,
  type PlanReply,
} from './providers/chatgpt-plan.ts'

type Session = Extract<Principal, { kind: 'session' }>
type Owner = Session | chat.Lease
export type PlanService = { key: Buffer; http: PlanHttp; local?: boolean }
const Host = z.object({ host: z.uuid(), client: clientName.nullable() })
const Active = Host.extend({
  client: clientName,
  sealed: z.string(),
  model: z.string(),
  expiresAt: z.int().positive(),
})
const context = (owner: string, host: string, client: string) =>
  Buffer.from(JSON.stringify(['cf/chatgpt/v1', owner, host, client]))
const pending = (actor: Session) =>
  Buffer.from(JSON.stringify(['cf/chatgpt/pending', actor.subject, actor.sessionId]))

export function chatgptLink(db: Database, origin: string, connectionKey?: Buffer, http: PlanHttp = {}) {
  const local = /^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(origin)
  const blocked =
    (db.serviceMode ?? 'selfhost') !== 'selfhost'
      ? ('cloud' as const)
      : !local
        ? ('public_address' as const)
        : !connectionKey
          ? ('setup' as const)
          : null
  const service = !blocked && connectionKey ? { key: agentKey(connectionKey), http } : undefined
  async function status(person: Principal) {
    const actor = personalSession(person)
    const link = await db.read(actor, chatgpt.status)
    const reason = blocked ?? (!link.operator ? ('operator' as const) : link.reason)
    return { connected: !!link.planId, ready: !!link.planId && !reason, reason, model: link.model }
  }
  async function operator(person: Principal) {
    const actor = personalSession(person)
    const link = await db.read(actor, chatgpt.status)
    if (!link.operator) throw new Fault('forbidden')
    return actor
  }
  async function start(person: Principal) {
    const actor = await operator(person)
    if (!service) throw new Fault('not_configured')
    const flow = newLogin(appUrl(origin, appPaths.chatgptCallback()))
    const config = await db.write(actor, (tx) =>
      chatgpt.login(tx, 'start', {
        hash: challenge(flow.state),
        sealed: seal(service.key, flow.login, pending(actor)),
      }),
    )
    const { host, client } = Host.parse(config)
    return { url: authorization(http, host, client ?? dynamicClient, flow) }
  }
  async function finish(person: Principal, args: URLSearchParams) {
    const actor = await operator(person)
    if (!service) throw new Fault('not_configured')
    if (
      args.getAll('state').length !== 1 ||
      args.getAll('iss').length > 1 ||
      args.getAll('code').length + args.getAll('error').length !== 1 ||
      args.getAll('client_id').length > 1 ||
      args.getAll('iss').some((v) => v !== (http.endpoints ?? planEndpoints).issuer)
    )
      throw new Fault('invalid_request')
    const hash = challenge(args.get('state')!)
    const flow = Host.extend({ sealed: z.string() }).parse(
      await db.write(actor, (tx) => chatgpt.login(tx, 'pending', { hash })),
    )
    let login: z.infer<typeof Login>
    try {
      login = Login.parse(openSealed(service.key, flow.sealed, pending(actor)))
    } catch {
      throw new Fault('forbidden')
    }
    if (login.redirect !== appUrl(origin, appPaths.chatgptCallback())) throw new Fault('forbidden')
    const cancel = async (reason: string) => {
      await db.write(actor, (tx) => chatgpt.login(tx, 'cancel', { hash }))
      return reason
    }
    const code = args.get('code')
    if (!code) return cancel('denied')
    const client = clientName.safeParse(args.get('client_id') ?? flow.client ?? dynamicClient)
    if (!client.success || (flow.client && client.data !== flow.client)) return cancel('reconnect')
    const result = await exchange(http, client.data, flow.host, { code, login })
    if (!result.ok) return cancel(result.reason)
    const list = await planModels(result.tokens.access, http, result.tokens.refresh).catch(() => null)
    if (!list?.ok) {
      await revoke(http, result.client, result.tokens.refresh)
      return cancel(list?.reason ?? 'unavailable')
    }
    const sealed = seal(service.key, result.tokens, context(actor.subject, flow.host, result.client))
    try {
      await db.write(actor, (tx) =>
        chatgpt.login(tx, 'finish', {
          hash,
          sealed,
          client: result.client,
          expiresAt: result.expiresAt,
          model: list.models[0],
        }),
      )
    } catch (error) {
      await revoke(http, result.client, result.tokens.refresh)
      throw error
    }
    return 'connected'
  }
  async function disconnect(person: Principal) {
    const actor = await operator(person)
    return db.write(actor, async (tx) => {
      const old = Host.extend({ host: z.uuid().nullable(), sealed: z.string().nullable() }).parse(
        await chatgpt.login(tx, 'revoking'),
      )
      let revoked = !old.sealed
      if (service && old.host && old.client && old.sealed) {
        try {
          const aad = context(actor.subject, old.host, old.client)
          const tokens = Tokens.parse(openSealed(service.key, old.sealed, aad))
          revoked = await revoke(http, old.client, tokens.refresh)
        } catch {
          revoked = false
        }
      }
      await chatgpt.login(tx, 'disconnect')
      return { revoked }
    })
  }
  async function models(person: Principal) {
    const actor = await operator(person)
    if (!service) throw new Fault('not_configured')
    const { planId } = await db.read(actor, chatgpt.status)
    if (!planId) throw new Fault('not_configured')
    const token = await accessToken(db, actor, planId, service, 'models')
    if (!token) throw new Fault('unavailable')
    const list = await planModels(token.access, http, token.refresh).catch(() => null)
    if (!list?.ok) {
      await pause(db, actor, planId, list?.reason ?? 'unavailable')
      throw new Fault('unavailable')
    }
    if (!list.models.includes(token.model)) {
      await pause(db, actor, planId, 'reconnect')
      throw new Fault('unavailable')
    }
    await db.write(actor, (tx) => chatgpt.access(tx, null, 'resume', planId))
    return { models: list.models }
  }
  return { status, start, finish, disconnect, models, service }
}

function locked<T>(db: Database, owner: Owner, run: (tx: Tx, lease: chat.Lease | null) => Promise<T>) {
  return 'kind' in owner ? db.write(owner, (tx) => run(tx, null)) : db.process((tx) => run(tx, owner))
}

function pause(db: Database, owner: Owner, planId: string, reason: string) {
  if (!['quota', 'reconnect', 'ineligible', 'unavailable'].includes(reason)) return
  return locked(db, owner, (tx, lease) => chatgpt.access(tx, lease, 'failure', planId, { reason }))
}

// Refresh and replace the rotating pair while holding the same row lock.
async function accessToken(
  db: Database,
  owner: Owner,
  planId: string,
  service: PlanService,
  use: 'models' | 'request',
) {
  return locked(db, owner, async (tx, lease) => {
    const row = Active.nullable().parse(await chatgpt.access(tx, lease, use, planId))
    if (!row) return null
    const { model, host, client } = row
    const aad = context(owner.subject, host, client)
    let previous: Tokens
    try {
      previous = Tokens.parse(openSealed(service.key, row.sealed, aad))
    } catch {
      await chatgpt.access(tx, lease, 'failure', planId, { reason: 'reconnect' })
      return null
    }
    if (row.expiresAt > Date.now() + 60_000)
      return { access: previous.access, refresh: previous.refresh, model }
    const result = await exchange(service.http, client, host, { previous })
    if (!result.ok) {
      const reason = result.reason === 'scope' ? 'reconnect' : result.reason
      await chatgpt.access(tx, lease, 'failure', planId, { reason })
      return null
    }
    await chatgpt.access(tx, lease, 'refresh', planId, {
      sealed: seal(service.key, result.tokens, aad),
      expiresAt: result.expiresAt,
    })
    return { access: result.tokens.access, refresh: result.tokens.refresh, model }
  })
}

export async function askPlan(
  db: Database,
  service: PlanService,
  owner: Owner,
  planId: string,
  request: ChatRequest,
  authorize: () => Promise<boolean>,
  options?: StreamOptions,
): Promise<PlanReply> {
  if (!(await authorize())) return { ok: false, reason: 'invalid' }
  const token = await accessToken(db, owner, planId, service, 'request')
  if (!token || token.model !== request.model) return { ok: false, reason: 'invalid' }
  const result = await chatgptResponse(
    token.access,
    request,
    authorize,
    service.http,
    options,
    token.refresh,
  )
  if (!result.ok) await pause(db, owner, planId, result.reason)
  return result
}
