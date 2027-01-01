import { createHash } from 'node:crypto'
import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ChatHistory,
  ChatList,
  chatLimits,
  Chat,
  type ChatCursor,
  type ChatId,
  type ChatQuestion,
  type ChatReason,
  type ChatTurnId,
  type ChatVote,
  type NewChat,
} from '@crawlfoundry/contracts/chat'
import {
  addresses,
  chat,
  computers,
  StorageError,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, requireAccess, workspaceCommand, workspaceQuery } from './access.ts'
import { appPaths, sitePaths } from './addresses.ts'
import { personal } from '@crawlfoundry/contracts/ai-payer'
import { aiPayer, personalRoutes, personalStamp, type AiWay } from './ai-payer.ts'
import { requireAi } from './ai-display.ts'
import { approval, chatFunding } from './chat-funding.ts'
import { chatTariff } from './providers/chat-model.ts'

export const instructionVersion = 1
export const refused = (reason: ChatReason) => ({ ok: false as const, reason })
const failures: Partial<Record<(Fault | StorageError)['code'], ChatReason>> = {
  not_found: 'forbidden',
  forbidden: 'forbidden',
  unauthorized: 'forbidden',
  limit_reached: 'limit_reached',
  spending_limit: 'limit_reached',
  rate_limited: 'limit_reached',
  conflict: 'limit_reached',
  not_configured: 'unavailable',
  unavailable: 'unavailable',
}
export function chatFailure(error: unknown): ChatReason | undefined {
  if (!(error instanceof Fault || error instanceof StorageError)) return
  return failures[error.code]
}

export function preview(tier: Chat['tier'], terms: chat.Terms) {
  if ('reason' in terms) return refused(terms.reason)
  if (terms.payer === null)
    return {
      ok: true,
      payer: null,
      model: 'way' in terms ? terms.model : 'local',
      maximumCents: 0,
      priceReceipt: null,
      ...('way' in terms
        ? personalStamp(terms.stamp, terms.way, terms.model, chatLimits.rounds)
        : { stamp: terms.stamp }),
      number: terms.number,
      expiresAt: terms.until,
    } as const
  const { desk, rules, selection, eurPerUsd, number, until, stamp } = terms
  const channel = terms.payer === 'wallet' ? 'cloud' : 'selfhost'
  const proof = chatTariff(tier, desk, channel, eurPerUsd, terms.models)
  if (!proof) return refused('unavailable')
  const { price } = proof
  if (
    rules.blocked.includes(price.model) ||
    (selection.policy === 'chosen' && !selection.models.includes(price.model))
  )
    return refused('forbidden')
  // Opaque reference to this exact preview, independently recomputed before dispatch.
  const hash = createHash('sha256')
    .update(JSON.stringify([stamp, proof.hash, instructionVersion]))
    .digest('hex')
  const priceReceipt = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-')
  return {
    ok: true as const,
    payer: terms.payer,
    priceReceipt,
    number,
    expiresAt: until,
    price,
    eurPerUsd,
    hash: proof.hash,
    availableCents: terms.available,
    maximumRunCents: rules.maximumRunCents,
  }
}

async function offer(
  tx: Tx,
  s: Scope,
  id: ChatId,
  terms: chat.Terms,
  wallet: boolean,
  localPlan: boolean,
) {
  const record = await chat.find(tx, s, id)
  if (!record) throw new Fault('not_found')
  const result = preview(record.tier, terms)
  if (!result.ok) return result
  const way: AiWay =
    'way' in terms
      ? terms.way
      : result.payer === null
        ? 'local'
        : result.payer === 'wallet'
          ? 'wallet'
          : 'own_key'
  const payer = await aiPayer(tx, s, 'chat', {
    wallet,
    local: way === 'local',
    ownKey: way === 'own_key',
    cloud: way === 'wallet',
  })
  if (wallet && way !== 'wallet') return refused('forbidden')
  if (
    !payer.ready ||
    payer.way !== way ||
    (personal(way) && personalRoutes[way].localOnly && !localPlan)
  )
    return refused('unavailable')
  if (result.payer === null) return { ...result, way } as const
  if (!result.availableCents) return refused('limit_reached')
  return {
    ok: true as const,
    way: payer.way,
    priceReceipt: result.priceReceipt,
    price: result.price,
    eurPerUsd: result.eurPerUsd,
    number: result.number,
    expiresAt: result.expiresAt,
    quantity: 1 as const,
    maximumRounds: chatLimits.rounds,
    feeCents: 0 as const,
    reuseCents: 0 as const,
    availableCents: result.availableCents,
    ...('payer' in terms && terms.payer === 'wallet'
      ? chatFunding(terms)
      : {
          payer: 'direct' as const,
          currency: 'USD' as const,
          maximumCents: Math.min(record.limitCents, result.maximumRunCents ?? record.limitCents),
        }),
  }
}

