import { z } from 'zod'
import { Feature, ModuleEffects, OverviewArea } from '../modules.ts'
import { Preferences, TrackingDefaults, WebsiteDomain } from '../settings.ts'
import {
  AgentArea,
  AgentRight,
  DataSource,
  Id,
  Instant,
  MissingReason,
  Period,
  searchTerm,
} from './common.ts'
import { DataSupplier } from '../data-suppliers.ts'
import { Part } from './market.ts'
import { Device } from '../devices.ts'
import { BudgetLeft } from './purchases.ts'

const text = z.string()
// A domain or a key of this product. One word, so no sentence of a website hides in it.
export const Word = z.string().regex(/^\S{1,253}$/)
export const SiteItem = z.strictObject({
  id: Id,
  domain: Word,
  name: text.nullable(),
  market: text,
  language: text,
  archived: z.boolean().describe('Archived websites can be read, not changed.'),
})
export const SiteListInput = z.strictObject({
  search: searchTerm(100).optional().describe('Part of the domain or name.'),
})
const Client = z.strictObject({ id: Id, name: text.nullable() })
export const SiteList = z.strictObject({
  organization: z.strictObject({ id: Id, name: text }),
  // Without a name the website belongs to no client yet.
  customer: Client.nullable(),
  // What this connection may do in every area.
  rights: z.partialRecord(AgentArea, z.array(AgentRight)),
  items: z.array(SiteItem.extend({ customer: Client.optional() })),
})
export type SiteList = z.infer<typeof SiteList>
// The connection behind a key or a signed-in program.
export const OwnConnection = z.strictObject({
  id: Id,
  kind: z.enum(['api', 'mcp']),
  label: text,
  organization: SiteList.shape.organization,
  customer: Client,
  websites: z.array(z.strictObject({ id: Id, domain: Word })),
  rights: SiteList.shape.rights,
  // What it may still spend without asking. Null: every purchase asks a person.
  budget: BudgetLeft.nullable(),
  createdAt: Instant,
  // Null: until an owner ends it.
  expiresAt: Instant.nullable(),
})

// One figure of an area. Null stands for unknown, never for zero.
export const Figure = z.strictObject({
  name: text,
  value: z.number().nullable(),
  previous: z.number().nullable(),
  unit: z.enum(['count', 'percent', 'position', 'score', 'cents', 'seconds']),
})
export type Figure = z.infer<typeof Figure>
// What helps most in an area now.
export const NextStep = z.enum(['add', 'connect', 'measure', 'review', 'answer', 'work', 'confirm'])
export const AreaOverview = z.strictObject({
  area: AgentArea,
  // Without previous there is nothing to compare with.
  figures: z.array(Figure.partial({ previous: true })),
  // The days behind the figures. Left out: they are the state now.
  period: Period.optional(),
  asOf: Instant.nullable(),
  source: DataSource.nullable(),
  // Left out: nothing is missing.
  missing: MissingReason.optional(),
  // Left out: nothing to do.
  next: z.strictObject({ step: NextStep, link: z.url() }).optional(),
  link: z.url().nullable(),
})
export type AreaOverview = z.infer<typeof AreaOverview>
export const SiteOverviewInput = z.strictObject({
  areas: z
    .array(AgentArea)
    .min(1)
    .max(AgentArea.options.length)
    .optional()
    .describe('Only these areas. Left out: every area.'),
})
export const SiteFigures = z.strictObject({
  items: z.array(
    z.strictObject({
      workspaceId: Id,
      domain: Word.nullable(),
      missing: z.enum(['no_right', 'unavailable']).optional(),
      areas: z.array(
        AreaOverview.pick({ area: true, figures: true, asOf: true, period: true }).extend({
          missing: MissingReason.or(z.literal('unavailable')).optional(),
        }),
      ),
    }),
  ),
})
export const SiteOverview = z.strictObject({ areas: z.array(AreaOverview) })

// One website and one client ------------------------------------------------------------

const defaults = {
  revision: Preferences.shape.revision,
  tracking: TrackingDefaults,
}
export const SiteCardInput = z.strictObject({})
export const SiteCard = SiteItem.omit({ archived: true }).extend({
  ...defaults,
  customer: Client,
  organization: SiteList.shape.organization,
  // Areas of the product that are switched on for the organization.
  modules: z.array(Feature),
  effects: ModuleEffects,
  addressTiming: z
    .strictObject({
      lastChangeAt: Instant,
      nextChangeAt: Instant,
      correctionUntil: Instant.nullable(),
    })
    .nullable(),
  // Connected accounts such as Search Console, without their credentials.
  sources: z.array(Word),
  // The connected GitHub project as owner/name.
  project: Word.nullable(),
  // Cards a person hid on the overview.
  hidden: z.array(OverviewArea),
  rights: SiteList.shape.rights,
})
export const CustomerListInput = z.strictObject({})
export const CustomerList = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      name: text.nullable(),
      websites: z.array(SiteItem.omit({ market: true, language: true, archived: true })),
    }),
  ),
})
const website = z.string().trim().min(1).max(253)
const name = (max: number) =>
  z
    .string()
    .regex(/^[^\p{Cc}]+$/u)
    .trim()
    .min(1)
    .max(max)
