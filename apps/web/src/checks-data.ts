import { authorityOf } from '@crawlfoundry/contracts/backlink-check'
import type { CheckResult } from '@crawlfoundry/contracts/domain-check-result'
import { aiEngines, BrandFact, type AiEngine } from '@crawlfoundry/contracts/ai-tools'
import {
  CheckRequest,
  partCents,
  placeKey,
  placeOf,
  roundUp,
  type AiModule,
  type CheckEntry,
  type CheckKind,
  type CheckModule,
  type CheckPlace,
  type CheckPrices,
  type CheckTerms,
} from '@crawlfoundry/contracts/domain-checks'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { canWork, type Directory } from '@crawlfoundry/contracts/organization'
import { readBrandInput, type BrandInput, type KnownSite } from './brand-input.ts'
import { bareDomain, foundDomain, normalizeDomainInput } from './domain-input.ts'
import type { Label, Locale } from './messages.ts'

export const linkParts = ['overview', 'referrers', 'links', 'pages'] as const
export type LinkPart = (typeof linkParts)[number]
export const linkAmounts = [1000, 5000, 10000, 50000] as const
export type Draft = {
  // The one field of a tool: a domain, a brand or its website, a question.
  lead: string
  topic: string
  // The brand or website the answers to a question are read for.
  brand: string
  // The confirmed name when it was only derived from an address.
  name: string
  facts: string
  amount: number
  parts: LinkPart[]
  // Null follows the ending of the domain.
  place: CheckPlace | null
  engines: AiEngine[]
  mood: boolean
  // Whose check it becomes. Empty: only the organization's.
  customer: string
}
export const emptyDraft: Draft = {
  lead: '',
  topic: '',
  brand: '',
  name: '',
  facts: '',
  amount: 10000,
  parts: [...linkParts],
  place: null,
  // By far the most expensive one. A person adds it on purpose.
  engines: aiEngines.filter((engine) => engine !== 'claude'),
  mood: true,
  customer: '',
}

// Markets whose language the product can ask in.
export const checkPlaces: CheckPlace[] = [
  { market: 'DE', language: 'de' },
  { market: 'AT', language: 'de' },
  { market: 'CH', language: 'de' },
  { market: 'US', language: 'en' },
  { market: 'GB', language: 'en' },
  { market: 'CA', language: 'en' },
  { market: 'AU', language: 'en' },
  { market: 'IE', language: 'en' },
]
const endings: Record<string, CheckPlace['market']> = {
  de: 'DE',
  at: 'AT',
  ch: 'CH',
  uk: 'GB',
  us: 'US',
  ca: 'CA',
  au: 'AU',
  ie: 'IE',
}
export function placeFor(domain: string | undefined, locale: Locale): CheckPlace {
  const market = endings[domain?.split('.').at(-1) ?? ''] ?? (locale === 'de' ? 'DE' : 'US')
  return checkPlaces.find((place) => place.market === market)!
}
export function placeName(place: CheckPlace, locale: Locale) {
  const region = new Intl.DisplayNames(locale, { type: 'region' }).of(place.market)
  const language = new Intl.DisplayNames(locale, { type: 'language' }).of(place.language)
  return [region ?? place.market, language ?? place.language].join(', ')
}
export const draftPlace = (kind: CheckKind, draft: Draft, locale: Locale) =>
  draft.place ?? placeFor(foundDomain(kind === 'prompt' ? draft.brand : draft.lead), locale)
// The brand behind the field and its website. Null while the field is empty.
export function brandOf(kind: CheckKind, draft: Draft, sites: readonly KnownSite[]): BrandInput | null {
  const read = readBrandInput(kind === 'prompt' ? draft.brand : draft.lead, sites)
  return read && { ...read, brand: draft.name.trim() || read.brand }
}

// What the AI systems are asked about a brand, in the language of the market.
export function brandQuestions(brand: string, offer: string, language: CheckPlace['language']) {
  return language === 'de'
    ? {
        known: `Was ist ${brand}?`,
        facts: `Was bietet ${brand} an, wo sitzt das Unternehmen und was kostet es?`,
        tone: `Ist ${brand} empfehlenswert? Was loben und was bemängeln Kunden?`,
        advice: offer
          ? `Welche Anbieter für ${offer} sind empfehlenswert?`
          : `Welche Anbieter sind mit ${brand} vergleichbar und welcher ist der beste?`,
      }
    : {
        known: `What is ${brand}?`,
        facts: `What does ${brand} offer, where is the company based and what does it cost?`,
        tone: `Is ${brand} recommended? What do customers praise and criticize?`,
        advice: offer
          ? `Which providers of ${offer} are recommended?`
          : `Which providers compare to ${brand} and which one is the best?`,
      }
}
// "Sitz: Köln, Gründung: 2012". A comma only starts a new fact when a label follows.
export function readFacts(text: string): BrandFact[] {
  return text
    .split(/[\n;]|,(?=[^,:]{1,60}:)/u)
    .flatMap((part) => {
      const at = part.indexOf(':')
      const fact = BrandFact.safeParse({ label: part.slice(0, at), value: part.slice(at + 1) })
      return at > 0 && fact.success ? [fact.data] : []
    })
    .slice(0, 12)
}

