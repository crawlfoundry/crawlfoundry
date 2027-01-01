import { priceRefresh } from './agent-model-refresh.ts'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  StudyConfirm,
  StudyDetail,
  StudyIdea,
  StudyQuote,
  StudyText,
} from '@crawlfoundry/contracts/competitor-study'
import { AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import {
  competitorStudy as records,
  providerSettings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { requireAi } from './ai-display.ts'
import { maximumRequestUsd } from './agent-model-catalog.ts'
import { channelOf, modelRate } from './agent-model-catalog-service.ts'
import { modelTexts, textCharge, requestSize, type TextDeps, type TextHub } from './model-texts.ts'
import { purchaseCommand } from './modules.ts'
import { estimateTokens, platformGateway, platformProvider, usageUsd } from './providers/agent-models.ts'
import { purchaseSource, type PurchaseDeps, type PurchaseSource } from './purchases/source.ts'
import { wordingRequest, wordedStrategies } from './study/index.ts'

const Plan = StudyText.extend({
  price: AgentModelPrice,
  rate: z.string(),
  maximumCents: z.int().positive(),
  supplierCents: z.int().positive(),
  binding: z.string(),
  version: z.string(),
})
type Plan = z.infer<typeof Plan>
const size = { chars: 24000, tokens: 2100 }
const Ticket = z.strictObject({
  ref: z.uuid(),
  generation: z.uuid(),
  plan: Plan,
  ideas: StudyIdea.array().max(7),
})
type Offer = {
  status: StudyQuote['status']
  plan?: Plan
  unit?: string
  ideas?: number
  running?: string
}
async function detail(tx: Tx, s: Scope, id: string) {
  const row = await records.read(tx, s, 'detail', { id })
  if (!row) throw new Fault('not_found')
  return StudyDetail.parse(row)
}
async function pricing(db: Database, hub: TextHub | undefined) {
  return hub && channelOf(db) === 'selfhost' ? await modelRate(hub) : null
}
async function offer(
  db: Database,
  hub: TextHub | undefined,
  rate: string | null,
  tx: Tx,
  s: Scope,
  input: StudyText,
): Promise<Offer> {
  const { result } = await detail(tx, s, input.id)
  if (channelOf(db) !== 'selfhost' || (await records.textStep(tx, s, 'check', {})) !== true)
    return { status: 'closed' }
  if (!result?.ideas.length) return { status: 'setup' }
  const prior = await records.textStep(tx, s, 'reuse', input)
  if (prior === 'reused') return { status: 'reused' }
  if (prior === 'running') return { status: 'running', running: input.id }
  const entry = hub?.profile().ai.openrouter
  if (!hub || !rate || !entry) return { status: 'setup' }
  const terms = await modelTexts(db, { hub }, size).offer(tx, s, 'study', undefined, rate)
  if (typeof terms === 'string') return { status: terms }
  const {
    picked: { price },
    maximumCents,
    supplierCents,
  } = terms
  const binding = digest(JSON.stringify(providerSettings.priceBinding(entry)))
  const version = digest(
    JSON.stringify(result.ideas.map((i) => [i.id, i.target, i.kind, i.effort, i.confidence])),
  )
  const plan = Plan.parse({
    id: input.id,
    language: input.language,
    price,
    rate,
    maximumCents,
    supplierCents,
    binding,
    version,
  })
  return {
    status: 'ready',
    plan,
    unit: maximumRequestUsd(price, estimateTokens(size.chars), size.tokens),
    ideas: result.ideas.length,
  }
}
async function admit(
  db: Database,
  hub: TextHub,
  rate: string | null,
  tx: Tx,
  s: Scope,
  ref: string,
  plan: Plan,
) {
  const input = { id: plan.id, language: plan.language }
  await requireAi(tx)
  const fresh = await offer(db, hub, rate, tx, s, input)
  if (!isDeepStrictEqual(fresh.plan, plan)) throw new Fault('conflict')
  const reserved = await modelTexts(db, { hub }, size).reserve(tx, s, {
    ref,
    automatic: false,
    source: 'study',
    agreedCents: plan.maximumCents,
    rate,
  })
  if (
    reserved.status !== 'ok' ||
    !isDeepStrictEqual(reserved.picked.price, plan.price) ||
    (await records.textStep(tx, s, 'accept', { ...input, ref, plan })) !== true
  )
    throw new Fault('conflict')
}

export function studyTexts(db: Database, { hub }: TextDeps) {
  return {
    async preview(actor: Principal, site: WorkspaceId, raw: StudyText) {
      if (actor.kind !== 'session') throw new Fault('forbidden')
      const input = StudyText.parse(raw)
      const rate = await pricing(db, hub)
      return purchaseCommand('keywords', db, actor, site, async (tx, s) => {
        const { status, plan, unit, ideas } = await offer(db, hub, rate, tx, s, input)
        if (!plan) return StudyQuote.parse({ status, offer: null })
        const previewId = randomUUID(),
          expiresAt = Date.now() + 295000
        if (
          (await records.textStep(tx, s, 'preview', {
            ...input,
            ref: previewId,
            expires: expiresAt,
            plan,
          })) !== true
        )
          throw new Fault('conflict')
        return StudyQuote.parse({
          status,
          offer: {
            previewId,
            expiresAt,
            payer: 'supplier',
            currency: 'EUR',
            quantity: 1,
            ideas,
            unitPrice: unit,
            supplierUsd: unit,
            feeCents: 0,
            maximumCents: plan.maximumCents,
            availableCents: null,
            unchangedFree: true,
            priceVersion: plan.price.version,
          },
        })
      })
    },
    async confirm(actor: Principal, site: WorkspaceId, raw: StudyConfirm) {
      if (actor.kind !== 'session') throw new Fault('forbidden')
      const { id, language, previewId: ref, maximumCents } = StudyConfirm.parse(raw)
      const rate = await pricing(db, hub)
      return purchaseCommand('keywords', db, actor, site, async (tx, s) => {
        const held = await records.textStep(tx, s, 'load', { id, language, ref, maximumCents })
        if (held !== 'known') {
          const plan = Plan.safeParse(held).data
          if (!plan || plan.maximumCents !== maximumCents) {
            // A run nobody here knows is not found, whatever preview came along.
            await detail(tx, s, id)
            throw new Fault('conflict')
          }
          await admit(db, hub, rate, tx, s, ref, plan)
        }
        return detail(tx, s, id)
      })
    },
  }
}

export function studyTextSource({ knowledgeHub: hub }: PurchaseDeps): PurchaseSource {
  return purchaseSource({
    kind: 'competitors.wording',
    input: StudyText,
    order: Plan,
    offer: async ({ db, actor, site }, input) => {
      const rate = await pricing(db, hub)
      return purchaseCommand('keywords', db, actor, site, async (tx, s) => {
        const { plan, unit, status, running } = await offer(db, hub, rate, tx, s, input)
        const maximumCents = plan?.maximumCents ?? 0
        return {
          payer: 'supplier' as const,
          certain: true as const,
          eurPerUsd: rate ?? undefined,
          ...(status === 'closed' || status === 'setup' || status === 'limit' || status === 'account'
            ? { unavailable: status }
            : {}),
          items: unit
            ? [{ item: 'study_wording', quantity: 1, unitPrice: unit, fee: null, cents: maximumCents }]
            : [],
          running: running ? [running] : [],
          reused: { count: status === 'reused' ? 1 : 0, times: [] },
          maximumCents,
          supplierUsd: unit ?? null,
          availableCents: null,
          blocked: status === 'limit' ? ('limit' as const) : null,
          expiresAt: Date.now() + 295000,
          quotes: [],
          needs: [],
          order: plan ?? null,
        }
      })
    },
    accept: async ({ db, actor, site }, plan, id) => {
      if (!hub) throw new Fault('unavailable')
      const rate = await pricing(db, hub)
      await purchaseCommand('keywords', db, actor, site, (tx, s) =>
        admit(db, hub, rate, tx, s, id, plan),
      )
    },
  })
}

export async function processStudyText(
  db: Database,
  deps: TextDeps,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted || channelOf(db) !== 'selfhost') return false
  const ticket = Ticket.nullable().parse(await records.wording(db, 'next', {}))
  if (!ticket) return false
  const { ref, generation, plan, ideas } = ticket
  const finish = async (usd: string | null, answer: string | null, changed = false) => {
    const cost = textCharge('selfhost', plan.rate, usd, plan)
    const variants = wordedStrategies(ideas, plan.language, answer)
    const ok = variants.length > 0 && variants.every((v) => v.source === 'model')
    const words = ok
      ? Object.fromEntries(variants.map((v) => [v.id, { ...v.text, wording: 'model' }]))
      : undefined
    await records.wording(db, 'finish', {
      ref,
      generation,
      cost,
      words,
      reason: ok ? null : changed ? 'model_price' : 'invalid_response',
    })
    return true
  }
  if (!ideas.length || signal.aborted) return finish('0', null)
  const rate = await modelRate(deps.hub)
  const entry = deps.hub.profile().ai.openrouter
  if (
    rate !== plan.rate ||
    !entry ||
    digest(JSON.stringify(providerSettings.priceBinding(entry))) !== plan.binding
  )
    return finish('0', null)
  const gateway = platformGateway(() => deps.hub.profile(), deps.send, priceRefresh(db.entry, deps.send))
  const { price } = plan
  const opened = gateway.open({ provider: platformProvider, model: price.model, price })
  const { messages, maximumOutputTokens } = wordingRequest(ideas, plan.language)
  const request = { model: price.model, tools: [], messages, maxOutputTokens: maximumOutputTokens }
  if (!opened || requestSize(request) > size.chars || maximumOutputTokens > size.tokens)
    return finish('0', null)
  const result = await opened.client
    .chat(
      request,
      async () => !signal.aborted && (await records.wording(db, 'send', { ref, generation })) === true,
    )
    .catch(() => ({ ok: false as const, confirmedUnbilled: false, reason: undefined }))
  if (!result.ok)
    return finish(result.confirmedUnbilled ? '0' : null, null, result.reason === 'model_price')
  return finish(
    result.usage ? usageUsd(price, result.usage) : null,
    result.toolCalls.length ? null : result.text,
  )
}