const siteName = name(100).nullable().describe('Name shown next to the domain, null removes it.')
export const NewSiteInput = z.strictObject({
  domain: WebsiteDomain.describe('Domain without protocol and path, such as example.com.'),
})
export const NewSite = z.strictObject({
  id: Id,
  domain: Word,
  // False until the owner of this connection adds the website to it.
  connected: z.boolean(),
})
const changes = {
  market: Preferences.shape.market.optional(),
  language: Preferences.shape.language.optional(),
  revision: defaults.revision
    .optional()
    .describe('From the website card. Required for market or language.'),
  tracking: TrackingDefaults.optional(),
  name: siteName.optional(),
  hidden: z
    .array(OverviewArea)
    .max(OverviewArea.options.length)
    .optional()
    .describe('All cards to hide on the overview.'),
}
export const SiteChangeInput = z.strictObject(changes)
export const NamedSiteChangeInput = z.strictObject({
  website: website.describe('Domain or ID of the website.'),
  ...changes,
})
export const ChangedSite = z.strictObject({
  ...defaults,
  market: Preferences.shape.market,
  language: Preferences.shape.language,
  id: Id,
  domain: Word,
  name: text.nullable(),
  hidden: z.array(OverviewArea),
})
export const CustomerChangeInput = z.strictObject({
  customerId: z
    .string()
    .regex(/^(own|[0-9a-f-]{36})$/)
    .describe('own, or the ID of the client from sites_list.'),
  client: name(120).describe('New name of the client.'),
})
export const ChangedCustomer = z.strictObject({ id: Id, name: text })

// What a program should know before it works: read from knowledge, purchases and
// work each time, never a store of its own.
const Entry = z.strictObject({
  id: Id,
  title: text,
  text,
  // The text continues in the entry.
  shortened: z.boolean(),
  // Nobody has confirmed it yet.
  confirmed: z.boolean(),
  origin: text.nullable(),
  validUntil: z.iso.date().nullable(),
  updatedAt: Instant,
})
export const ProjectContextInput = z.strictObject({
  full: z.boolean().optional().describe('More entries and longer texts.'),
})
export const ProjectContext = z.strictObject({
  next: text.optional().describe('How to restore an archived website.'),
  website: SiteItem.extend({ customer: text.nullable(), organization: text }),
  brand: z
    .strictObject({
      name: text,
      audience: text,
      offer: text,
      tone: text.nullable(),
      shortened: z.boolean(),
      updatedAt: Instant,
    })
    .nullable(),
  goals: z.array(Entry),
  rules: z.array(Entry),
  decisions: z.array(Entry),
  facts: z.array(Entry),
  // What was bought. The view purchases lists it.
  purchased: z
    .strictObject({
      // Entries nobody has to buy again, those with some outdated values, and outdated ones.
      current: z.int().min(0),
      partly: z.int().min(0),
      outdated: z.int().min(0),
      // When the next entry becomes outdated.
      nextOutdatedAt: Instant.nullable(),
    })
    .nullable(),
  // Stored market data. Reading it is free.
  data: z.array(
    z.strictObject({
      kind: z.enum(['keyword_metrics', 'keyword_positions']),
      known: z.int().min(0),
      total: z.int().min(0),
      newest: Instant.nullable(),
    }),
  ),
  rights: SiteList.shape.rights,
})
export type ProjectContext = z.infer<typeof ProjectContext>

// Bought data and how long nobody has to buy it again. It is derived from the stored
// values and their orders, so nothing can be missing or left over.
export const PurchasedState = z.enum([
  // A second purchase brings nothing new. Previews reuse these values for free.
  'current',
  // Some values are outdated. A preview only charges for those.
  'partly',
  'outdated',
  // Measured anew each time, because the present state is what counts.
  'measured_again',
])
export const PurchasedData = z.strictObject({
  area: AgentArea,
  kind: z.enum([
    'keyword_metrics',
    'keyword_positions',
    'local_volume',
    // Figures of the ideas from research.
    'idea_metrics',
    // Looked up for any phrase, saved or not: pages, their course over a year, and the
    // comparisons of own pages with them.
    'result_pages',
    'result_history',
    'result_comparisons',
    'search_trends',
    // Figures of bulk checks.
    'bulk_figures',
    'business_profiles',
    'business_reviews',
    'domain_data',
    'link_data',
    'crawl',
    // Measurements of a place and answers of AI assistants.
    'local_grid',
    'ai_answers',
    // One question put to AI assistants for this website, saved nowhere else.
    'ai_check',
  ]),
  domain: text.nullable(),
  part: Part.nullable(),
  // The other domain of a comparison, the folder or page a list is about, the place of a grid
  // or the assistant that answered. Of an AI check: its question.
  detail: text.nullable(),
  market: text.nullable(),
  language: text.nullable(),
  device: Device.nullable(),
  // Stored values: keywords, rows of a list or pages. current: those not outdated yet.
  count: z.int().min(0),
  current: z.int().min(0),
  // Of the newest value.
  measuredAt: Instant,
  // When the first current value becomes outdated, or when the last one did.
  freshUntil: Instant.nullable(),
  state: PurchasedState,
  // Only on values of the second supplier.
  origin: DataSupplier.optional(),
})
export type PurchasedData = z.infer<typeof PurchasedData>
export const PurchasesInput = z.strictObject({
  areas: z
    .array(AgentArea)
    .min(1)
    .max(AgentArea.options.length)
    .optional()
    .describe('Only these areas. Left out: every area.'),
  state: PurchasedState.optional().describe('Only entries in this state.'),
})
export const Purchases = z.strictObject({
  // Areas whose purchases this connection cannot see.
  hidden: z.array(z.strictObject({ area: AgentArea, reason: MissingReason })),
  items: z.array(PurchasedData),
})
export type Purchases = z.infer<typeof Purchases>
