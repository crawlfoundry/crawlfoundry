import { z } from 'zod'
import { AiProviderKind } from '@crawlfoundry/contracts/provider-settings'
import { setTimeout as delay } from 'node:timers/promises'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { FanoutModels } from '@crawlfoundry/contracts/keyword-discovery'
import { keywordDiscovery as store, type Database, type Principal } from '@crawlfoundry/database'
import type { DiscoveryDeps } from './keyword-discovery.ts'
import { fanoutModels, type FanoutModel, type FanoutResult } from './keyword-discovery-fanout.ts'
import { moduleQuery } from './modules.ts'
import { quoteText, type TextAccess } from './connect-texts.ts'
import { RelayUnavailable } from './connect-relay/client.ts'
import { questionSize, statedQueries } from './connect-relay/texts.ts'
import { eurOfCents } from './amount.ts'
import { quotePrice } from './pricing.ts'
import { digest } from './digest.ts'

type Terms = Awaited<ReturnType<typeof store.aiTerms>>
type Offer = {
  channel: NonNullable<Terms>['channel']
  reason: FanoutModels['unavailable']
  models: (FanoutModel & { label: string })[]
  binding?: { priceVersion: number }
  connect?: { payer: string; availableCents: number }
  expiresAt?: number
  display: (model: FanoutModel) => number
}

export async function questionOffer(
  db: Database,
  deps: DiscoveryDeps,
  actor: Principal,
  site: WorkspaceId,
): Promise<Offer> {
  const terms = await moduleQuery('keywords', db, actor, site, z.custom<Terms>(), (tx, s) =>
    store.aiTerms(tx, s.site),
  )
  const channel = terms?.channel ?? (db.serviceMode === 'cloud' ? 'cloud' : 'selfhost')
  const empty: Offer = {
    channel,
    reason: channel === 'selfhost' ? 'account' : channel,
    models: [],
    display: (m) => m.maximumCents,
  }
  if (!terms) return empty
  if (terms.channel === 'connect') {
    if (!deps.connect || actor.kind !== 'session') return empty
    const quote = await quoteText(db, deps.connect, actor, site, {
      ...questionSize,
      questions: true,
    }).catch((error: unknown) => {
      if (!(error instanceof RelayUnavailable)) throw error
      return null
    })
    if (!quote) return empty
    const { picked, preview, link, usd } = quote
    const model = picked.price.model
    const binding = {
      priceVersion: link.priceVersion,
      grantId: link.grantId,
      payer: link.payer,
      revision: link.revision,
      rulesRevision: link.rules.revision,
      usd,
      model,
      priceHash: picked.hash,
    }
    return {
      ...empty,
      binding,
      connect: { payer: preview.payer, availableCents: preview.availableCents },
      expiresAt: preview.expiresAt,
      models: [
        {
          provider: 'openrouter',
          model,
          tariff: picked.hash,
          maximumCents: preview.unitCents,
          label: model.slice(0, 40),
        },
      ],
    }
  }
  const profile = deps.profile()
  const entry = profile.ai.openrouter
  if (
    !entry ||
    entry.version !== terms.version ||
    entry.settings.eurPerUsd !== terms.eurPerUsd ||
    digest(JSON.stringify(['openrouter/v1', entry.grantId])) !== terms.accountHash
  )
    return empty
  return {
    ...empty,
    binding: terms,
    models: fanoutModels(profile),
    display: (m) =>
      channel === 'cloud'
        ? quotePrice({
            priceVersion: terms.priceVersion,
            channel,
            currency: 'EUR',
            eurPerUnit: '1',
            lines: [{ id: 'ai', quantity: 1, unitPrice: eurOfCents(m.maximumCents) }],
          }).maximumCents
        : m.maximumCents,
  }
}