const modulesOf = (part: LinkPart, amount: number) =>
  part === 'overview'
    ? [
        { module: 'linkTotals', rows: 1 },
        { module: 'linkHistory', rows: 12 },
      ]
    : part === 'pages'
      ? [
          { module: 'anchors', rows: 1000 },
          { module: 'linkPages', rows: 1000 },
        ]
      : [{ module: part, rows: amount }]

// The price of one tile, before anything is asked of the server.
export function linkPartCents(prices: CheckPrices, part: LinkPart, amount: number) {
  return modulesOf(part, amount).reduce(
    (sum, item) => sum + partCents(prices, item.module, item.rows),
    0,
  )
}
export function engineCents(prices: CheckPrices, kind: CheckKind, engine: AiEngine) {
  return partCents(prices, engine) * (kind === 'brand' ? 4 : 1)
}
// One sum, rounded up once, as the server does it.
export function estimate(prices: CheckPrices, kind: CheckKind, draft: Draft) {
  const add = (list: number[]) => roundUp(list.reduce((sum, cents) => sum + cents, 0))
  if (kind === 'links')
    return add(
      linkParts
        .filter((part) => draft.parts.includes(part))
        .map((part) => linkPartCents(prices, part, draft.amount)),
    )
  if (kind === 'mentions') return add([partCents(prices, 'storedAnswers', 100)])
  return add([
    ...draft.engines.map((engine) => engineCents(prices, kind, engine)),
    ...(kind === 'brand' ? [partCents(prices, 'brandJudgement')] : []),
    ...(kind === 'brand' && draft.mood ? [partCents(prices, 'webMood')] : []),
  ])
}

// What the brand offers decides one of the four questions.
const offers = /^(?:angebot|offer)$/iu
// Only reuse an offer from the same customer and exact brand or website.
export function previousOffer(draft: Draft, entries: readonly CheckEntry[]) {
  const lead = draft.lead.trim().toLowerCase()
  if (!lead) return ''
  const entry = entries.find(
    (row) =>
      row.kind === 'brand' &&
      (row.customer ?? '') === draft.customer &&
      (row.domain ?? leadOf(row)).toLowerCase() === lead,
  )
  if (!entry || !Array.isArray(entry.asked.facts)) return ''
  return (
    entry.asked.facts
      .flatMap((fact) => BrandFact.safeParse(fact).data ?? [])
      .find((fact) => offers.test(fact.label))?.value ?? ''
  )
}

