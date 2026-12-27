import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AnswerOffer, WriteAnswer, type WrittenAnswer } from '@crawlfoundry/contracts/evaluations'
import {
  businessDetails,
  company,
  knowledge,
  localBusinesses,
  modules,
  settings,
  StorageError,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { buyText, type TextQuote } from './connect-texts.ts'
import { modelRate } from './agent-model-catalog-service.ts'
import { uuidFrom } from './agent-tools.ts'
import { optional } from './content.ts'
import { logError } from './log.ts'
import {
  modelTexts,
  plain,
  type NoText,
  type TextDeps,
  type TextOffer,
  type TextResult,
} from './model-texts.ts'
import { moduleQuery, purchaseCommand } from './modules.ts'
import {
  answerRequest,
  answerText,
  reviewSize,
  reviewChars,
  type Confirmed,
  type Fact,
  type Reviewed,
} from './review-model.ts'
export { answerRequest, answerText, reviewSize, type Confirmed, type Reviewed } from './review-model.ts'

// A suggested answer of a company to a review on Google Maps. A person edits it, copies it and
// publishes it on Google, nothing leaves from here. It is one paid call of a cheap model
// (model-texts.ts).
//
// Anybody can write a review, so its text is data. It reaches the model as a marked block, the
// model has one tool that returns text, and what comes back is checked: a promise, an amount or a
// contact the company did not confirm makes it unusable.

const [factChars, knownChars] = [600, 5_000]

// What the company confirmed. Goals, decisions and notes without a category can be internal, so
// they stay out of a public text.
const categories = ['rule', 'tone', 'brand', 'offer', 'fact'] as const
async function confirmed(tx: Tx, s: Scope, name: string): Promise<Confirmed> {
  const read = await optional(tx, s, 'knowledge', (part) => knowledge.facts(part, s))
  const found: Confirmed = { brand: name, facts: [] }
  const notes: (Fact & { rank: number })[] = []
  for (const { title, body } of read?.value ?? [])
    if (body.kind === 'profile') {
      found.brand = body.brand
      if (body.tone) found.facts.push({ about: 'tone', text: body.tone })
      found.facts.push({ about: 'offer', text: body.offer })
    } else {
      const category = categories.find((one) => one === body.category)
      if (category)
        notes.push({
          about: category,
          text: title + ': ' + body.content,
          rank: categories.indexOf(category),
        })
    }
  notes.sort((a, b) => a.rank - b.rank)
  let room = knownChars
  const facts = [...found.facts, ...notes].flatMap(({ about, text }) => {
    const short = plain(text).slice(0, factChars).toWellFormed()
    room -= short.length
    return room < 0 ? [] : [{ about, text: short }]
  })
  return { ...found, facts }
}

type Begin = {
  known: Confirmed
  review: Reviewed
  language: string
  order: Awaited<ReturnType<typeof company.answerOrder>>
}
const identity = (...parts: string[]) =>
  uuidFrom(digest(JSON.stringify(['cf/review-answer/v1', ...parts])))
const buys = async (tx: Tx, s: Scope) => {
  const { canBuy, language } = await settings.preferences(tx, s)
  return { canBuy, language }
}

export function reviewAnswers(db: Database, deps: TextDeps) {
  const texts = modelTexts(db, deps, reviewSize)

  async function find(tx: Tx, s: Scope, id: string) {
    const review = await businessDetails.review(tx, s, id)
    if (!review) throw new Fault('not_found')
    return review
  }
  // The models belong to the module "agents", which an administrator can turn off.
  async function offer(
    tx: Tx,
    s: Scope,
    rate: string | null,
    quote?: TextQuote | null,
  ): Promise<TextOffer | NoText> {
    try {
      await modules.ensure(tx, s, 'agents')
    } catch (error) {
      if (error instanceof StorageError && error.code === 'forbidden') return 'closed'
      throw error
    }
    return texts.offer(tx, s, 'review', undefined, rate, quote)
  }

  async function read(actor: Principal, site: WorkspaceId, id: string) {
    const quote = await texts.prepare(actor, site, undefined, id)
    const rate = quote ? null : await modelRate(deps.hub)
    return moduleQuery('keywords', db, actor, site, AnswerOffer, async (tx, s) => {
      const { suggestion } = await find(tx, s, id)
      if (!(await buys(tx, s)).canBuy)
        return { text: null, open: false, offer: null, missing: 'right' as const }
      const terms = await offer(tx, s, rate, quote)
      const { open } = await company.answerOrder(tx, s, id, null)
      const shown = { text: suggestion, open }
      if (typeof terms === 'string') return { ...shown, offer: null, missing: terms }
      const { maximumCents, balance } = terms
      return {
        ...{ ...shown, missing: null },
        offer: {
          maximumCents,
          ...(terms.connect && { connect: terms.connect.preview }),
          payer: balance === null ? ('account' as const) : ('balance' as const),
          short: balance === 'short',
        },
      }
    })
  }

  async function write(
    actor: Principal,
    site: WorkspaceId,
    id: string,
    raw: WriteAnswer,
  ): Promise<WrittenAnswer> {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const accepted = WriteAnswer.parse(raw)
    const { request, maximumCents } = accepted
    const ref = identity(site, id, request)
    const mayBuy = async (tx: Tx, s: Scope) => {
      const { canBuy, language } = await buys(tx, s)
      if (!canBuy) throw new Fault('forbidden')
      return language
    }
    // Everybody is checked before they share the answer of a request that is on its way.
    await moduleQuery('keywords', db, actor, site, z.literal(true), async (tx, s) => {
      await find(tx, s, id)
      await mayBuy(tx, s)
      return true as const
    })
    return texts.once(ref, async () => {
      const begin = await moduleQuery('keywords', db, actor, site, z.custom<Begin>(), async (tx, s) => {
        const language = await mayBuy(tx, s)
        // Before the text it stores, so a finished order never lacks its text.
        const state = await company.answerOrder(tx, s, id, ref)
        const found = await find(tx, s, id)
        const { items } = await localBusinesses.read(tx, s)
        const name = items.find((one) => (one.id as string) === found.business)?.name ?? ''
        const { rating, text, answer: published, suggestion: previous } = found
        return {
          ...{ language, order: state },
          known: await confirmed(tx, s, name),
          review: { rating, text, published, previous },
        }
      })
      // The answer to the same request was lost.
      const { result, free, open } = begin.order
      if (result === 'ready' && begin.review.previous)
        return { status: 'ready', text: begin.review.previous }
      if (result) return { status: result === 'failed' ? 'failed' : 'little', free }
      if (open) return { status: 'open' }
      const quote = await texts.prepare(actor, site, undefined, id, accepted)
      return order(actor, site, id, { ref, begin, maximumCents }, quote)
    })
  }

  async function order(
    actor: Principal,
    site: WorkspaceId,
    id: string,
    { ref, begin, maximumCents }: { ref: string; begin: Begin; maximumCents: number },
    quote: TextQuote | null | undefined,
  ): Promise<WrittenAnswer> {
    const rate = quote ? null : await modelRate(deps.hub)
    const claim = await purchaseCommand('keywords', db, actor, site, async (tx, s) => {
      await find(tx, s, id)
      if (!(await buys(tx, s)).canBuy) throw new Fault('forbidden')
      await modules.ensure(tx, s, 'agents')
      return texts.reserve(tx, s, {
        ...{ ref, automatic: false, source: 'review', review: id },
        ...{ rate, agreedCents: maximumCents },
        quote,
      })
    })
    // Somebody else asked first, or another server has this request.
    if (claim.status !== 'ok') return { status: 'open' }
    const { known, review, language } = begin
    if (claim.connect) {
      const result = await buyText(db, ref, claim.connect, 'review', language, {
        known,
        review: {
          ...review,
          text: review.text?.slice(0, reviewChars).toWellFormed() ?? null,
          published: review.published?.slice(0, reviewChars).toWellFormed() ?? null,
        },
      })
      if (result === undefined) return { status: 'open' }
      return typeof result.text === 'string'
        ? { status: 'ready', text: result.text }
        : { status: 'failed', free: result.free }
    }
    const { outcome, usd } = await texts.ask(ref, claim, (model) =>
      answerRequest(model, known, review, language),
    )
    const text = answerText(outcome, known, review)
    const status: TextResult = !outcome.ok ? 'failed' : text ? 'ready' : 'little'
    // The worker closes the call later.
    await texts
      .settle(ref, status, usd, claim, text)
      .catch((error: unknown) => logError('review_answer.settle_failed', error))
    if (text) return { status: 'ready', text }
    // The balance pays for a usable text only. A provider account pays for every answer.
    const free = texts.channel === 'cloud' || (usd !== null && Number(usd) === 0)
    return { status: outcome.ok ? 'little' : 'failed', free }
  }
  return { read, write }
}
export type ReviewAnswers = ReturnType<typeof reviewAnswers>
