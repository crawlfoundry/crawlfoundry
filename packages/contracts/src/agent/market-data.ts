import { z } from 'zod'
import { CheckNumber, CheckScope } from '../domain-checks.ts'
import { BacklinkPackage, BacklinkPackages } from '../backlinks.ts'
import { ConfirmMarket } from '../market-orders.ts'
import { PurchasePreview } from './purchases.ts'
import { Market } from '../keywords.ts'
import { WebsiteDomain, unbroken } from '../settings.ts'
import { MarketDomain, marketNames } from '../market-domain.ts'
import { CheckPart } from './backlinks.ts'
import { Id } from './common.ts'
import { Part, placeInput } from './market.ts'

// Data about domains, competitors and links that a program buys. Each list is an order of its
// own (packages/core/src/purchases/market.ts).

// As many orders as a purchase may name (Purchase.runs).
export const listsPerPurchase = 50
export const comparedDomains = 10
// What each area sells, in the order it is shown. usual: without a choice.
export const soldParts = {
  domains: {
    all: ['figures', 'keywords', 'history', 'pages', 'rivals', 'paid_keywords', 'lost_keywords'],
    usual: ['figures', 'keywords', 'history', 'pages', 'rivals'],
  },
  competitors: {
    all: [
      'figures',
      'link_figures',
      'keyword_gap',
      'link_gap',
      'keywords',
      'pages',
      'history',
      'link_history',
    ],
    usual: ['figures', 'link_figures', 'keyword_gap', 'link_gap'],
  },
  backlinks: {
    all: [
      'link_figures',
      'linking_domains',
      'links',
      'anchors',
      'linked_pages',
      'link_history',
      'link_days',
      'link_changes',
    ],
    usual: [
      'link_figures',
      'linking_domains',
      'anchors',
      'linked_pages',
      'link_history',
      'link_days',
      'link_changes',
    ],
  },
} as const satisfies Record<string, Record<'all' | 'usual', readonly Part[]>>
export type SoldArea = keyof typeof soldParts

const rowsInput = (what: string) =>
  z.int().min(1).max(1000).optional().describe(`At most this many rows for ${what}. Fewer cost less.`)
const fresh = z
  .boolean()
  .optional()
  .describe('true buys again although current data is saved. A person has to approve that.')

// Reuse also checks the previous www name of the domain.
const previewDomain = MarketDomain.refine(
  (domain) => marketNames(domain).every((name) => WebsiteDomain.safeParse(name).success),
  { when: unbroken },
)
export const DomainsPreview = z.strictObject({
  domain: previewDomain.optional().describe('Any domain. The website itself if left out.'),
  parts: z
    .array(z.enum(soldParts.domains.all))
    .min(1)
    .optional()
    .describe(
      'Paid and lost keywords require explicit selection. Otherwise only the usual parts are refreshed.',
    ),
  rows: rowsInput('keywords, pages and rivals'),
  ...placeInput,
  fresh,
})
export const CompetitorsPreview = z.strictObject({
  domains: z
    .array(previewDomain)
    .min(1)
    .max(comparedDomains)
    .optional()
    .describe('Any domains. The website and its first 10 confirmed competitors if left out.'),
  parts: z
    .array(z.enum(soldParts.competitors.all))
    .min(1)
    .optional()
    .describe(
      'keyword_gap: keywords they rank for and the website does not. link_gap: domains that link to them and not to the website. Left out: figures, link_figures and both gaps. At most 50 lists at once, one for each part and domain.',
    ),
  rows: rowsInput('gaps, keywords and pages'),
  ...placeInput,
  fresh,
})
export const BacklinkPackageQuery = z
  .strictObject({
    domain: previewDomain,
    packages: BacklinkPackages,
    referrer: previewDomain.optional(),
    rows: rowsInput('each list'),
  })
  .refine((q) => !q.referrer || (q.packages.length === 1 && q.packages[0] === 'links'))