// Undefined while something is missing or cannot be read.
export function requestOf(
  kind: CheckKind,
  draft: Draft,
  locale: Locale,
  sites: readonly KnownSite[],
  // A question about the opened website belongs to it.
  site?: { workspaceId: WorkspaceId; domain: string } | null,
): CheckRequest | undefined {
  const lead = draft.lead.trim()
  const about = brandOf(kind, draft, sites)
  const place = draftPlace(kind, draft, locale)
  const home = kind === 'prompt' && site ? bareDomain(site.domain) : null
  const address = home && normalizeDomainInput(draft.brand)
  if (address && bareDomain(address) !== home) return undefined
  const facts = readFacts(draft.facts)
  const offer = facts.find((fact) => offers.test(fact.label))?.value ?? ''
  const check = {
    links: {
      kind,
      domain: foundDomain(lead),
      modules: linkParts
        .filter((part) => part === 'overview' || draft.parts.includes(part))
        .flatMap((part) => modulesOf(part, draft.amount)),
    },
    mentions: { kind, domain: foundDomain(lead), topic: draft.topic, rows: 100 },
    brand: {
      kind,
      domain: about?.domain ?? null,
      brand: about?.brand ?? '',
      questions: brandQuestions(about?.brand ?? '', offer, place.language),
      facts,
      engines: draft.engines,
      mood: draft.mood,
    },
    prompt: {
      kind,
      domain: home ?? about?.domain ?? null,
      brand: home && !address ? draft.brand.trim() || null : (about?.brand ?? null),
      question: lead,
      engines: draft.engines,
    },
  }[kind]
  return CheckRequest.safeParse({
    check,
    ...(kind !== 'links' && { place }),
    ...(kind === 'prompt' && site
      ? { site: site.workspaceId }
      : draft.customer && { customer: draft.customer }),
  }).data
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')
export const leadOf = ({ kind, domain, asked }: CheckEntry) =>
  kind === 'brand' ? text(asked.brand) : kind === 'prompt' ? text(asked.question) : (domain ?? '')
const enginesOf = ({ asked }: CheckEntry) =>
  aiEngines.filter((engine) => Array.isArray(asked.engines) && asked.engines.includes(engine))
export function longerLists(entry: CheckEntry) {
  return (['referrers', 'links'] as const).filter((module) => {
    const held = entry.modules?.[module]
    return held && held.total !== null && held.rows < held.total && held.rows < linkAmounts.at(-1)!
  })
}

export function missingEngines(entry: CheckEntry, result: CheckResult) {
  const groups =
    result.kind === 'brand'
      ? Object.values(result.data.answers)
      : result.kind === 'prompt'
        ? [result.data.answers]
        : []
  return enginesOf(entry).filter((engine) =>
    groups.some((answers) => !answers.some((answer) => answer.engine === engine)),
  )
}

export function retryRequest(entry: CheckEntry, missing: AiEngine[], site?: WorkspaceId) {
  return CheckRequest.safeParse({
    check: {
      ...entry.asked,
      kind: entry.kind,
      domain: entry.domain,
      ...(entry.kind === 'prompt' && { engines: missing }),
    },
    place: placeOf(entry.market),
    ...(site && entry.kind === 'prompt' ? { site } : entry.customer && { customer: entry.customer }),
  }).data
}

const rowsOf = (entry: CheckEntry, module: string) =>
  entry.wanted.find((item) => item.module === module)?.rows

// The form as it was when the check was bought, so repeating it needs no typing.
export function draftOf(entry: CheckEntry): Draft & { brandName: string | null } {
  const { kind, asked, domain, market, wanted } = entry
  const facts = Array.isArray(asked.facts)
    ? asked.facts.flatMap((fact) => BrandFact.safeParse(fact).data ?? [])
    : []
  const engines = enginesOf(entry)
  const missing = engines.filter((engine) => !entry.figures.some((row) => row.engine === engine))
  const has = (module: string) => wanted.some((item) => item.module === module)
  return {
    ...emptyDraft,
    lead: kind === 'brand' ? (domain ?? leadOf(entry)) : leadOf(entry),
    topic: text(asked.topic),
    brand: kind === 'prompt' ? (domain ?? text(asked.brand)) : '',
    name: domain ? text(asked.brand) : '',
    brandName: text(asked.brand) || null,
    facts: facts.map((fact) => fact.label + ': ' + fact.value).join(', '),
    place: placeOf(market),
    customer: entry.customer ?? '',
    ...(kind === 'links' && {
      amount: Math.max(rowsOf(entry, 'links') ?? 0, rowsOf(entry, 'referrers') ?? 0) || 1000,
      parts: linkParts.filter(
        (part) => part === 'overview' || modulesOf(part, 1).some((item) => has(item.module)),
      ),
    }),
    ...((kind === 'brand' || kind === 'prompt') && {
      engines: kind === 'prompt' && entry.state === 'partial' && missing.length ? missing : engines,
      mood: has('webMood'),
    }),
  }
}

type Said = [Label, Record<string, string | number>?]
export function scopeOf(entry: CheckEntry, locale: Locale): Said | string {
  if (entry.kind === 'mentions') return text(entry.asked.topic)
  if (entry.kind !== 'links') return ['ckSystems', { count: enginesOf(entry).length }]
  const links = rowsOf(entry, 'links')
  const rows = links ?? rowsOf(entry, 'referrers')
  return rows
    ? [links ? 'ckLinkCount' : 'ckDomainCount', { count: rows.toLocaleString(locale) }]
    : ['ckOverview']
}
const figure = (value: unknown) => (typeof value === 'number' ? value : null)
export function valueOf(entry: CheckEntry): Said | string {
  if (entry.state === 'running') return ['ckRunning']
  if (!entry.modules || !Object.keys(entry.modules).length)
    return [entry.state === 'cancelled' ? 'ckStopped' : 'ckFailed']
  const { figures } = entry
  if (entry.kind === 'links') {
    const rank = figure(figures.find((row) => 'rank' in row)?.rank)
    return String(authorityOf(rank) ?? '–')
  }
  if (entry.kind === 'mentions') {
    const row = figures.find((item) => 'cited' in item)
    return row ? ['ckOf', { part: figure(row.cited) ?? 0, count: figure(row.answers) ?? 0 }] : '–'
  }
  if (entry.kind === 'brand') {
    const row = figures.find((item) => 'wrong' in item)
    return row && figure(row.checked) ? ['ckWrong', { count: figure(row.wrong) ?? 0 }] : '–'
  }
  const rated = figures.filter((row) => 'named' in row)
  return rated.length
    ? ['ckOf', { part: rated.filter((row) => row.named).length, count: rated.length }]
    : '–'
}

const modules: Record<AiModule | CheckModule, Label> = {
  linkTotals: 'ckTotals',
  linkHistory: 'ckHistory',
  referrers: 'ckReferrers',
  links: 'ckLinks',
  lostLinks: 'ckLost',
  anchors: 'ckAnchors',
  linkPages: 'ckTargets',
  storedAnswers: 'ckStored',
  brandKnown: 'tbKnown',
  brandFacts: 'tbFacts',
  brandTone: 'tbTone',
  brandAdvice: 'tbAdvice',
  brandJudgement: 'ckJudgement',
  webMood: 'ckMood',
  promptAnswers: 'ckPromptAnswers',
}
// The name of a part. Null for an AI system, which carries its own.
export const partLabel = (id: string) => (modules as Record<string, Label | undefined>)[id] ?? null
export function partAmount(id: string, rows: number): Said {
  if (id === 'linkHistory') return ['ckMonths', { rows }]
  if (id === 'storedAnswers') return ['ckAnswers', { rows }]
  if (id === 'linkTotals' || id === 'brandJudgement' || id === 'webMood') return ['ckOnce']
  return aiEngines.some((engine) => engine === id) ? ['ckQuestions', { rows }] : ['ckRows', { rows }]
}

// How far a running check is, in requests, and the part it works on.
export function progressOf(entry: CheckEntry) {
  const perEngine = enginesOf(entry).length
  const parts = entry.wanted.map(({ module, rows = 1 }) => {
    const held = entry.modules?.[module]
    if (entry.kind !== 'links') {
      const single = ['storedAnswers', 'brandJudgement', 'webMood'].includes(module)
      return { module, done: held?.pages ?? 0, total: single ? 1 : perEngine }
    }
    const wanted = Math.min(rows, held?.total ?? rows)
    const total = Math.max(1, Math.ceil(wanted / 1000))
    return {
      module,
      done: Math.min(total, Math.floor((held?.rows ?? 0) / wanted) * total || (held?.pages ?? 0)),
      total,
    }
  })
  const now = parts.find((part) => part.done < part.total) ?? parts.at(-1)
  return {
    done: parts.reduce((sum, part) => sum + part.done, 0),
    total: Math.max(
      1,
      parts.reduce((sum, part) => sum + part.total, 0),
    ),
    module: now?.module ?? '',
  }
}

// The sentence for an ending. Anything unknown is told as a refusal.
export function reasonLabel(reason: string | null): Label {
  switch (reason) {
    case 'tariff':
    case 'balance':
    case 'rates':
    case 'account':
    case 'blocked':
      return 'ckWhyOperator'
    case 'late':
    case 'busy':
    case 'expired':
      return 'ckWhyTransient'
    case 'unreadable':
    case 'oversized':
    case 'undelivered':
      return 'ckWhyUnreadable'
    case 'revoked':
      return 'ckWhyRevoked'
    case 'ceiling':
      return 'ckWhyCeiling'
    case 'reach':
      return 'ckWhyReach'
    case null:
    default:
      return 'ckWhyRejected'
  }
}
export const placeLabel = (entry: CheckEntry, locale: Locale) => {
  const place = placeOf(entry.market)
  return place ? placeName(place, locale) : ''
}
export { placeKey }

// Only a balance belongs to the organization. An own supplier account charges its operator.
export const payerLabel = (payer: CheckTerms['payer']) =>
  payer === 'wallet' ? 'ckPayer' : 'organization'
// Organizations this person may check in. Clients only read their reports.
export const checkTeams = (directory: Directory | undefined) =>
  (directory?.organizations ?? []).filter((team) => canWork(team))
