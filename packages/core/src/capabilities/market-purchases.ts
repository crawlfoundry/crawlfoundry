import { z } from 'zod'
import { sample as linkSample } from '@crawlfoundry/contracts/agent/backlinks'
import { sample as rivalSample } from '@crawlfoundry/contracts/agent/competitors'
import { sample as domainSample } from '@crawlfoundry/contracts/agent/domains'
import type { Part } from '@crawlfoundry/contracts/agent/market'
import {
  BacklinksPreview,
  comparedDomains,
  CompetitorsPreview,
  DomainCheckPreview,
  DomainsPreview,
  listsPerPurchase,
  soldParts,
  TeamCheckPreview,
  usualCheckParts,
  type DomainCheckOrder,
  type MarketDataOrder,
  type SoldArea,
} from '@crawlfoundry/contracts/agent/market-data'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CheckModule,
  checkRowLimit,
  CheckScope,
  CheckTerms,
} from '@crawlfoundry/contracts/domain-checks'
import { belongsTo } from '@crawlfoundry/contracts/market-snapshots'
import { Fault } from '../index.ts'
import { backlinkService } from '../backlinks.ts'
import { competitorPoolService } from '../competitors.ts'
import { siteMarket } from '../market-access.ts'
import { priced as bulkCheck } from './domain-checks.ts'
import { wrong } from './execute.ts'
import { linkCheck, partNames } from './link-domain-checks.ts'
import { marketOf, own } from './market.ts'
import { previewed } from './purchases.ts'
import { purchaseService, capability, tool, type Call, type Reach } from './registry.ts'

// The prices of data about domains, competitors and links. Which of it is missing, and what it
// costs, says packages/core/src/purchases/market.ts.
type Asked = Parameters<typeof marketOf>[0] & { rows?: number | undefined; fresh?: boolean | undefined }
type Lists = MarketDataOrder['lists']
async function offer(call: Call, area: SoldArea, asked: Asked, lists: Lists) {
  if (lists.length > listsPerPurchase) throw wrong('parts', 'too_big')
  const market = marketOf(asked) ?? (await siteMarket(call.db, call.actor, call.site.id))
  const { rows = null, fresh = false } = asked
  return previewed(call, `${area}.data`, { market, lists, rows, fresh })
}
const listsOf = (domain: string, parts: readonly Part[]): Lists =>
  [...new Set(parts)].map((part) => ({ domain, part, rival: null }))

const domains = capability({
  id: 'domains.preview',
  right: 'buy',
  title: { de: 'Preis für Domaindaten', en: 'Price of domain data' },
  text: {
    de: 'Zeigt vor dem Kauf, was Kennzahlen, Keywords, Verlauf, Seiten und Wettbewerber einer Domain kosten, was davon schon gekauft vorliegt und ob das Budget reicht. Kauft nichts.',
    en: 'Shows before buying what figures, keywords, history, pages and rivals of a domain cost, what of it was bought before and is free now, and whether the budget covers the rest. Buys nothing. Then purchases_confirm with previewId within five minutes. Once its state is delivered, read with domains_get. Bought lists that are current are reused.',
  },
  input: DomainsPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/domains/{domain}/previews' },
  idempotent: true,
  additive: true,
  example: { domain: domainSample.domain, parts: ['figures', 'keywords'] },
  run: (call, { domain = own(call), parts = soldParts.domains.usual, ...asked }) =>
    offer(call, 'domains', asked, listsOf(domain, parts)),
})

async function confirmed(call: Call) {
  const service = competitorPoolService(call.db)
  const { items } = await service.list(call.actor, call.site.id, { state: 'confirmed', page: 1 })
  return items.slice(0, comparedDomains).map(({ host }) => host)
}
const gaps: ReadonlySet<Part> = new Set<Part>(['keyword_gap', 'link_gap'])
const competitors = capability({
  id: 'competitors.preview',
  right: 'buy',
  title: { de: 'Preis für Wettbewerbsdaten', en: 'Price of competitor data' },
  text: {
    de: 'Zeigt vor dem Kauf, was Kennzahlen, Keyword-Lücken und Link-Lücken zu Wettbewerbern kosten, was davon schon gekauft vorliegt und ob das Budget reicht. Kauft nichts.',
    en: 'Shows before buying what figures, keyword gaps and link gaps of competitors cost, what of it was bought before and is free now, and whether the budget covers the rest. Buys nothing. Then purchases_confirm with previewId within five minutes. Once its state is delivered, read with competitors_get. Bought lists that are current are reused.',
  },
  input: CompetitorsPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/competitors/previews' },
  idempotent: true,
  additive: true,
  example: { domains: [rivalSample.rival], parts: ['figures', 'keyword_gap'] },
  async run(call, { domains: named, parts = soldParts.competitors.usual, ...asked }) {
    const site = own(call)
    const rivals = [...new Set(named ?? (await confirmed(call)))]
    if (!rivals.length) throw new Fault('not_found')
    const compared = named ? rivals : [site, ...rivals]
    const lists = [...new Set(parts)].flatMap((part): Lists =>
      gaps.has(part)
        ? rivals
            // Nobody lacks what its own subdomain has.
            .filter((rival) => !belongsTo(rival, site) && !belongsTo(site, rival))
            .map((rival) => ({ domain: site, part, rival }))
        : compared.map((domain) => ({ domain, part, rival: null })),
    )
    if (!lists.length) throw wrong('domains', 'invalid_value')
    return offer(call, 'competitors', asked, lists)
  },
})