export type BacklinkPackageQuery = z.infer<typeof BacklinkPackageQuery>
const Order = ConfirmMarket.omit({ bundle: true, confirmed: true })
export const BacklinkOffer = PurchasePreview.pick({
  limit: true,
  blocked: true,
  payer: true,
  currency: true,
  items: true,
  reused: true,
  running: true,
  maximumCents: true,
  supplierUsd: true,
  availableCents: true,
  state: true,
}).extend({
  budgetCents: z.int().nonnegative().nullable(),
  expiresAt: z.int().positive().nullable(),
  orders: z.array(Order).max(listsPerPurchase),
})
export const BacklinkConsent = z
  .strictObject({
    confirmed: z.literal(true),
    maximumCents: z.int().positive(),
    orders: z.array(Order).min(1).max(listsPerPurchase),
  })
  .refine(
    ({ orders, maximumCents }) =>
      new Set(orders.map((order) => order.id)).size === orders.length &&
      orders.reduce((sum, order) => sum + order.maximumCents, 0) === maximumCents,
  )
export const BacklinkPurchased = z.strictObject({
  orders: z.array(Id),
  maximumCents: z.int().positive(),
})
export const BacklinksPreview = z.strictObject({
  referrer: previewDomain.optional().describe('With packages [links], buy only links from this domain.'),
  packages: BacklinkPackages.optional().describe('Instead of parts. Reuses all current lists.'),
  domain: previewDomain.optional().describe('Any domain. The website itself if left out.'),
  parts: z
    .array(z.enum(soldParts.backlinks.all))
    .min(1)
    .optional()
    .describe(
      'Left out: everything but links. links: single links with address and anchor text, needed for backlinks_verify.',
    ),
  rows: rowsInput('linking_domains, links, anchors and linked_pages'),
  fresh,
})

// What a preview stores. It names every list, so a person approves exactly these.
export const MarketDataOrder = z.strictObject({
  market: Market,
  lists: z
    .array(
      z.strictObject({
        domain: MarketDomain,
        part: Part,
        rival: MarketDomain.nullable(),
        package: BacklinkPackage.optional(),
        lost: z.literal(true).optional(),
        linkScope: z.union([z.literal('one_per_domain'), MarketDomain]).optional(),
      }),
    )
    .min(1)
    .max(listsPerPurchase),
  rows: z.int().min(1).max(1000).nullable(),
  fresh: z.boolean(),
})
export type MarketDataOrder = z.infer<typeof MarketDataOrder>

// ---------------------------------------------------------------- checks of a domain
// One order for the links of any domain, with long lists (docs/domain-checks.md).
export const usualCheckParts = [
  'link_figures',
  'link_history',
  'linking_domains',
  'anchors',
  'linked_pages',
] as const satisfies readonly z.infer<typeof CheckPart>[]
export const DomainCheckPreview = z.strictObject({
  modules: CheckScope.shape.modules
    .optional()
    .describe('Individual row counts instead of parts and rows.'),
  domain: MarketDomain.optional().describe('Any domain, such as example.com. Left out with check.'),
  check: CheckNumber.optional().describe(
    'Loads more of this check instead of starting one, with a higher rows or further parts. What is there stays and costs nothing.',
  ),
  parts: z
    .array(CheckPart)
    .min(1)
    .optional()
    .describe('Left out: those of check, or everything but links and lost_links.'),
  rows: z
    .int()
    .min(1)
    .max(1_000_000)
    .optional()
    .describe('At most this many rows for each list, 1000 if left out. Only delivered rows are paid.'),
  fresh,
})
export const TeamCheckPreview = DomainCheckPreview.extend({
  websiteId: Id.optional().describe(
    'The website whose limits and budget count. Needed if this connection reaches several.',
  ),
})
export const DomainCheckOrder = z.strictObject({
  domain: MarketDomain,
  modules: CheckScope.shape.modules,
  check: CheckNumber.nullable(),
  fresh: z.boolean(),
})
export type DomainCheckOrder = z.infer<typeof DomainCheckOrder>
