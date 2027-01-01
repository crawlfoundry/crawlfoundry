import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { personalSession } from './account.ts'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  PersonalAi,
  PersonalWay,
  type AiWay,
  type AiPayer,
  type GeminiLink,
} from '@crawlfoundry/contracts/ai-payer'
import type { ModelSelection } from '@crawlfoundry/contracts/agent-model-catalog'
import {
  chat,
  chatgpt,
  company,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault, workspaceQuery } from './access.ts'
import { askPlan, type PlanService } from './chatgpt-link.ts'
import { claudeChat, claudeText } from './claude-computer.ts'
import { computerSubscriptions } from './computer-state.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { agentKey } from './provider-profile.ts'
import { checkGemini, geminiModels, geminiResponse, googleInvoice } from './providers/gemini-personal.ts'
import type { ChatOutcome, ChatRequest } from './providers/agent-models.ts'
import type { StreamOptions } from './providers/chat-stream.ts'
import type { PlanHttp, PlanReply } from './providers/chatgpt-plan.ts'
import { openSealed, seal } from './sources.ts'

export type { AiWay, AiPayer }
export type AiFeature = 'chat' | 'text' | 'agent'
type Session = Extract<Principal, { kind: 'session' }>
type Link = chatgpt.View['links'][number]
type Options = {
  wallet?: boolean
  ownKey?: boolean
  local?: boolean
  cloud?: boolean
  connect?: boolean
}
type Service = PlanService
type Text = {
  actor: Session
  site: WorkspaceId
  feature: 'knowledge' | 'keywords' | 'content'
  ref: string
}
type Call = {
  db: Database
  service: Service
  owner: chat.Lease | Session
  planId: string
  request: ChatRequest
  authorize: () => Promise<boolean>
  options?: StreamOptions
  text?: Text
}
export type ComputerChat = typeof claudeChat
type Route = {
  provider: string
  localOnly?: boolean
  blocked: (env: { cloud: boolean; local: boolean; operator: boolean; key: boolean }) => string | null
  problem: (feature: AiFeature, reason: string | null) => string | null
  invoice?: typeof googleInvoice
  complete?: (call: Call) => Promise<PlanReply>
  chat?: ComputerChat
  write?: typeof claudeText
}

const context = (owner: string, id: string, model: string) =>
  Buffer.from(JSON.stringify(['cf/gemini/v1', owner, id, model]))

async function askGemini(call: Call): Promise<PlanReply> {
  const { db, owner, text, planId, service, request, authorize, options } = call
  const access = (failure?: string) => {
    if ('kind' in owner) {
      if (!text) throw new Fault('forbidden')
      return moduleCommand(text.feature, db, owner, text.site, (tx) =>
        chatgpt.gemini(tx, planId, { ref: text.ref }, failure),
      )
    }
    return db.process((tx) => chatgpt.gemini(tx, planId, owner, failure))
  }
  if (!(await authorize())) return { ok: false, reason: 'invalid' }
  const sealed = await access()
  if (!sealed) return { ok: false, reason: 'unavailable' }
  let key: string
  try {
    key = z
      .string()
      .min(16)
      .parse(openSealed(service.key, sealed, context(owner.subject, planId, request.model)))
  } catch {
    await access('reconnect')
    return { ok: false, reason: 'reconnect' }
  }
  const result = await geminiResponse(key, request, authorize, service.http, options)
  if (!result.ok && result.reason !== 'invalid') await access(result.reason)
  return result
}

export const personalRoutes: Record<PersonalWay, Route> = {
  chatgpt_plan: {
    provider: 'ChatGPT',
    localOnly: true,
    blocked: ({ cloud, local, operator, key }) =>
      cloud ? 'cloud' : !local ? 'public_address' : !operator ? 'operator' : !key ? 'setup' : null,
    problem: (_, reason) => reason,
    complete: ({ db, service, owner, planId, request, authorize, options }) =>
      askPlan(db, service, owner, planId, request, authorize, options),
  },
  claude_computer: {
    provider: 'Claude',
    blocked: () => (computerSubscriptions(process.env) ? null : 'blocked'),
    problem(feature, reason) {
      if (!computerSubscriptions(process.env)) return 'blocked'
      return feature === 'text' && (reason === 'working' || reason === 'offline') ? null : reason
    },
    chat: claudeChat,
    write: claudeText,
  },
  gemini_key: {
    provider: 'Gemini',
    blocked: ({ key }) => (key ? null : 'setup'),
    problem: (_, reason) => reason,
    complete: askGemini,
    invoice: googleInvoice,
  },
}

