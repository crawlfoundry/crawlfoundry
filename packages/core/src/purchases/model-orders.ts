import { z } from 'zod'
import { PackageId } from '@crawlfoundry/contracts/access'
import { StartQuote } from '@crawlfoundry/contracts/agents'
import { AgentStartReason } from '@crawlfoundry/contracts/reasons'
import { WriteCompanyBrief } from '@crawlfoundry/contracts/company'
import { TextConsent } from '@crawlfoundry/contracts/connect-installation'
import { buyText, collectText, quoteText, type TextQuote } from '../connect-texts.ts'
import { RelayUnavailable } from '../connect-relay/client.ts'
import { reviewChars } from '../review-model.ts'
import {
  agentPurchases,
  company,
  modules,
  providerSettings,
  purchaseCover,
  settings,
  type Database,
  type Tx,
  type Scope,
} from '@crawlfoundry/database'
import { digest, Fault } from '../access.ts'
import { decimal, scale, units } from '../amount.ts'
import { startTask } from '../agent-task-start.ts'
import { channelOf, modelRate } from '../agent-model-catalog-service.ts'
import { maximumRequestUsd } from '../agent-model-catalog.ts'
import { estimateTokens } from '../providers/agent-models.ts'
import {
  briefForDraft,
  briefLines,
  briefRequest,
  briefSize,
  draftPage,
  keepBrief,
} from '../company-brief.ts'
import { answerRequest, answerText, reviewForDraft, reviewSize } from '../review-answers.ts'
import { modelTexts, textResult, type TextDeps } from '../model-texts.ts'
import { purchaseCommand } from '../modules.ts'
import { purchaseSource, type PurchaseDeps, type Offered, type PurchaseCall } from './source.ts'

const unused = {
  running: [],
  reused: { count: 0, times: [] },
  quotes: [],
  needs: [],
  certain: true as const,
}
const until = () => Date.now() + 295000
const euros = (cents: number) => decimal((BigInt(cents) * scale) / 100n)
function closed(db: Database, unavailable: Offered<never>['unavailable']): Offered<never> {
  return {
    ...unused,
    unavailable,
    order: null,
    items: [],
    maximumCents: 0,
    supplierUsd: null,
    availableCents: null,
    blocked: null,
    expiresAt: until(),
    payer: db.serviceMode === 'cloud' ? 'wallet' : channelOf(db) === 'connect' ? 'connect' : 'supplier',
  }
}
const Task = z.strictObject({ packageId: PackageId })
export function agentStart({ agentCatalog }: PurchaseDeps) {
  return purchaseSource({
    kind: 'actions.start',
    input: Task,
    order: Task.extend({ terms: StartQuote }),
    async offer({ db, actor, site }, { packageId }) {
      if (db.serviceMode === 'cloud' && actor.kind !== 'session')
        throw new Fault('forbidden', { reason: 'start_forbidden' })
      const terms = await startTask(db, actor, site, packageId, { quote: true }, agentCatalog).catch(
        (error: unknown) => {
          if (
            error instanceof Fault &&
            (error.code === 'conflict' ||
              error.code === 'unavailable' ||
              error.code === 'spending_limit' ||
              (error.code === 'forbidden' && error.details.reason === 'payer'))
          ) {
            const reason = AgentStartReason.safeParse(error.details.reason)
            if (reason.success) return reason.data
          }
          throw error
        },
      )
      if (typeof terms === 'string') return closed(db, terms)
      if ('status' in terms) throw new Fault('conflict')
      if (terms.reason) return closed(db, terms.reason)
      const { maximumCents, direct, connect, availableCents } = terms
      const rate = direct && units(direct.eurPerUsd)
      const supplierUsd = rate ? decimal((units(euros(maximumCents)) * scale + rate - 1n) / rate) : null
      return {
        ...unused,
        payer: direct ? ('supplier' as const) : connect ? ('connect' as const) : ('wallet' as const),
        maximumCents,
        availableCents,
        supplierUsd,
        eurPerUsd: direct?.eurPerUsd,
        blocked: null,
        items: [
          {
            item: 'agent_run',
            quantity: 1,
            unitPrice: supplierUsd ?? euros(maximumCents),
            fee: null,
            cents: maximumCents,
          },
        ],
        expiresAt: direct?.expiresAt ?? connect?.expiresAt ?? until(),
        order: { packageId, terms },
      }
    },
    async accept({ db, actor, site }, { packageId, terms }, key) {
      if (db.serviceMode === 'cloud' || terms.wallet)
        throw new Fault('forbidden', { reason: 'start_forbidden' })
      if (actor.kind === 'session') throw new Fault('forbidden')
      const approval = ({
        expiresAt,
        proof,
      }: NonNullable<typeof terms.direct> | NonNullable<typeof terms.connect>) => ({ expiresAt, proof })
      const result = await startTask(
        db,
        actor,
        site,
        packageId,
        {
          key,
          maximumCents: terms.maximumCents,
          ...(terms.direct && { direct: approval(terms.direct) }),
          ...(terms.connect && { connect: approval(terms.connect) }),
        },
        agentCatalog,
      )
      if (
        !('status' in result) ||
        result.status !== 'requested' ||
        !result.wakeId ||
        result.agentId !== terms.agentId
      )
        throw new Fault('conflict')
    },
  })
}

