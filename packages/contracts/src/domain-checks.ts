import { z } from 'zod'
import { DataSupplier } from './supplier-names.ts'
import { OrganizationId, WorkspaceId } from './access.ts'
import { AiEngine, aiEngines, BrandFact, QuestionFinding } from './ai-tools.ts'
import { Market } from './keyword-filters.ts'
import { MarketDomain } from './market-domain.ts'

// Checks of any domain without a website. They belong to the paying organization.
export const CheckKind = z.enum(['links', 'mentions', 'brand', 'prompt'])
export type CheckKind = z.infer<typeof CheckKind>
export const CheckState = z.enum(['running', 'complete', 'partial', 'failed', 'cancelled'])
export type CheckState = z.infer<typeof CheckState>

export const checkModules = [
  'linkTotals',
  'linkHistory',
  'referrers',
  'links',
  // Bought on its own. Without it lost links count as unchecked, never as zero.
  'lostLinks',
  'anchors',
  'linkPages',
] as const
export const CheckModule = z.enum(checkModules)
export type CheckModule = z.infer<typeof CheckModule>
// A list can grow by a thousand pages of a thousand rows.
export const checkRowLimit = (module: CheckModule) =>
  module === 'linkTotals' ? 1 : module === 'linkHistory' ? 120 : 1_000_000
export const CheckScope = z.strictObject({
  modules: z
    .array(z.strictObject({ module: CheckModule, rows: z.int().min(1) }))
    .min(1)
    .max(checkModules.length)
    .refine((list) => new Set(list.map((item) => item.module)).size === list.length)
    .refine((list) => list.every((item) => item.rows <= checkRowLimit(item.module)))
    // The totals come first. They are the cheapest part and still useful alone.
    .transform((list) =>
      list.toSorted((a, b) => checkModules.indexOf(a.module) - checkModules.indexOf(b.module)),
    ),
})
export type CheckScope = z.infer<typeof CheckScope>

// The AI tools. Everything beside the modules decides whether a later check asks the
// same, so the topic, the questions and the engines all belong to the scope.
const phrase = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
const engines = z
  .array(AiEngine)
  .min(1)
  .max(aiEngines.length)
  .transform((list) => aiEngines.filter((engine) => list.includes(engine)))
export const questionRowLimit = 250
export const AiCheck = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('mentions'),
    domain: MarketDomain,
    topic: phrase(200),
    rows: z.int().min(1).max(questionRowLimit),
    research: z.int().positive().max(2147483647).optional(),
    engine: z.enum(['google', 'chatgpt']).optional(),
  }),
  z.strictObject({
    kind: z.literal('brand'),
    domain: MarketDomain.nullable(),
    brand: phrase(120),
    questions: z.strictObject({
      known: phrase(300),
      facts: phrase(300),
      tone: phrase(300),
      advice: phrase(300),
    }),
    facts: z.array(BrandFact).max(12),
    engines,
    mood: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('prompt'),
    domain: MarketDomain.nullable(),
    brand: phrase(120).nullable(),
    question: phrase(500),
    engines,
  }),
])
export type AiCheck = z.infer<typeof AiCheck>
export const aiModules = [
  'storedAnswers',
  'brandKnown',
  'brandFacts',
  'brandTone',
  'brandAdvice',
  'brandJudgement',
  'webMood',
  'promptAnswers',
] as const
export type AiModule = (typeof aiModules)[number]

export const CheckNumber = z.int().positive().max(2147483647)
export const LinkCheck = z.strictObject({
  kind: z.literal('links'),
  domain: MarketDomain,
  modules: CheckScope.shape.modules,
})
export type LinkCheck = z.infer<typeof LinkCheck>
// Where an AI system is asked. Links are counted worldwide and need no place.
export const CheckPlace = z.strictObject({
  market: Market.shape.market,
  language: Market.shape.language,
})
export type CheckPlace = z.infer<typeof CheckPlace>
export const placeKey = (place: CheckPlace) => place.market + '|' + place.language
export function placeOf(key: string): CheckPlace | null {
  const [market, language] = key.split('|')
  return CheckPlace.safeParse({ market, language }).data ?? null
}

// What a person asks for. The server adds everything about money.
export const ProgramCheckRequest = z
  .strictObject({
    check: z.discriminatedUnion('kind', [LinkCheck, ...AiCheck.options]),
    place: CheckPlace.optional(),
    // Buys again although a current state exists.
    fresh: z.boolean().optional(),
    // Loads more of this check.
    extends: CheckNumber.optional(),
    // A question inside the area of a customer belongs to that website. Links asked for one count
    // for its limits and its customer, the check itself stays with the organization.
    site: WorkspaceId.optional(),
    // Without a website a person may say which customer the check is for.
    customer: z.uuid().toLowerCase().optional(),
  })
  .refine(({ check, place }) => (check.kind === 'links') === (place === undefined))
  .refine(({ check, extends: number }) => number === undefined || check.kind === 'links')
  .refine(
    ({ check, site, fresh }) =>
      check.kind !== 'mentions' ||
      (check.research || check.engine ? !!site && !fresh : check.rows <= 100),
  )
  .refine(({ site, customer }) => site === undefined || customer === undefined)