function state(view: chatgpt.View, link: Link, feature: AiFeature | 'connection'): AiPayer {
  const { way } = link
  const route = personalRoutes[way]
  const reason =
    feature === 'agent'
      ? 'unsupported'
      : !view.canBuy || (feature === 'chat' && !view.chat) || (feature === 'text' && !view.text)
        ? 'blocked'
        : feature === 'connection'
          ? link.reason
          : route.problem(feature, link.reason)
  return { way, provider: route.provider, ready: !reason, reason }
}

function fallback(options: Options): AiPayer {
  const available = (way: AiWay, provider: string) => ({ way, provider, ready: true, reason: null })
  if (options.local) return available('local', 'local')
  if (options.ownKey) return available('own_key', 'OpenRouter')
  if (options.cloud) return available('wallet', 'OpenRouter')
  if (options.connect) return available('connect', 'Connect')
  return { way: 'own_key', provider: 'OpenRouter', ready: false, reason: 'setup' }
}

function resolve(view: chatgpt.View, feature: AiFeature, options: Options): AiPayer {
  if (options.wallet && options.cloud && feature !== 'agent') return fallback({ cloud: true })
  if (!view.choice) return fallback(options)
  const link = view.links.find((item) => item.way === view.choice)
  if (!link && view.choice === 'claude_computer')
    return {
      way: view.choice,
      provider: personalRoutes[view.choice].provider,
      ready: false,
      reason: 'disconnected',
    }
  if (!link) throw new Fault('conflict')
  return state(view, link, feature)
}

export async function aiPayer(tx: Tx, scope: Scope, feature: AiFeature, options: Options = {}) {
  const view = await chatgpt.view(tx, scope.site)
  if (!view) {
    if (feature === 'agent') return fallback(options)
    throw new Fault('forbidden')
  }
  return resolve(view, feature, options)
}

export function personalStamp(stamp: string, way: PersonalWay, model: string, quantity: number) {
  const google = personalRoutes[way].invoice?.(model, quantity)
  return google ? { google, stamp: digest(JSON.stringify([stamp, google])) } : { stamp }
}
export async function textOffer(
  tx: Tx,
  s: Scope,
  way: PersonalWay,
  source: company.TextSource,
  service: Service | undefined,
  selection?: ModelSelection,
) {
  const route = personalRoutes[way]
  if (route.complete && (!service || (route.localOnly && service.local === false)))
    return 'closed' as const
  const view = await chatgpt.view(tx, s.site)
  const link = view?.links.find((item) => item.way === way)
  if (
    !view ||
    view.choice !== way ||
    !link ||
    !state(view, link, 'text').ready ||
    !['stored', 'address', 'document', 'review', 'comparison'].includes(source) ||
    (selection?.policy === 'chosen' && !selection.models.includes(link.model))
  )
    return 'closed' as const
  if ((await company.briefRoom(tx, s, 0, source)) !== 'ok') return 'limit' as const
  const { planId, model } = link
  const binding = digest(JSON.stringify([s.actor, s.org, s.site, s.stamp, way, planId, model]))
  const { stamp, google } = personalStamp(binding, way, model, source === 'comparison' ? 6 : 1)
  return {
    way,
    planId,
    model,
    planStamp: stamp,
    ...(google && { google }),
    maximumCents: 0,
    supplierCents: 0,
    balance: null,
  } as const
}
export type PlanOffer = Exclude<Awaited<ReturnType<typeof textOffer>>, string> & { connect?: never }
export type PlanOrder = PlanOffer & Omit<Text, 'ref'>

