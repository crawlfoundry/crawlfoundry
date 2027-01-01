import {
  ExplorationPreview,
  QuestionsOrder,
  QuestionsWish,
  type QuestionRun,
} from '@crawlfoundry/contracts/agent/ai-visibility'
import type { Payer } from '@crawlfoundry/contracts/agent/purchases'
import { ExplorationOrder, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import {
  purchaseCover,
  visibilityBrand,
  visibilityRuns,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { withinSchedules } from '../question-watch.ts'
import { checkMeasuredQuestions, saveMeasuredQuestions } from '../visibility-questions.ts'
import { decimal, scale, units } from '../amount.ts'
import { Fault } from '../fault.ts'
import { moduleCommand, purchaseCommand } from '../modules.ts'
import { orderKey, purchaseSource, shortPrice, type PurchaseDeps, type QuestionDesk } from './source.ts'

// Answers change from day to day. Asked again within one, they bring nothing new.
export const answersLast = 86_400_000
const validFor = 300_000

type Questions = QuestionRun['questions']
type Group = { questions: Questions; providers: VisibilityProvider[] }
type Priced = Awaited<ReturnType<QuestionDesk['priceRun']>>
type Run = { questions: Questions; price: Priced }

// An exploration keeps the receipt and answers, without creating a watched question.
export const ownModels = ({ questions: open }: PurchaseDeps) => {
  const desk = () => open?.() ?? notConfigured()
  return purchaseSource({
    kind: 'ai_visibility.exploration',
    input: ExplorationPreview,
    order: ExplorationOrder.extend({ providers: ExplorationPreview.shape.providers }),
    offer: ({ db, actor, site }, wish) =>
      moduleCommand('visibility', db, actor, site, async (tx, s) => {
        const { quote, lines } = await desk().priceExploration(tx, s, wish)
        const { approval, totalMaximumCents, priceVersion } = quote
        const { text, brand, market, language } = wish
        const cost = answerTotals(lines, totalMaximumCents + approval.externalMaximumCents)
        const { availableCents, coveredCents } = await purchaseCover(tx, s, totalMaximumCents)
        const short = coveredCents < totalMaximumCents || quote.availableCents < totalMaximumCents
        return {
          ...cost,
          exploration: { text, brand, market, language, models: quote.lines.map((line) => line.model) },
          certain: true as const,
          expiresAt: approval.expiresAt,
          reused: { count: 0, times: [] },
          running: [],
          quotes: [],
          needs: [],
          availableCents: cost.payer === 'wallet' ? availableCents : null,
          blocked: short ? ('balance' as const) : !quote.affordable ? ('limit' as const) : null,
          order: {
            ...wish,
            action: 'explorer-run' as const,
            confirmed: true as const,
            approval,
            request: approval.request,
            priceVersion,
            maximumCents: totalMaximumCents,
            profiles: quote.lines.map((line) => line.profile),
          },
        }
      }),
    accept: ({ db, actor, site }, order) =>
      purchaseCommand('visibility', db, actor, site, (tx, s) =>
        desk().acceptExploration(tx, s, actor, order),
      ),
  })
}

// Saved questions, asked now. One run holds the questions that go to the same assistants.
export const savedQuestions = ({ questions: open }: PurchaseDeps) => {
  const desk = () => open?.() ?? notConfigured()
  return purchaseSource({
    kind: 'ai_visibility.questions',
    input: QuestionsWish,
    order: QuestionsOrder,
    offer: ({ db, actor, site }, wish) =>
      moduleCommand('visibility', db, actor, site, async (tx, s) => {
        const { drafts } = wish
        const { groups, times, running } = drafts
          ? { groups: [all(wish)], times: [], running: [] }
          : await missing(tx, s, wish)
        if (
          drafts &&
          (drafts.length !== wish.questions.length ||
            new Set(drafts.map((draft) => draft.id)).size !== drafts.length ||
            drafts.some((draft, i) => draft.id !== wish.questions[i]?.prompt))
        )
          throw new Fault('invalid_request')
        if (
          drafts &&
          (
            await visibilityBrand.questions(
              tx,
              s,
              drafts.map((q) => q.id),
            )
          ).length
        )
          throw new Fault('conflict')
        if (drafts) await checkMeasuredQuestions(tx, s, drafts)
        const runs: Run[] = []
        // Without anything left to ask it still says who would pay.
        for (const { questions, providers } of groups.length ? groups : [all(wish)])
          runs.push({
            questions,
            price: await desk().priceRun(
              tx,
              s,
              questions,
              providers,
              drafts?.map((q) => q.language),
            ),
          })
        const cost = totals(runs)
        const buys = groups.length > 0
        const { availableCents, coveredCents } = await purchaseCover(tx, s, cost.maximumCents)
        const room = runs[0]?.price.roomCents ?? null
        const full = (room !== null && room < cost.maximumCents) || runs.some(({ price }) => !price.fits)
        const short = cost.payer === 'wallet' && coveredCents < cost.maximumCents
        return {
          ...cost,
          ...(!buys && { items: [], maximumCents: 0, supplierUsd: null }),
          certain: true as const,
          reused: { count: times.length, times },
          running,
          availableCents: cost.payer === 'wallet' ? availableCents : null,
          blocked: full ? ('limit' as const) : short ? ('balance' as const) : null,
          quotes: [],
          needs: runs.flatMap(({ price }) => price.needs),
          order: buys
            ? {
                ...(drafts && { drafts }),
                runs: runs.map(({ questions, price: { terms, cents } }) => ({
                  questions,
                  terms,
                  cents,
                })),
              }
            : null,
        }
      }),
    accept: ({ db, actor, site }, { runs, drafts }, key) =>
      purchaseCommand('visibility', db, actor, site, async (tx, s) => {
        // A running schedule reads new watched questions too, as far as its confirmed limit goes.
        const versions =
          drafts && (await withinSchedules(db, tx, s, () => saveMeasuredQuestions(tx, s, drafts))).result
        await stillOpen(tx, s, runs)
        for (const [n, { questions, ...run }] of runs.entries())
          await desk().startRun(tx, s, orderKey(key, 'run.' + String(n)), {
            ...run,
            questions: questions.map(({ prompt, version }) => ({
              prompt,
              version: versions?.get(prompt) ?? version,
            })),
          })
      }),
  })
}
// The website is locked now. Somebody may have asked the same since the preview.
async function stillOpen(tx: Tx, s: Scope, runs: QuestionRun[]) {
  const ids = runs.flatMap(({ questions }) => questions.map(({ prompt }) => prompt))
  const found = await visibilityRuns.asked(tx, s, ids, Date.now())
  const asked = new Set(
    found.flatMap(({ prompt, open }) => open.map(({ provider }) => prompt + provider)),
  )
  for (const { questions, terms } of runs)
    for (const { prompt } of questions)
      if (terms.lines.some(({ provider }) => asked.has(prompt + provider)))
        throw new Fault('conflict', { reason: 'already_bought' })
}
function notConfigured(): never {
  throw new Fault('not_configured')
}

const all = ({ questions }: QuestionsWish): Group => ({
  // Only counted or new. A new question gets its version when the purchase stores it.
  questions: questions.map(({ prompt }) => ({ prompt, version: 0 })),
  providers: questions[0]?.providers ?? [],
})
// What nobody answered within the last day and nobody asks right now.
async function missing(tx: Tx, s: Scope, { questions, fresh }: QuestionsWish) {
  const ids = questions.map(({ prompt }) => prompt)
  const found = await visibilityRuns.asked(tx, s, ids, Date.now() - answersLast)
  const known = new Map(found.map((row) => [row.prompt, row]))
  const groups = new Map<string, Group>()
  const times: number[] = []
  const running = new Set<string>()
  for (const { prompt, providers } of questions) {
    const row = known.get(prompt)
    if (!row) throw new Fault('not_found')
    const wanted = providers.filter((provider) => {
      const open = row.open.find((item) => item.provider === provider)
      const held = row.answers.find((item) => item.provider === provider)
      if (open) running.add(open.run)
      else if (held && !fresh) times.push(held.at)
      return !open && (fresh || !held)
    })
    if (!wanted.length) continue
    const key = wanted.toSorted().join()
    const group = groups.get(key) ?? { questions: [], providers: wanted }
    group.questions.push({ prompt, version: row.version })
    groups.set(key, group)
  }
  return { groups: [...groups.values()], times, running: [...running] }
}

function totals(runs: Run[]) {
  const lines = runs.flatMap(({ questions, price }) =>
    price.lines.map((line) => ({ ...line, count: questions.length })),
  )
  return answerTotals(
    lines,
    runs.reduce((sum, { price }) => sum + price.cents, 0),
  )
}
export function answerTotals(
  lines: (Priced['lines'][number] & { count: number })[],
  maximumCents: number,
) {
  const [payer = 'wallet', ...others] = new Set<Payer>(
    lines.flatMap((line) => (line.payer ? [line.payer] : [])),
  )
  // One purchase has one payer.
  if (others.length)
    throw new Fault('invalid_request', { fields: [{ path: 'providers', issue: 'several_payers' }] })
  let micros = 0
  const items = [...new Set(lines.map(({ provider }) => provider))].map((provider) => {
    const same = lines.filter((line) => line.provider === provider)
    const quantity = same.reduce((sum, { count }) => sum + count, 0)
    // Rounded as one sum, so the lines together never exceed the maximum.
    const before = Math.ceil(micros / 10_000)
    micros += (same[0]?.estimatedMicros ?? 0) * quantity
    return {
      item: 'answers_' + provider,
      quantity,
      unitPrice: shortPrice(same[0]?.usual ?? '0'),
      fee: null,
      cents: Math.ceil(micros / 10_000) - before,
    }
  })
  const supplierUsd = payer === 'supplier' ? mostUsd(lines, maximumCents) : null
  // The lines above name the usual price. What the maximum holds beyond it is a line of its own.
  const cents = maximumCents - Math.ceil(micros / 10_000)
  if (cents > 0)
    items.push({
      item: 'longer_answers',
      quantity: 1,
      unitPrice:
        supplierUsd === null ? decimal(BigInt(cents) * (scale / 100n)) : beyond(lines, supplierUsd),
      fee: null,
      cents,
    })
  return {
    ...{ payer, items, maximumCents, supplierUsd },
    expiresAt: Math.min(
      Date.now() + validFor,
      ...lines.flatMap(({ validUntil }) => (validUntil ? [validUntil] : [])),
    ),
  }
}
// The dollars that the usual prices leave below the most of the invoice.
function beyond(lines: { usual: string; count: number }[], mostUsd: string) {
  const usual = lines.reduce((sum, { usual, count }) => sum + units(usual) * BigInt(count), 0n)
  const rest = units(mostUsd) - usual
  return shortPrice(decimal(rest > 0n ? rest : 0n))
}
// Every answer at its maximum, as far as the limit in euros lets the run go.
function mostUsd(lines: (Priced['lines'][number] & { count: number })[], cents: number) {
  const whole = lines.reduce(
    (sum, { maximumUsd, count }) => sum + units(maximumUsd ?? '0') * BigInt(count),
    0n,
  )
  const rates = lines.flatMap(({ eurPerUsd }) => (eurPerUsd ? [units(eurPerUsd)] : []))
  const [rate = scale] = rates.toSorted((a, b) => (a < b ? -1 : 1))
  const within = (BigInt(cents) * scale * scale) / (rate * 100n) + 1n
  return shortPrice(decimal(whole < within ? whole : within))
}