export const CheckRequest = ProgramCheckRequest.refine(
  ({ check, site }) =>
    site === undefined ||
    check.kind === 'links' ||
    check.kind === 'mentions' ||
    (check.kind === 'prompt' && check.domain !== null),
)
export type CheckRequest = z.infer<typeof CheckRequest>
export const checkPageSize = 1000

const count = z.int().nonnegative()
const day = z.iso.date()
const held = z.strictObject({ day, rows: count, total: count.nullable() })
const part = held.extend({ pages: z.int().positive(), next: z.boolean() })
export type CheckPart = z.infer<typeof part>
export type HeldPart = z.infer<typeof held>
// What is already there and costs nothing. It never says which website it came from.
export const CheckStock = z.strictObject({
  current: z
    .strictObject({
      number: z.int().positive(),
      state: CheckState,
      modules: z.record(z.string(), held),
    })
    .nullable(),
  websites: z.partialRecord(CheckModule, held),
})
export type CheckStock = z.infer<typeof CheckStock>

export const CheckEntry = z.strictObject({
  number: z.int().positive(),
  kind: CheckKind,
  domain: z.string().nullable(),
  // The customer it is for, if somebody named one.
  customer: z.uuid().nullable().optional(),
  market: z.string(),
  state: CheckState,
  reason: z.string().nullable(),
  supplier: DataSupplier.optional(),
  // What was asked beside the domain: topic, brand, questions, engines.
  asked: z.record(z.string(), z.unknown()),
  wanted: z.array(z.strictObject({ module: z.string(), rows: z.int().positive().optional() })),
  simulated: z.boolean(),
  createdAt: z.int().positive(),
  own: z.boolean(),
  // The reader may delete it for good. Its buyer may stop it as well.
  manages: z.boolean(),
  figures: z.array(z.record(z.string(), z.unknown())),
  modules: z.record(z.string(), part).nullable(),
  // Null once the receipt left. An own supplier account shows its own purchase here.
  cost: z
    .strictObject({
      spentCents: count,
      maximumCents: count.nullable(),
      missingUncharged: z.literal(true).optional(),
    })
    .nullable(),
})
export type CheckEntry = z.infer<typeof CheckEntry>
export const oldestCheckDay = (modules: NonNullable<CheckEntry['modules']>) =>
  Object.values(modules)
    .map((part) => part.day)
    .toSorted()[0]
export function extensionDeadline(modules: CheckEntry['modules']) {
  const oldest = oldestCheckDay(modules ?? {})
  return oldest ? Date.parse(oldest) + 7 * 86400000 : Number.NEGATIVE_INFINITY
}

export const CheckList = z.strictObject({
  organizationId: OrganizationId,
  total: count,
  items: z.array(CheckEntry).max(100),
})
export type CheckList = z.infer<typeof CheckList>
export const CheckPage = z.strictObject({
  findings: z.array(QuestionFinding).max(1000).optional(),
  module: z.string(),
  page: z.int().positive(),
  day,
  rows: count,
  total: count.nullable(),
  // Taken from a website of the organization instead of bought.
  free: z.boolean(),
  // Null once the raw rows left after 183 days.
  body: z.record(z.string(), z.unknown()).nullable(),
  // Figures worked out from the body. They stay for 36 months.
  figures: z.record(z.string(), z.unknown()).nullable(),
})
export type CheckPage = z.infer<typeof CheckPage>

export const CheckQuote = z.strictObject({
  id: z.uuid(),
  expiresAt: z.int().positive(),
  maximumCents: count,
  priceVersion: z.int().positive(),
  blocked: z.enum(['closed', 'agreement', 'expired', 'revoked', 'installation']).nullable(),
  // The balance, or what the limits of an own supplier account still allow today.
  availableCents: count.nullable(),
  affordable: z.boolean(),
})
export type CheckQuote = z.infer<typeof CheckQuote>
export const CheckAccepted = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ok'), number: z.int().positive().nullable() }),
  z.strictObject({
    state: z.literal('conflict'),
    reason: z.enum(['already_running', 'already_bought']).optional(),
  }),
  z.strictObject({ state: z.enum(['balance', 'limit']) }),
  z.strictObject({ state: z.literal('blocked'), reason: z.string() }),
])
export type CheckAccepted = z.infer<typeof CheckAccepted>