export async function personalText(
  db: Database,
  service: Service | undefined,
  ref: string,
  order: PlanOrder,
  request: ChatRequest,
): Promise<{ outcome: ChatOutcome; usd: null }> {
  const { actor, site, feature, planId } = order
  const route = personalRoutes[order.way]
  if (route.write) return route.write(db, ref, order, request)
  const authorize = () =>
    moduleQuery([feature, 'agents'], db, actor, site, z.boolean(), (tx, s) =>
      chatgpt.current(tx, s.site, ref),
    )
  const reply =
    service &&
    (await route.complete?.({
      db,
      service,
      owner: actor,
      planId,
      request,
      authorize,
      text: { actor, site, feature, ref },
    }))
  const outcome: ChatOutcome =
    reply?.ok && (await authorize()) ? reply : { ok: false, confirmedUnbilled: false }
  return { outcome, usd: null }
}

function nextStep(
  reason: string | null,
  selected: boolean,
  way: PersonalWay,
): PersonalAi['ways'][number]['next'] {
  if (way === 'gemini_key' && (reason === 'quota' || reason === 'unavailable')) return 'reconnect'
  switch (reason) {
    case null:
      return selected ? 'use' : 'select'
    case 'disconnected':
      return 'connect'
    case 'offline':
      return 'start'
    case 'working':
    case 'daily_limit':
    case 'limit':
      return 'wait'
    case 'expired':
    case 'signed_out':
    case 'reconnect':
      return 'reconnect'
    case 'cloud':
    case 'public_address':
    case 'operator':
    case 'blocked':
    case 'setup':
      return 'none'
    default:
      return 'check'
  }
}

export function personalAi(db: Database, origin: string, key?: Buffer, http: PlanHttp = {}) {
  const local = db.serviceMode !== 'cloud' && /^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(origin)
  const service = key ? { key: agentKey(key), http, local } : undefined
  async function change(actor: Principal, op: 'choose' | 'link' | 'unlink', value: object) {
    await db.write(personalSession(actor), (tx) => chatgpt.manage(tx, op, value))
    return { ok: true as const }
  }
  return {
    service,
    choose: (actor: Principal, way: PersonalWay | null) => change(actor, 'choose', { way }),
    unlink: (actor: Principal) => change(actor, 'unlink', {}),
    async link(person: Principal, input: z.infer<typeof GeminiLink>) {
      const actor = personalSession(person)
      if (!service) throw new Fault('not_configured')
      const model = await checkGemini(input.key, input.model, http)
      const id = randomUUID()
      const sealed = seal(service.key, input.key, context(actor.subject, id, model))
      return change(actor, 'link', { id, sealed, model })
    },
    view: (actor: Principal, site: WorkspaceId, options: Options = {}) =>
      workspaceQuery(db, personalSession(actor), site, PersonalAi, async (tx, s) => {
        const view = await chatgpt.view(tx, s.site)
        if (!view) throw new Fault('forbidden')
        const { fast, deep } = await chat.availability(tx, s)
        const cloud = db.serviceMode === 'cloud'
        const env = { cloud, local, operator: view.operator, key: !!service }
        const blocked = (way: PersonalWay) => personalRoutes[way].blocked(env)
        const ways = PersonalWay.options.map((way) => {
          const link = view.links.find((item) => item.way === way)
          const reason = blocked(way) ?? (link ? state(view, link, 'connection').reason : 'disconnected')
          const status = !link
            ? ('disconnected' as const)
            : reason
              ? ('unavailable' as const)
              : ('ready' as const)
          return {
            way,
            connected: !!link,
            model: link?.model ?? null,
            state: status,
            reason,
            next: nextStep(reason, way === view.choice, way),
          }
        })
        const payer = (feature: 'chat' | 'text') => {
          const model = fast ?? deep
          const result = resolve(
            view,
            feature,
            feature === 'text'
              ? { ...options, cloud }
              : { cloud, ownKey: !cloud && !!model, local: model === 'local' },
          )
          const reason = view.choice
            ? blocked(view.choice)
            : !view.canBuy || (feature === 'chat' ? !model : !view.text)
              ? 'blocked'
              : null
          return reason ? { ...result, ready: false, reason } : result
        }
        return {
          ways,
          wallet: view.wallet,
          preferred: view.preferred,
          models: geminiModels,
          chat: payer('chat'),
          text: payer('text'),
        }
      }),
  }
}