async function checkView(tx: Tx, s: Scope, view: z.infer<typeof ChatQuestion>['view']) {
  if (!view) return
  if (Buffer.byteLength(JSON.stringify(view)) > 32_000) throw new Fault('invalid_request')
  const names = await addresses.slugs(tx)
  const org = names.organizations[s.org]
  const site = names.sites[s.site]
  if (!org || !site) throw new Fault('forbidden')
  const base = appPaths.workspace(org, site)
  const path = view.address.split('?')[0]!
  if (
    !path.startsWith(base) ||
    /\p{Cc}|%2f|%5c|%2e/iu.test(path) ||
    new URL(path, 'https://workspace.invalid').pathname !== path
  )
    throw new Fault('forbidden')
  const suffix = path.slice(base.length)
  const valid = Object.values(sitePaths).some(
    (rest) => typeof rest === 'string' && (suffix === rest || (rest && suffix.startsWith(rest + '/'))),
  )
  if (!valid) throw new Fault('forbidden')
}

export function chats(db: Database, actor: Principal, site: WorkspaceId, localPlan = false) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  requireAccess(actor)
  const command = async <T>(
    run: (tx: Tx, s: Scope, queue: Database['queue']) => Promise<T>,
    visible?: ChatId,
  ) => {
    try {
      const execute = () => workspaceCommand(db, actor, site, run)
      return await (db.serviceMode === 'cloud' ? chat.purchase(execute) : execute())
    } catch (error) {
      const reason = chatFailure(error)
      if (reason === 'forbidden' && visible) {
        await workspaceQuery(db, actor, site, Chat, (tx, s) => chat.find(tx, s, visible))
        return refused(reason)
      }
      if (reason && reason !== 'forbidden') return refused(reason)
      throw error
    }
  }
  // Only asking needs AI. Reading, stopping and deleting the own conversations stay open.
  const asking: typeof command = (run, visible) =>
    command(async (tx, s, queue) => {
      await requireAi(tx)
      return run(tx, s, queue)
    }, visible)
  const changed = (ok: boolean) => {
    if (!ok) throw new Fault('not_found')
    return { ok: true as const }
  }
  return {
    list: () =>
      workspaceQuery(db, actor, site, ChatList, async (tx, s) => ({ chats: await chat.list(tx, s) })),
    read: (id: ChatId, at?: ChatCursor) =>
      workspaceQuery(db, actor, site, ChatHistory, (tx, s) => chat.read(tx, s, id, at)),
    create: (input: z.input<typeof NewChat>) =>
      asking(async (tx, s) => {
        if (db.serviceMode !== 'selfhost' && db.serviceMode !== 'cloud') return refused('unavailable')
        if (db.serviceMode === 'cloud' && !(await chat.availability(tx, s))[input.tier])
          return refused('unavailable')
        return { ok: true as const, chat: await chat.create(tx, s, input) }
      }),
    quote: (id: ChatId, payWith?: 'wallet') =>
      asking(
        async (tx, s) =>
          offer(
            tx,
            s,
            id,
            await computers.starter.quote(tx, id, payWith),
            payWith === 'wallet',
            localPlan,
          ),
        id,
      ),
    ask: (id: ChatId, question: z.infer<typeof ChatQuestion>) =>
      asking(async (tx, s, queue) => {
        const terms = await computers.starter.quote(tx, id, question.payWith)
        const current = await offer(tx, s, id, terms, question.payWith === 'wallet', localPlan)
        if (!current.ok) return current
        if (
          (question.way && question.way !== current.way) ||
          (personal(current.way) && question.way !== current.way)
        )
          return refused('forbidden')
        if (current.number !== question.number) return refused('limit_reached')
        if (current.priceReceipt !== question.priceReceipt) return refused('forbidden')
        if (current.payer === null && (!('stamp' in question) || current.stamp !== question.stamp))
          return refused('forbidden')
        await checkView(tx, s, question.view)
        const turn = await chat.accept(
          tx,
          id,
          {
            question: question.question,
            view: question.view,
            instructionVersion,
            model: current.payer === null ? current.model : current.price.model,
            priceReceipt: current.priceReceipt,
          },
          approval(terms, question),
          'way' in terms ? terms.planId : undefined,
          'way' in terms ? terms.way : undefined,
        )
        if (turn.number !== current.number || turn.createdAt >= current.expiresAt)
          throw new Fault('forbidden')
        await chat.enqueue(tx, queue, s, turn)
        return { ok: true as const, turn }
      }, id),
    stop: (id: ChatId, turn: ChatTurnId, generation: number) =>
      command(async (tx) => changed(await chat.stop(tx, id, turn, generation))),
    remove: (id: ChatId, emptyOnly = false) =>
      command(async (tx) => changed(await chat.remove(tx, id, emptyOnly))),
    vote: (id: ChatId, turn: ChatTurnId, vote: z.infer<typeof ChatVote>) =>
      command(async (tx) =>
        changed(await chat.feedback(tx, id, turn, vote.feedback, vote.feedbackReason)),
      ),
  }
}