// Prices in cents, unrounded, as this organization pays them: a base per request and one
// price per row. Rounding happens once, on the sum.
const price = z.strictObject({
  base: z.number().nonnegative(),
  row: z.number().nonnegative(),
  pageSize: z.int().positive().max(checkPageSize).optional(),
})
export const CheckTerms = z.strictObject({
  organizationId: OrganizationId,
  // Why nobody can check here right now. offline: no supplier account is connected.
  // Every other value closes the channel (CheckQuote.blocked).
  blocked: z.enum(['offline', 'closed', 'agreement', 'expired', 'revoked', 'installation']).nullable(),
  // False for a person who may read but not spend.
  mayBuy: z.boolean(),
  // operator: the own supplier account is charged directly and nothing is booked here.
  payer: z.enum(['operator', 'wallet', 'connect']),
  simulated: z.boolean(),
  availableCents: count.nullable(),
  prices: z.record(z.string(), price),
})
export type CheckTerms = z.infer<typeof CheckTerms>
export const roundUp = (cents: number) => Math.ceil(cents - 1e-6)
export type CheckPrices = CheckTerms['prices']
// A continuation token needs another full page of links, even for the final rows.
export function checkRows(id: string, rows: number, size: number, next: boolean) {
  return (id === 'links' || id === 'lostLinks') && (next || rows > size)
    ? Math.ceil(rows / size) * size
    : rows
}

export function partCents(prices: CheckPrices, id: string, rows = 1, next = false) {
  const found = prices[id]
  if (!found) return 0
  const size = found.pageSize ?? checkPageSize
  return found.base * Math.ceil(rows / size) + found.row * checkRows(id, rows, size, next)
}

const line = z.strictObject({
  // A link module, an AI system or an evaluation.
  id: z.string().max(40),
  rows: z.int().positive(),
  cents: count,
})
export const CheckOffer = z.discriminatedUnion('state', [
  // A current check of the same subject already exists and opens for free.
  z.strictObject({
    state: z.literal('current'),
    number: CheckNumber,
    day,
    running: z.literal(true).optional(),
  }),
  z.strictObject({
    state: z.literal('offer'),
    quote: CheckQuote,
    emptyCents: count.optional(),
    // What the person is asked to accept: the price, or the purchase of an own account.
    cents: count,
    payer: CheckTerms.shape.payer,
    markupPercent: z.int().nonnegative().optional(),
    lines: z.array(line).min(1).max(64),
    // Taken over without a purchase.
    free: z.array(z.strictObject({ id: z.string().max(40), rows: count, day })),
    // Set when an existing check grows instead of starting over.
    extends: CheckNumber.nullable(),
  }),
  // The questions are bought already, but not for this research. running: another research still
  // waits for them. not_shared: this person may not use them here. The number only if they may see it.
  z.strictObject({
    state: z.literal('held'),
    reason: z.enum(['running', 'not_shared']),
    number: CheckNumber.optional(),
  }),
])
export type CheckOffer = z.infer<typeof CheckOffer>
export const CheckPurchase = z.strictObject({
  id: z.uuid(),
  maximumCents: count,
  priceVersion: z.int().positive(),
})
export type CheckPurchase = z.infer<typeof CheckPurchase>
export const CheckStarted = z.strictObject({ number: CheckNumber.nullable() })
export type CheckStarted = z.infer<typeof CheckStarted>
export const CheckQuery = z.strictObject({
  kind: CheckKind.nullable(),
  page: z.int().min(1).max(10_000),
  site: WorkspaceId.nullable(),
})
export type CheckQuery = z.infer<typeof CheckQuery>
export const CheckNamed = z.strictObject({ number: CheckNumber, site: WorkspaceId.nullable() })
export type CheckNamed = z.infer<typeof CheckNamed>
export const CheckTarget = z.strictObject({ number: CheckNumber })
export const CheckTermsQuery = z.strictObject({ kind: CheckKind })
export const CheckPageQuery = z.strictObject({
  number: CheckNumber,
  module: z.string().regex(/^[a-zA-Z]{1,40}$/),
  page: z.int().min(1).max(1000),
})
export type CheckPageQuery = z.infer<typeof CheckPageQuery>
export const CheckChanged = z.strictObject({ number: CheckNumber, done: z.literal(true) })
// Why a website did not get a part: a person erased it there, its rows are no longer stored,
// no purchase proves it, or it is a list of lost links, which stays with the check.
export const CheckMissing = z.enum(['erased', 'expired', 'unproven', 'lost'])
export const CheckAdopted = z.strictObject({
  workspaceId: WorkspaceId,
  // Stored pages that are new on the website, and those it already had.
  copied: count,
  present: count,
  missing: z.array(z.strictObject({ module: CheckModule, reason: CheckMissing, rows: count })).max(28),
})
export type CheckAdopted = z.infer<typeof CheckAdopted>