const backlinks = capability({
  id: 'backlinks.preview',
  right: 'buy',
  title: { de: 'Preis für Linkdaten', en: 'Price of link data' },
  text: {
    de: 'Zeigt vor dem Kauf, was Linkprofil, verlinkende Domains, Ankertexte, Verlauf und einzelne Links einer Domain kosten, was davon schon gekauft vorliegt und ob das Budget reicht. Kauft nichts.',
    en: 'Shows before buying what the link profile, linking domains, anchor texts, history and single links of a domain cost, what of it was bought before and is free now, and whether the budget covers the rest. Buys nothing. Then purchases_confirm with previewId within five minutes. Once its state is delivered, read with backlinks_get or backlinks_list. Bought lists that are current are reused.',
  },
  input: BacklinksPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/backlinks/previews' },
  idempotent: true,
  additive: true,
  example: { domain: linkSample.domain, parts: ['link_figures', 'linking_domains'] },
  async run(call, { domain = own(call), parts, packages, referrer, ...asked }) {
    if (referrer && (!packages || packages.length !== 1 || packages[0] !== 'links'))
      throw wrong('referrer', 'invalid_value')
    if (!packages)
      return offer(call, 'backlinks', asked, listsOf(domain, parts ?? soldParts.backlinks.usual))
    if (parts || asked.fresh) throw wrong('packages', 'invalid_value')
    const wish = await backlinkService(call.db).packages(call.actor, call.site.id, {
      domain,
      packages,
      referrer,
      rows: asked.rows,
    })
    return previewed(call, 'backlinks.data', wish)
  },
})

// One order with long lists for any domain. Its result is a check (link-domain-checks.ts).
async function checkOffer(
  call: Call<Exclude<Reach, 'connection'>>,
  site: WorkspaceId,
  { domain, check, parts, rows, modules: exact, fresh = false }: z.output<typeof DomainCheckPreview>,
) {
  if (exact && (parts || rows !== undefined)) throw wrong('modules', 'custom')
  const known = check === undefined ? undefined : await linkCheck(call, check)
  const target = known?.domain ?? domain
  if (!target) throw wrong('domain', 'required')
  if (domain && domain !== target) throw wrong('domain', 'invalid_value')
  const modules = parts?.map((part) => partNames[part]) ?? known?.wanted.map(({ module }) => module)
  const order: DomainCheckOrder = {
    domain: target,
    modules:
      exact ??
      CheckScope.shape.modules.parse(
        [...new Set(modules ?? usualCheckParts.map((part) => partNames[part]))].map((module) => ({
          module,
          rows: Math.min(rows ?? 1000, checkRowLimit(CheckModule.parse(module))),
        })),
      ),
    check: check ?? null,
    fresh,
  }
  const { actor, purchases } = call
  return {
    data: await purchaseService(purchases).preview({ actor, site }, 'backlinks.domain_check', order),
  }
}
const terms = {
  right: 'read',
  output: CheckTerms,
  idempotent: true,
  additive: true,
} as const
export const linkTerms = capability({
  ...terms,
  id: 'backlinks.check_terms',
  title: { de: 'Preise der Linkprüfung', en: 'Backlink check rates' },
  text: {
    de: 'Sieh nach, wer zahlt und was die einzelnen Listen kosten. Kauft nichts.',
    en: 'Payer and unit rates. Use backlinks_preview for a binding preview. Buys nothing.',
  },
  input: z.strictObject({}),
  rest: { method: 'GET', path: '/domain-checks/rates/current' },
  untrusted: ['prices'],
  example: {},
  async run({ purchases, actor, connection, site }) {
    const data = await purchaseService(purchases).checkTerms(
      actor,
      connection.organizationId,
      'links',
      site.id,
    )
    return { data }
  },
})
export const aiTerms = capability({
  ...terms,
  id: 'ai_visibility.check_terms',
  title: { de: 'Preise der KI-Prüfungen', en: 'AI check rates' },
  text: {
    de: 'Sieh nach, wer zahlt und was die einzelnen Antworten kosten. Kauft nichts.',
    en: 'Payer and unit rates. Use ai_preview for a binding preview. Buys nothing.',
  },
  input: z.strictObject({ checkKind: z.enum(['prompt', 'brand', 'mentions']) }),
  rest: { method: 'GET', path: '/ai/tools/terms' },
  untrusted: ['prices'],
  example: { checkKind: 'brand' },
  async run({ purchases, actor, connection, site }, { checkKind: kind }) {
    const data = await purchaseService(purchases).checkTerms(
      actor,
      connection.organizationId,
      kind,
      site.id,
    )
    return { data }
  },
})

