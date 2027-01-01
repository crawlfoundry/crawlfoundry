import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  LabBuy,
  PurchasePreview,
  labLimits,
  type LabInput,
  type LabView,
} from '@crawlfoundry/contracts/answer-lab'
import {
  agentPurchases,
  answerLab as records,
  providerSettings,
  settings,
  spendLimits,
  type Database,
  LabPlan,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { digest, Fault } from './access.ts'
import { maximumRequestUsd, priceProof } from './agent-model-catalog.ts'
import { modelRate } from './agent-model-catalog-service.ts'
import { decimal, eurOfUsd, units } from './amount.ts'
import { labPassages, labRequest } from './answer-lab-answers.ts'
import { labText } from './passages.ts'
import { modelTexts, type TextDeps, type TextHub } from './model-texts.ts'
import { purchaseCommand } from './modules.ts'
import { estimateTokens } from './providers/agent-models.ts'
import { purchaseSource, type Offered, type PurchaseDeps } from './purchases/source.ts'

const kind = 'ai_visibility.lab'
const purpose = 'answer_lab'
type Offer = Offered<LabPlan> & { quantity?: number; chars?: number }

export const labChannel = (db: Pick<Database, 'serviceMode'>) =>
  (db.serviceMode ?? 'selfhost') === 'selfhost' ? 'selfhost' : 'closed'
const size = (chars: number, groups: number) => ({ chars, groups, tokens: labLimits.outputTokens })

export function labBinding(hub: TextHub) {
  const account = hub.profile().ai.openrouter
  return account && digest(JSON.stringify(providerSettings.priceBinding(account)))
}

function selected(view: LabView, buy: LabBuy) {
  if (view.revision !== buy.revision || !['ready', 'partial', 'stopped'].includes(view.state))
    throw new Fault('conflict')
  const rows = labPassages(view.proof, buy.purpose)
  const ids = new Set(
    view.proof
      .filter((row) => row.selected && (buy.purpose === 'answers' || row.own))
      .map((row) => row.id),
  )
  if (
    ids.size !== rows.length ||
    rows.length > labLimits.selected ||
    rows.some((row) => row.at + (row.own ? 90 : 1) * 86_400_000 <= Date.now())
  )
    throw new Fault('conflict')
  for (const group of Map.groupBy(
    view.proof.filter((row) => row.selected),
    (row) => row.search,
  ).values()) {
    if (
      group.length > 4 ||
      [...Map.groupBy(group, (row) => row.page).values()].some((list) => list.length > 2)
    )
      throw new Fault('conflict')
  }
  return rows
}

export function labDigest(
  buy: LabBuy,
  question: string,
  searches: LabView['searches'],
  rows: LabView['proof'],
  binding: string,
  priceHash: string,
) {
  return digest(
    JSON.stringify([
      1,
      buy.id,
      buy.revision,
      buy.purpose,
      question,
      binding,
      priceHash,
      searches.map((row) => [row.text, row.origin]),
      rows
        .map((row) =>
          JSON.stringify([row.id, row.version, row.page, row.own, row.from, row.to, row.quote]),
        )
        .sort(),
    ]),
  )
}

export function labChars(request: ReturnType<typeof labRequest>) {
  // Upper bound even when a token represents just one UTF-8 byte.
  return 3 * Buffer.byteLength(JSON.stringify([request.messages, request.tools]))
}

async function quote(
  db: Database,
  tx: Tx,
  s: Scope,
  hub: TextHub | undefined,
  rate: string | null,
  buy: LabBuy,
): Promise<Offer> {
  const empty: Offer = {
    payer: 'supplier',
    certain: true,
    items: [],
    reused: { count: 0, times: [] },
    running: [],
    maximumCents: 0,
    supplierUsd: null,
    availableCents: null,
    blocked: null,
    expiresAt: Date.now() + 295_000,
    quotes: [],
    needs: [],
    order: null,
  }
  const view = await records.read(tx, s, { id: buy.id })
  if (!view) throw new Fault('not_found')
  if (labChannel(db) === 'closed' || (await agentPurchases.throughConnect(tx, 'answers')))
    return { ...empty, unavailable: 'closed' }
  const binding = hub && labBinding(hub)
  if (!binding || !hub || !rate) return { ...empty, unavailable: 'setup' }
  const rows = selected(view, buy)
  if (!rows.some((row) => row.own) || !labText(view.question)) return { ...empty, unavailable: 'little' }
  const request = labRequest('', buy.purpose, view.question, view.searches, rows, 1)
  const chars = labChars(request)
  const offer = (n: number) =>
    modelTexts(db, { hub }, size(chars, n)).offer(tx, s, purpose, undefined, rate)
  const first = await offer(1)
  if (typeof first === 'string') return { ...empty, unavailable: first }
  if (estimateTokens(chars) + labLimits.outputTokens > first.picked.entry.contextTokens)
    throw new Fault('limit_reached')
  const model = first.picked.price.model
  const previous = view.orderId && (await records.preview(tx, s, view.orderId))
  const reuse =
    previous &&
    previous.model === model &&
    previous.purpose === buy.purpose &&
    previous.digest === labDigest(buy, view.question, view.searches, rows, binding, first.picked.hash)
      ? buy.purpose === 'rewrite'
        ? Number(!!view.rewrite)
        : new Set(
            view.trials
              .filter((row) => row.part <= buy.count && !row.reason && row.sentences.length)
              .map((row) => row.part),
          ).size
      : 0
  const quantity = buy.count - reuse
  empty.reused = { count: reuse, times: reuse ? [view.at] : [] }
  if (!quantity) return empty
  const terms = quantity === 1 ? first : await offer(quantity)
  if (typeof terms === 'string') return { ...empty, unavailable: terms }
  const { picked, maximumCents } = terms
  if (picked.hash !== first.picked.hash) throw new Fault('conflict')
  const room = await spendLimits.purchase(tx, s, maximumCents, 'visibility')
  const unitPrice = maximumRequestUsd(picked.price, estimateTokens(chars), labLimits.outputTokens)
  const expiresAt = Math.min(
    empty.expiresAt,
    ...rows.map((row) => row.at + (row.own ? 90 : 1) * 86_400_000),
  )
  const plan = LabPlan.parse({
    ...buy,
    digest: labDigest(buy, view.question, view.searches, rows, binding, picked.hash),
    model,
    priceHash: picked.hash,
    price: picked.price,
    rate,
    channel: 'selfhost',
    maximumCents,
    expiresAt,
  })
  return {
    ...empty,
    expiresAt,
    maximumCents,
    quantity,
    chars,
    eurPerUsd: rate,
    supplierUsd: decimal(units(unitPrice) * BigInt(quantity)),
    items: [
      {
        item: buy.purpose === 'answers' ? 'lab_answer' : 'lab_rewrite',
        quantity,
        unitPrice,
        unitEur: eurOfUsd(unitPrice, rate),
        fee: null,
        cents: maximumCents,
      },
    ],
    limit: room.limit,
    blocked: room.blocked ? 'limit' : null,
    order: plan,
  }
}

async function admit(
  db: Database,
  tx: Tx,
  s: Scope,
  queue: Database['queue'],
  hub: TextHub | undefined,
  rate: string | null,
  key: string,
  original: LabPlan,
) {
  const stored = LabPlan.safeParse(original).data
  if (!stored || !hub || !rate || stored.expiresAt <= Date.now() || labChannel(db) === 'closed')
    throw new Fault('conflict')
  const { id, revision, purpose: use, count, maximumCents } = stored
  const fresh = await quote(db, tx, s, hub, rate, { id, revision, purpose: use, count })
  if (fresh.blocked) throw new Fault('limit_reached')
  if (!fresh.order || !isDeepStrictEqual({ ...fresh.order, expiresAt: stored.expiresAt }, stored))
    throw new Fault('conflict')
  const { chars, quantity } = fresh
  const binding = labBinding(hub)
  if (!chars || !quantity || !binding) throw new Fault('conflict')
  const claim = await modelTexts(db, { hub }, size(chars, quantity)).reserve(tx, s, {
    source: purpose,
    ref: key,
    automatic: false,
    agreedCents: maximumCents,
    rate,
  })
  if (
    claim.status !== 'ok' ||
    claim.maximumCents !== maximumCents ||
    priceProof(claim.picked.price).hash !== stored.priceHash ||
    labBinding(hub) !== binding
  )
    throw new Fault('conflict')
  return records.admit(tx, s, queue, key, stored)
}

const pricing = (db: Database, hub?: TextHub) =>
  hub && labChannel(db) === 'selfhost' ? modelRate(hub) : null

export const labSource = ({ knowledgeHub: hub }: PurchaseDeps) =>
  purchaseSource({
    kind,
    input: LabBuy,
    order: LabPlan,
    async offer({ db, actor, site }, input) {
      const rate = await pricing(db, hub)
      return purchaseCommand('visibility', db, actor, site, (tx, s) =>
        quote(db, tx, s, hub, rate, input),
      )
    },
    async accept({ db, actor, site }, plan, id) {
      const rate = await pricing(db, hub)
      await purchaseCommand('visibility', db, actor, site, (tx, s, queue) =>
        admit(db, tx, s, queue, hub, rate, id, plan),
      )
    },
  })

export function labPurchases(db: Database, deps?: TextDeps) {
  const hub = deps?.hub
  const session = async (tx: Tx, s: Scope, actor: Principal) => {
    if (actor.kind !== 'session' || !(await settings.preferences(tx, s)).canBuy)
      throw new Fault('forbidden')
  }
  return {
    async preview(actor: Principal, site: WorkspaceId, buy: LabBuy) {
      const rate = await pricing(db, hub)
      return purchaseCommand('visibility', db, actor, site, async (tx, s) => {
        await session(tx, s, actor)
        const offer = await quote(db, tx, s, hub, rate, buy)
        const previewId = offer.order && !offer.blocked ? randomUUID() : null
        if (previewId && offer.order && !(await records.preview(tx, s, previewId, offer.order)))
          throw new Fault('conflict')
        const { count, times } = offer.reused
        const at = times[0] ? instant(times[0]) : null
        return PurchasePreview.parse({
          kind,
          previewId,
          reason: null,
          budget: null,
          missingCents: null,
          link: null,
          schedule: null,
          state: offer.blocked
            ? 'limit_reached'
            : offer.unavailable
              ? 'check_unavailable'
              : previewId
                ? 'ready'
                : 'nothing_to_buy',
          unavailable: offer.unavailable,
          payer: offer.payer,
          currency: 'EUR',
          items: offer.items,
          blocked: offer.blocked,
          limit: offer.limit,
          reused: { count, oldestAt: at, newestAt: at },
          running: offer.running,
          maximumCents: offer.maximumCents,
          expectedCents: offer.maximumCents,
          supplierUsd: offer.supplierUsd,
          availableCents: null,
          expiresAt: previewId ? instant(offer.expiresAt) : null,
        })
      })
    },
    async confirm(actor: Principal, site: WorkspaceId, input: LabInput['confirm']) {
      const rate = await pricing(db, hub)
      return purchaseCommand('visibility', db, actor, site, async (tx, s, queue) => {
        await session(tx, s, actor)
        const plan = await records.preview(tx, s, input.previewId)
        if (!plan || plan.maximumCents !== input.maximumCents) throw new Fault('conflict')
        const view = await records.read(tx, s, { id: plan.id })
        if (view?.orderId === input.previewId) return view
        return admit(db, tx, s, queue, hub, rate, input.previewId, plan)
      })
    },
  }
}