export const Reply = z.strictObject({ reviewId: z.uuid() })
export const Brief = z.strictObject({
  language: WriteCompanyBrief.shape.language,
  source: WriteCompanyBrief.shape.source,
})
const Draft = z.union([Reply, Brief])
type Draft = z.infer<typeof Draft>
const Terms = z.strictObject({
  draft: Draft,
  hash: z.string(),
  rate: z.string().nullable(),
  maximumCents: z.int(),
  binding: z.string(),
  remote: z.strictObject({ request: z.uuid(), connect: TextConsent }).optional(),
})
const sourceOf = (input: Draft) => ('reviewId' in input ? 'review' : input.source.kind)
const sizeOf = (input: Draft) => ('reviewId' in input ? reviewSize : briefSize)
function binding({ hub }: TextDeps) {
  const entry = hub.profile().ai.openrouter
  if (!entry) throw new Fault('unavailable')
  return digest(JSON.stringify(providerSettings.priceBinding(entry)))
}
async function prepare(tx: Tx, s: Scope, input: Draft) {
  await modules.ensure(tx, s, 'agents')
  if ('reviewId' in input) {
    const { language } = await settings.preferences(tx, s)
    return { kind: 'review' as const, language, ...(await reviewForDraft(tx, s, input.reviewId)) }
  }
  return { kind: 'brief' as const, ...(await briefForDraft(tx, s, input)) }
}
async function remoteOffer(
  { db, site, actor }: PurchaseCall,
  draft: Draft,
  access: PurchaseDeps['textAccess'],
  accepted?: z.infer<typeof Terms>['remote'],
) {
  const connected = await db.read(actor, (tx) => agentPurchases.throughConnect(tx, 'answers'))
  if (!connected) {
    if (accepted) throw new Fault('conflict')
    return undefined
  }
  if (!access || channelOf(db) !== 'selfhost') return null
  try {
    return (
      (await quoteText(
        db,
        access,
        actor,
        site,
        sizeOf(draft),
        undefined,
        'reviewId' in draft ? draft.reviewId : undefined,
        accepted,
      )) ?? null
    )
  } catch (error) {
    if (error instanceof RelayUnavailable) return null
    throw error
  }
}
function draftSource({ knowledgeHub: hub, textSend: send, textAccess }: PurchaseDeps, reply: boolean) {
  const feature = reply ? 'keywords' : 'knowledge'
  return purchaseSource({
    kind: reply ? 'local.answer' : 'knowledge.brief',
    input: reply ? Reply : Brief,
    order: Terms,
    async offer({ db, actor, site }, draft) {
      await purchaseCommand(feature, db, actor, site, (tx, s) => prepare(tx, s, draft))
      const quote = await remoteOffer({ db, actor, site }, draft, textAccess)
      if (quote === null) return { ...closed(db, 'closed'), payer: 'connect' as const }
      if (!hub) return closed(db, 'setup')
      const deps = { hub, send }
      const rate = quote ? null : await modelRate(hub)
      const size = sizeOf(draft)
      const texts = modelTexts(db, deps, size)
      return purchaseCommand(feature, db, actor, site, async (tx, s) => {
        const data = await prepare(tx, s, draft)
        if (
          data.kind === 'review' &&
          'reviewId' in draft &&
          (await company.answerOrder(tx, s, draft.reviewId, null)).open
        )
          return closed(db, 'busy')
        if (data.kind === 'brief' && data.saved)
          return { ...closed(db, undefined), reused: { count: 1, times: [] } }
        if (data.kind === 'brief' && !data.content && sourceOf(draft) !== 'address')
          return closed(db, 'little')
        const terms = await texts.offer(tx, s, sourceOf(draft), undefined, rate, quote)
        if (typeof terms === 'string') return closed(db, terms)
        if (!rate && !quote) return closed(db, 'setup')
        const { picked, maximumCents } = terms
        const wallet = texts.channel === 'cloud'
        const supplierUsd =
          wallet || quote
            ? null
            : maximumRequestUsd(picked.price, estimateTokens(size.chars), size.tokens)
        return {
          ...unused,
          payer: quote ? ('connect' as const) : wallet ? ('wallet' as const) : ('supplier' as const),
          eurPerUsd: rate ?? undefined,
          supplierUsd,
          maximumCents,
          availableCents: quote
            ? quote.hiddenBudget
              ? null
              : quote.preview.availableCents
            : wallet
              ? (await purchaseCover(tx, s, maximumCents)).availableCents
              : null,
          items: [
            {
              item: reply ? 'review_answer' : 'company_brief',
              quantity: 1,
              unitPrice: supplierUsd ?? euros(maximumCents),
              fee: null,
              cents: maximumCents,
            },
          ],
          blocked: terms.balance === 'short' ? ('balance' as const) : null,
          expiresAt: quote?.preview.expiresAt ?? until(),
          order: {
            draft,
            hash: picked.hash,
            rate,
            maximumCents,
            binding: quote?.link.grantId ?? binding(deps),
            ...(quote && {
              remote: {
                request: quote.preview.request,
                connect: {
                  proof: quote.preview.proof,
                  expiresAt: quote.preview.expiresAt,
                  confirmed: true as const,
                },
              },
            }),
          },
        }
      })
    },
    async accept(call, order, ref) {
      if (!hub || call.actor.kind === 'session' || reply !== 'reviewId' in order.draft)
        throw new Fault('forbidden')
      const deps = { hub, send }
      const quote = await remoteOffer(call, order.draft, textAccess, order.remote)
      if (quote === null || !!order.remote !== !!quote) throw new Fault('conflict')
      if (
        quote
          ? quote.link.grantId !== order.binding
          : binding(deps) !== order.binding || (await modelRate(hub)) !== order.rate
      )
        throw new Fault('conflict')
      return reserve(call, order, deps, ref, quote)
    },
  })
}
async function reserve(
  { db, actor, site }: PurchaseCall,
  order: z.infer<typeof Terms>,
  deps: TextDeps,
  ref: string,
  quote?: TextQuote,
) {
  const { draft, maximumCents, rate } = order
  const size = sizeOf(draft)
  const review = 'reviewId' in draft ? draft.reviewId : undefined
  return purchaseCommand(review ? 'keywords' : 'knowledge', db, actor, site, async (tx, s) => {
    const data = await prepare(tx, s, draft)
    if (data.kind === 'brief' && data.saved) throw new Fault('conflict')
    const claim = await modelTexts(db, deps, size).reserve(tx, s, {
      ref,
      automatic: false,
      source: sourceOf(draft),
      ...(review && { review }),
      quote,
      ...(data.kind === 'brief' && { destination: { note: data.note, language: data.language } }),
      rate,
      agreedCents: maximumCents,
    })
    if (claim.status !== 'ok' || claim.picked.hash !== order.hash || claim.maximumCents !== maximumCents)
      throw new Fault('conflict')
    return async (real: Database) => {
      const texts = modelTexts(real, deps, size)
      if (quote && !(await company.textCurrent(real, actor, ref))) {
        await collectText(real, quote.client, ref, review ? 'review' : 'brief', { state: 'failed' })
        return
      }
      if (data.kind === 'review') {
        const { known, review, language } = data
        if (quote) {
          await buyText(real, actor, ref, quote, 'review', language, {
            known,
            review: {
              ...review,
              text: review.text?.slice(0, reviewChars).toWellFormed() ?? null,
              published: review.published?.slice(0, reviewChars).toWellFormed() ?? null,
            },
          })
          return
        }
        const { outcome, usd } = await texts.ask(ref, claim, (model) =>
          answerRequest(model, known, review, language),
        )
        const text = answerText(outcome, known, review)
        await texts.settle(ref, textResult(outcome, !!text), usd, claim, text)
        return
      }
      const page =
        'source' in draft && draft.source.kind === 'address'
          ? await draftPage(real, actor, site, draft.source.url, ref).catch(() => undefined)
          : undefined
      const content = page ? { kind: 'page' as const, data: page } : data.content
      if (!content) {
        if (quote) await collectText(real, quote.client, ref, 'brief', { state: 'failed' })
        else await texts.settle(ref, 'little', '0', claim)
        return
      }
      const language = page?.lang ?? data.language
      if (quote) {
        await buyText(real, actor, ref, quote, 'brief', language, content)
        return
      }
      const { outcome, usd } = await texts.ask(ref, claim, (model) =>
        briefRequest(model, content, language),
      )
      const lines = briefLines(outcome)
      await texts.settle(ref, textResult(outcome, !!lines), usd, claim)
      if (lines) await keepBrief(real, actor, site, data.state, lines, language)
    }
  })
}
export const companyDraft = (deps: PurchaseDeps) => draftSource(deps, false)
export const answerDraft = (deps: PurchaseDeps) => draftSource(deps, true)