export function questionPlan(task: store.Claimed) {
  const plan = z
    .object({
      models: z
        .array(
          z.object({
            provider: AiProviderKind,
            model: z.string(),
            maximumCents: z.int().positive(),
            tariff: z.string(),
          }),
        )
        .min(1),
      prompts: z.array(z.object({ text: z.string(), seed: z.string() })).min(1),
    })
    .safeParse(task.plan).data
  // Only stored cells prove delivery. A late invoice can settle a send
  // after lease expiry without delivering the corresponding answer.
  const delivered = z
    .int()
    .nonnegative()
    .max(task.sends.length)
    .parse(task.progress.delivered ?? 0)
  const exposed = z
    .int()
    .nonnegative()
    .max(delivered)
    .parse(task.progress.exposed ?? 0)
  return { plan, progress: { delivered, exposed } }
}

const connected = z.object({
  grantId: z.uuid(),
  priceVersion: z.int().positive(),
  priceHash: z.string(),
  model: z.string(),
  usd: z.string(),
})
type Settlement = { sale: string | null; cents: number; state: string }
export type QuestionResult = FanoutResult & {
  reason?: 'model_price'
  settle?: (saved: boolean) => Promise<Settlement | null>
}

type QuestionClient = Pick<
  NonNullable<Awaited<ReturnType<TextAccess['textClient']>>>,
  'open' | 'sendText' | 'part' | 'close'
>

// One signed price and one operation per question. After a crash only fetch and close.
export async function connectedQuestion(
  access: { textClient(id: string, collect: boolean): Promise<QuestionClient | null> } | undefined,
  binding: unknown,
  model: FanoutModel,
  data: { question: string; market: string; language: string },
  operation: string,
  resume: boolean,
  authorize: () => Promise<boolean>,
  current: () => Promise<boolean>,
  stored = false,
): Promise<QuestionResult> {
  const failed: QuestionResult = { state: 'failed', queries: [], costCents: 0, parts: [] }
  const terms = connected.parse(binding)
  if (terms.model !== model.model || terms.priceHash !== model.tariff) return failed
  const pending: QuestionResult = { ...failed, parts: [{ part: 0, costEur: null }] }
  const client = await access?.textClient(terms.grantId, resume)
  if (!client) return resume ? pending : failed
  if (!resume && !(await authorize())) return failed
  const settle = async (saved: boolean) => {
    try {
      const receipt = await client.close(operation, saved)
      if (receipt.state === 'pending') return null
      if (receipt.state === 'refused')
        return receipt.reason === 'unknown' ? { sale: null, cents: 0, state: 'failed' } : null
      if (receipt.chargedCents > model.maximumCents || (!saved && receipt.chargedCents)) return null
      return { sale: receipt.saleId, cents: receipt.chargedCents, state: receipt.state }
    } catch (error) {
      if (!(error instanceof RelayUnavailable)) throw error
      return null
    }
  }
  if (stored) return { ...failed, settle }
  try {
    if (!resume) {
      const open = await client.open({
        operation,
        product: 'text',
        supplier: 'openrouter',
        usd: terms.usd,
        maximumCents: model.maximumCents,
        priceVersion: terms.priceVersion,
      })
      if (open.state !== 'open') return { ...failed, settle }
    }
    if (!(await current())) return { ...failed, settle }
    const fetch = () => client.part({ action: 'fetch', operation, part: 1 }, current)
    let reply = resume
      ? await fetch()
      : await client.sendText(operation, 'text/questions', { ...data, priceHash: terms.priceHash })
    const until = Date.now() + 80_000
    while (reply.state === 'pending' && Date.now() < until) {
      await delay(500)
      if (!(await current())) break
      reply = await fetch()
    }
    if (reply.state === 'pending') return pending
    if (reply.state === 'failed' && reply.free && reply.reason)
      return { ...failed, reason: reply.reason, settle }
    const queries = reply.state === 'answered' ? statedQueries(reply.answer) : null
    if (!queries || !(await current())) return { ...failed, settle }
    return { ...failed, queries, state: queries.length ? 'stated' : 'no_search', settle }
  } catch (error) {
    if (!(error instanceof RelayUnavailable)) throw error
    return pending
  }
}
