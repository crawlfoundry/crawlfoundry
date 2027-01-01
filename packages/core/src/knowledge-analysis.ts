import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { PagePath, PublicHttpsOrigin } from '@crawlfoundry/contracts/fetch'
import {
  AnalysisInput,
  AnalysisLookup,
  AnalysisPreview,
  AnalysisStatus,
  PageChoice,
  PageGroup,
  type AnalysisRun,
  CancelAnalysis,
  StartAnalysis,
} from '@crawlfoundry/contracts/website-knowledge'
import {
  company,
  marketAccess,
  providerSettings,
  purchaseCover,
  settings,
  websiteKnowledge as records,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { requireAi } from './ai-display.ts'
import { maximumRequestUsd } from './agent-model-catalog.ts'
import { modelRate } from './agent-model-catalog-service.ts'
import { decimal, eurOfUsd, units } from './amount.ts'
import type { TextAccess, TextQuote } from './connect-texts.ts'
import { modelTexts, textPrice, type TextHub } from './model-texts.ts'
import { moduleCommand, moduleQuery, purchaseCommand } from './modules.ts'
import { estimateTokens } from './providers/agent-models.ts'
import { groupSize, websiteLanguage } from './knowledge-text.ts'
import { purchaseSource, type PurchaseDeps } from './purchases/source.ts'
export { groupSize } from './knowledge-text.ts'

const size = (pages: number) => ({ ...groupSize, groups: Math.ceil(pages / 10) })
type Input = z.output<typeof AnalysisInput>
type Status = z.output<typeof AnalysisPreview>['status']
type Terms = {
  status: Status
  pages: number
  choices: PageChoice[]
  running: string[]
  price?: {
    connect?: TextQuote
    plan: records.Plan
    unitPrice: string
    supplierUsd: string | null
    availableCents: number | null
    expiresAt: number
  }
}

// Imprint and privacy are written for lawyers. A cart, a search or a sign-in says nothing at all.
const silent =
  /\/(impressum|imprint|legal(-notice)?|datenschutz[\w-]*|privacy([-_]policy)?|agb|terms[\w-]*|widerruf[\w-]*|cookies?([-_][\w-]*)?|warenkorb|cart|basket|kasse|checkout|login|log-in|anmelden|registrieren|register|mein-konto|my-account|account|konto|suche|search|merkliste|wishlist)(\.\w+)?\/?$/i
const telling = (paths: string[]) =>
  [...new Set(paths)].filter((path) => PagePath.safeParse(path).success && !silent.test(path))

// What the folders of an address say in German and English, the first one that says anything.
const folders: [PageGroup, RegExp][] = [
  [
    'company',
    /(^|-)(ueber-uns|über-uns|wir-ueber-uns|about(-us)?|kontakt|contact(-us)?|team|unternehmen|company|firma|standorte?|locations?|filialen?|karriere|careers?|jobs|anfahrt|geschichte|philosophie)(-|\.|$)/,
  ],
  [
    'offer',
    /(^|-)(leistung(en)?|angebote?|produkte?|products?|services?|shop|store|preise?|pricing|prices|kategorien?|categor(y|ies)|collections?|loesungen|lösungen|solutions|features|kurse|courses|sortiment|tarife|plans)(-|\.|$)/,
  ],
  [
    'guide',
    /^(blog|ratgeber|magazin|magazine|news|aktuelles|guides?|wissen|faqs?|artikel|articles?|lexikon|glossar|glossary|tipps|tips|beitraege|beiträge|beitrag|posts?|presse|journal|hilfe|help|resources)(-|\.|$)/,
  ],
]
const readable = (path: string) => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
export function pageGroup(path: string): PageGroup {
  const parts = readable(path).toLowerCase().split('/').filter(Boolean)
  // The folder of a language says nothing about the page.
  if (/^[a-z]{2}(-[a-z]{2})?$/.test(parts[0] ?? '')) parts.shift()
  if (!parts.length || /^index\.\w+$/.test(parts[0]!)) return 'company'
  for (const part of parts) {
    const found = folders.find(([, mark]) => mark.test(part))
    if (found) return found[0]
  }
  return 'other'
}
// One way to say the same choice, so a price can be compared with the one agreed to.
const chosen = (groups: Input['groups']) =>
  groups && groups.length < PageGroup.options.length
    ? PageGroup.options.filter((group) => groups.includes(group))
    : undefined

// rate comes from before the transaction: reading it takes a connection of its own.
async function quote(
  db: Database,
  tx: Tx,
  s: Scope,
  {
    hub,
    rate,
    connect,
  }: { hub: TextHub | undefined; rate: string | null; connect?: TextQuote | null | undefined },
  { language, groups: wanted, pages: most = 100 }: Pick<records.Plan, 'language' | 'groups' | 'pages'>,
): Promise<Terms> {
  const running = await records.status(tx, s)
  if (running && ['queued', 'running', 'cancelling'].includes(running.state))
    return { status: 'running', running: [running.id], pages: running.pages, choices: [] }
  const inventory = await records.inventory(tx, s)
  const languages = new Map(inventory?.pages.map(({ path, lang }) => [path, lang]))
  const all = telling([...languages.keys()]).map((path) => ({ path, group: pageGroup(path) }))
  const groups = chosen(wanted)
  const paths = all
    .filter(({ group }) => !groups || groups.includes(group))
    .slice(0, most)
    .map(({ path }) => path)
  const pages = paths.length
  const choices = (price: (pages: number) => number | null) =>
    PageGroup.options.flatMap((group) => {
      const count = Math.min(most, all.filter((page) => page.group === group).length)
      return count ? [PageChoice.parse({ group, pages: count, maximumCents: price(count) })] : []
    })
  const stop = (status: Status): Terms => ({ status, pages, choices: choices(() => null), running: [] })
  if (!inventory) return stop('no_audit')
  if (!pages) return stop('no_pages')
  const { audit, origin } = inventory
  const selection = {
    audit,
    origin,
    paths,
    ...(most !== 100 && { pages: most }),
    ...(groups && { groups }),
  }
  if (
    !origin ||
    !PublicHttpsOrigin.safeParse(origin).success ||
    !(await company.pageReady(tx, s, 'company'))
  )
    return stop('unreachable')
  if (!hub) return stop('setup')
  if (connect === null) return stop('closed')
  if (connect?.groups) {
    const { link, picked, preview, groups: prices } = connect
    const ceiling = (count: number) => prices.totals[size(count).groups - 1] ?? null
    const quantity = size(pages).groups
    const usd = decimal(units(connect.usd) * BigInt(quantity))
    const order = { ...connect, usd, groups: { ...prices, quantity } }
    const terms = await modelTexts(db, { hub }, size(pages)).offer(
      tx,
      s,
      'analysis',
      undefined,
      null,
      order,
    )
    if (typeof terms === 'string') return stop(terms)
    const { maximumCents } = terms
    const plan = records.Plan.parse({
      ...selection,
      language,
      price: picked.price,
      rate: prices.rate,
      maximumCents,
      supplierCents: maximumCents,
      payer: 'wallet',
      binding: picked.hash,
      connect: {
        grantId: link.grantId,
        payer: link.payer,
        priceVersion: link.priceVersion,
        revision: link.revision,
        rulesRevision: link.rules.revision,
        usd,
      },
    })
    return {
      ...stop(terms.balance === 'short' ? 'balance' : 'ready'),
      choices: choices(ceiling),
      price: {
        connect: order,
        plan,
        unitPrice: eurOfUsd(connect.usd, prices.rate),
        supplierUsd: null,
        availableCents: connect.hiddenBudget ? null : preview.availableCents,
        expiresAt: Math.min(preview.expiresAt, Date.now() + 295000),
      },
    }
  }
  const account = hub.profile().ai.openrouter
  if (!rate || !account) return stop('setup')
  const texts = modelTexts(db, { hub }, size(pages))
  const offer = await texts.offer(tx, s, 'analysis', undefined, rate)
  if (typeof offer === 'string') return stop(offer)
  const {
    picked: { price },
    maximumCents,
    supplierCents,
  } = offer
  if (texts.channel === 'cloud' && !(await company.analysisFits(tx, s, supplierCents)))
    return stop('ai_day')
  const binding = digest(JSON.stringify(providerSettings.priceBinding(account)))
  const payer = texts.channel === 'cloud' ? 'wallet' : 'supplier'
  const unit = maximumRequestUsd(price, estimateTokens(groupSize.chars), groupSize.tokens)
  const supplierUsd = payer === 'supplier' ? decimal(units(unit) * BigInt(size(pages).groups)) : null
  const unitPrice = payer === 'supplier' ? unit : decimal((units(eurOfUsd(unit, rate)) * 3n) / 2n)
  const availableCents =
    payer === 'wallet' ? (await purchaseCover(tx, s, maximumCents)).availableCents : null
  const plan = records.Plan.parse({
    ...selection,
    price,
    rate,
    maximumCents,
    supplierCents,
    payer,
    binding,
    language: websiteLanguage(
      paths.map((path) => languages.get(path)),
      (await marketAccess.siteMarket(tx, s)).language,
      language,
    ),
  })
  return {
    ...stop(offer.balance === 'short' ? 'balance' : 'ready'),
    choices: choices((count) => textPrice(texts.channel, price, rate, size(count)).maximumCents),
    price: { plan, unitPrice, supplierUsd, availableCents, expiresAt: Date.now() + 295000 },
  }
}

const priced = async <T extends TextHub | undefined>(hub: T) => ({
  hub,
  rate: hub ? await modelRate(hub) : null,
})
async function admit(
  db: Database,
  tx: Tx,
  s: Scope,
  desk: { hub: TextHub; rate: string | null; connect?: TextQuote | null | undefined },
  id: string,
  plan: records.Plan,
) {
  const { hub } = desk
  await requireAi(tx)
  const fresh = await quote(db, tx, s, desk, plan)
  if (fresh.status === 'ai_day') throw new Fault('limit_reached', { reason: 'ai_day' })
  if (fresh.status === 'limit' || fresh.status === 'balance') throw new Fault('limit_reached')
  if (fresh.status !== 'ready' || !isDeepStrictEqual(fresh.price?.plan, plan))
    throw new Fault('conflict')
  const texts = modelTexts(db, { hub }, size(plan.paths.length))
  const claim = await texts.reserve(tx, s, {
    ref: id,
    automatic: false,
    source: 'analysis',
    quote: fresh.price?.connect,
    agreedCents: plan.maximumCents,
    rate: plan.rate,
  })
  if (
    claim.status !== 'ok' ||
    !isDeepStrictEqual(claim.picked.price, plan.price) ||
    !(await records.queue(tx, s, id, plan))
  )
    throw new Fault('conflict')
}

// Program consent, mandates and repeated confirmations belong to purchaseService.
export const analysisSource = ({ knowledgeHub: hub }: PurchaseDeps) =>
  purchaseSource({
    kind: 'knowledge.analysis',
    input: AnalysisInput,
    order: records.Plan,
    offer: async ({ db, actor, site }, input) => {
      const desk = await priced(hub)
      return purchaseCommand('knowledge', db, actor, site, async (tx, s) => {
        const { status, pages, choices, price, running } = await quote(db, tx, s, desk, input)
        const plan = price?.plan
        return {
          payer:
            plan?.payer ?? (db.serviceMode === 'cloud' ? ('wallet' as const) : ('supplier' as const)),
          certain: true as const,
          items: price
            ? [
                {
                  item: 'website_groups',
                  quantity: size(pages).groups,
                  unitPrice: price.unitPrice,
                  fee: null,
                  cents: price.plan.maximumCents,
                },
              ]
            : [],
          analysis: { pages, status, choices, unchangedFree: true as const },
          running,
          reused: { count: 0, times: [] },
          maximumCents: plan?.maximumCents ?? 0,
          supplierUsd: price?.supplierUsd ?? null,
          availableCents: price?.availableCents ?? null,
          blocked:
            status === 'balance'
              ? ('balance' as const)
              : status === 'limit' || status === 'ai_day'
                ? ('limit' as const)
                : null,
          expiresAt: price?.expiresAt ?? Date.now() + 295000,
          quotes: [],
          needs: [],
          order: plan ?? null,
        }
      })
    },
    accept: async ({ db, actor, site }, plan, id) => {
      if (!hub) throw new Fault('unavailable')
      const desk = await priced(hub)
      return purchaseCommand('knowledge', db, actor, site, (tx, s) => admit(db, tx, s, desk, id, plan))
    },
  })

async function state(tx: Tx, s: Scope, actor: Principal, run: AnalysisRun | null) {
  const completed = await records.status(tx, s, undefined, true)
  // Program grants are checked by the capability. Sessions use the website permission.
  if (actor.kind === 'session' && (run || completed) && !(await settings.preferences(tx, s)).canBuy) {
    const hidden = { maximumCents: null, chargedCents: null }
    return AnalysisStatus.parse({
      run: run && { ...run, ...hidden },
      completed: completed && { ...completed, ...hidden },
    })
  }
  return AnalysisStatus.parse({ run, completed })
}
export function analysisStatus(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: z.input<typeof AnalysisLookup>,
) {
  const { id } = AnalysisLookup.parse(input)
  return moduleQuery('knowledge', db, actor, site, AnalysisStatus, async (tx, s) => {
    const run = await records.status(tx, s, id)
    if (id && !run) throw new Fault('not_found')
    return state(tx, s, actor, run)
  })
}
export function analysisService(db: Database, hub: TextHub, connect?: TextAccess) {
  // Only an interactive preview and its confirmation can use the linked balance.
  async function pricing(actor: Principal, site: WorkspaceId, selection: number | string) {
    const desk = await priced(hub)
    if (!connect || hub.profile().ai.openrouter) return desk
    // Read the stored selection before calling the relay. Admission locks and checks it again.
    const most =
      typeof selection === 'number'
        ? selection
        : await purchaseCommand('knowledge', db, actor, site, async (tx, s) => {
            const plan = await records.preview(tx, s, selection)
            if (!plan) throw new Fault('conflict')
            return plan.pages ?? 100
          })
    const texts = modelTexts(db, { hub, connect }, size(most))
    return { ...desk, connect: await texts.prepare(actor, site) }
  }
  const session = (actor: Principal) => {
    if (actor.kind !== 'session') throw new Fault('forbidden')
  }
  return {
    async preview(actor: Principal, site: WorkspaceId, input: z.input<typeof AnalysisInput>) {
      session(actor)
      const choice = AnalysisInput.parse(input)
      const desk = await pricing(actor, site, choice.pages)
      return purchaseCommand('knowledge', db, actor, site, async (tx, s) => {
        if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
        const { status, price, pages, choices } = await quote(db, tx, s, desk, choice)
        if (!price) return AnalysisPreview.parse({ status, choices, offer: null })
        const { plan, expiresAt, availableCents, unitPrice, supplierUsd } = price
        const previewId = randomUUID()
        if (!(await records.preview(tx, s, previewId, plan, expiresAt))) throw new Fault('conflict')
        return AnalysisPreview.parse({
          status,
          choices,
          offer: {
            previewId,
            expiresAt,
            availableCents,
            supplierUsd,
            payer: plan.payer,
            ...(plan.connect && { connectPayer: plan.connect.payer }),
            currency: 'EUR',
            pages,
            groups: size(pages).groups,
            unitPrice,
            feeCents: 0,
            maximumCents: plan.maximumCents,
            unchangedFree: true,
          },
        })
      })
    },
    async start(actor: Principal, site: WorkspaceId, input: z.input<typeof StartAnalysis>) {
      session(actor)
      const { previewId: id, maximumCents } = StartAnalysis.parse(input)
      const desk = await pricing(actor, site, id)
      return purchaseCommand('knowledge', db, actor, site, async (tx, s) => {
        const plan = await records.preview(tx, s, id)
        if (!plan || plan.maximumCents !== maximumCents) throw new Fault('conflict')
        const known = await records.status(tx, s, id)
        if (!known) await admit(db, tx, s, desk, id, plan)
        return state(tx, s, actor, known ?? (await records.status(tx, s, id)))
      })
    },
    cancel(actor: Principal, site: WorkspaceId, input: z.input<typeof CancelAnalysis>) {
      session(actor)
      const { id } = CancelAnalysis.parse(input)
      return moduleCommand('knowledge', db, actor, site, async (tx, s) => {
        if (!(await records.cancel(tx, s, id))) throw new Fault('not_found')
        return state(tx, s, actor, await records.status(tx, s, id))
      })
    },
  }
}