const checkPrice = {
  right: 'buy',
  title: { de: 'Preis für die Prüfung einer Domain', en: 'Price of the check of a domain' },
  text: {
    de: 'Zeigt vor dem Kauf, was die Linkprüfung einer beliebigen Domain mit langen Listen kostet. Mit check lädt sie mehr zu einer vorhandenen Prüfung. Kauft nichts.',
    en: 'Shows before buying what the link check of any domain with long lists costs, up to 1,000,000 rows each. check loads more of a check that is there. Buys nothing. Then purchases_confirm with previewId within five minutes, runs_get until it is done, its number is the check to read with backlinks_list view checked. nothing_to_buy: the check is in backlinks_get view domain_checks.',
  },
  output: PurchasePreview,
  rest: { method: 'POST', path: '/domain-checks/previews' },
  idempotent: true,
  additive: true,
  example: { domain: linkSample.domain, rows: 1000 },
} as const
const domainCheck = capability({
  ...checkPrice,
  id: 'backlinks.preview_domain_check',
  input: DomainCheckPreview,
  run: (call, asked) => checkOffer(call, call.site.id, asked),
})
export const teamCheckPreview = capability({
  ...checkPrice,
  id: 'backlinks.organization_preview_domain_check',
  reach: 'organization',
  input: TeamCheckPreview,
  run(call, { websiteId, ...asked }) {
    const { sites } = call.connection
    // The limits of a website count, so nobody else picks one of several.
    const site = websiteId ?? (sites.length === 1 ? sites[0]?.id : undefined)
    if (!site) throw wrong('websiteId', 'required')
    if (!sites.some(({ id }) => id === site)) throw new Fault('not_found')
    return checkOffer(call, site as WorkspaceId, asked)
  },
})

export const domainPreview = tool(
  {
    name: 'domains_preview',
    title: { de: 'Preise für Domaindaten', en: 'Prices of domain data' },
    text: {
      de: 'Zeigt vor dem Kauf, was Daten beliebiger Domains kosten. data: eine Domain gründlich, mit Kennzahlen, Keywords, Verlauf, Seiten und Wettbewerbern. check: wenige Kennzahlen für bis zu 1.000 Domains und Seiten auf einmal. Kauft nichts. Danach purchases_confirm. Aktuelle Käufe werden kostenlos genutzt.',
      en: 'Shows before buying what data about any domain costs. data: one domain in depth, with figures, keywords, history, pages and rivals. check: few figures for up to 1,000 domains and pages at once. Buys nothing. Then purchases_confirm with previewId within five minutes. What was bought before and is current is reused for free.',
    },
  },
  { action: { data: domains, check: bulkCheck } },
)
export const competitorPreview = tool(
  { name: 'competitors_preview', title: competitors.title, text: competitors.text },
  competitors,
)
export const backlinkPreview = tool(
  {
    name: 'backlinks_preview',
    title: { de: 'Preise für Linkdaten', en: 'Prices of link data' },
    text: {
      de: 'Zeigt vor dem Kauf, was Linkdaten einer beliebigen Domain kosten. data: Linkprofil, verlinkende Domains, Ankertexte, Verlauf und einzelne Links für die Berichte dieser Website, der übliche Weg. check: eine eigene Prüfung mit langen Listen, bis zu 1.000.000 Zeilen je Liste. Kauft nichts. Danach purchases_confirm.',
      en: 'Shows before buying what link data of any domain costs. data: link profile, linking domains, anchor texts, history and single links for the views of this website, the usual way. check: a separate check with long lists, up to 1,000,000 rows each. Buys nothing. Then purchases_confirm with previewId within five minutes.',
    },
  },
  { action: { data: backlinks, check: domainCheck } },
)
