import { z } from 'zod'
import { SuppliedFile } from '../link-report.ts'
import { MarketLink } from '../market-link.ts'
import {
  AnchorKind,
  backlinkFilters,
  BacklinkOrigin,
  BacklinkPackage,
  BacklinkPackagePrice,
  LinkAnchor,
  MarketFailure,
  ReferrerCoverage,
  RedirectTarget,
  backlinkSorts,
  LinkFlag,
  LinkKind,
  LinkNote,
  LinkPlace,
  LinkState,
  mergedFilters,
  mergedSorts,
  MergedState,
  ScoreAction,
  searchImportRows,
} from '../backlinks.ts'
import { CheckAdopted, type checkModules, CheckNumber, CheckState } from '../domain-checks.ts'
import { LinkChange, linkCheckLimit, LinkCheckReason } from '../link-checks.ts'
import { PackageId } from '../access.ts'
import { DataSupplier } from '../data-suppliers.ts'
import { WebsiteDomain } from '../settings.ts'
import { TaskCreated } from '../task-work.ts'
import { Day, Id, Instant, Interval, sortBy } from './common.ts'
import { betweenLists, count, domainInput, Format, Part, Proof, search, Stand, text } from './market.ts'

// Rows the examples below name. tests/capabilities/backlinks.ts creates them.
export const sample = {
  domain: 'garten.example',
  linking: 'magazin.example',
  lost: 'alt.example',
  from: 'https://magazin.example/gartentipps',
  to: 'https://garten.example/moebel/',
  day: 30,
  // Saved lists by the ID of the document that began them.
  fetched: 'a0000000-0000-4000-8000-000000000201',
  removable: 'a0000000-0000-4000-8000-000000000202',
  trashed: 'a0000000-0000-4000-8000-000000000203',
  verification: 'a0000000-0000-4000-8000-000000000204',
  // Search Console imports by their day: saved, in the trash, for deleting.
  imported: '2026-03-01',
  importTrashed: '2026-02-01',
  importRemovable: '2026-01-01',
  // Checks of other domains by number: readable, running, in the trash, for deleting.
  check: 1,
  running: 2,
  checkTrashed: 3,
  checkRemovable: 4,
} as const

const score = z.int().min(0).max(100)
const status = z.int().min(100).max(599).nullable()

// ---------------------------------------------------------------- the profile
export const ProfileInput = z.strictObject({
  ...domainInput,
  period: z
    .enum(['7d', '1m', '3m', '6m', '12m', '16m'])
    .optional()
    .describe('Ends at the day at. 3m if left out.'),
  // The answer also names days of the period before, which have to be readable too.
  at: Day.refine((day) => day >= '2000-01-01')
    .optional()
    .describe('Read as of this earlier day.'),
})
const linkTotals = {
  linkingDomains: count.nullable(),
  links: count.nullable(),
  authority: score.nullable(),
}
const Totals = z.strictObject({
  ...linkTotals,
  day: Day,
  nofollow: count.nullable(),
  nofollowDomains: count.nullable(),
  broken: count.nullable(),
  brokenPages: count.nullable(),
  spam: score.nullable(),
})
// Between which days. Without a daily series the last two complete lists of linking domains are
// compared, the same as in changes. They count no links.
const Moves = z.strictObject({
  from: Day,
  to: Day,
  newDomains: count.nullable(),
  lostDomains: count.nullable(),
  newLinks: count.nullable(),
  lostLinks: count.nullable(),
})
const Shown = z.strictObject({
  broken: count.nullable().optional(),
  domain: text,
  authority: score.nullable(),
  links: count,
  first: Day.nullable(),
})
export const LinkSummary = z.strictObject({
  domain: text,
  own: z.boolean(),
  totals: Totals.nullable(),
  before: Totals.nullable(),
  changes: Moves.nullable(),
  // 0 to 100 from strength, quality, diversity and momentum, and what helps next.
  score: z
    .strictObject({
      total: score,
      strength: score.nullable(),
      quality: score.nullable(),
      diversity: score.nullable(),
      momentum: score.nullable(),
      change: z.int().nullable(),
      next: ScoreAction,
    })
    .nullable(),
  // Things to look at: lost and suspicious domains, broken targets, mentions without a link.
  steps: z.array(z.strictObject({ id: z.enum(['lost', 'broken', 'spam', 'unlinked']), count })),
  strongest: z.array(Shown),
  recent: z.array(Shown),
  lost: z.array(Shown),
  parts: z.array(z.strictObject({ part: Part, day: Day })),
})
// What the second supplier of SEO data brought about the links of a domain. scale: whose figure
// inlinkRank is, 0 to 100. It cannot be compared with authority of the other views.
export const SecondLinksInput = z.strictObject({
  ...domainInput,
  part: z
    .enum(['links', 'domains', 'anchors', 'history'])
    .optional()
    .describe('One list with up to 50 rows. Left out: the first 5 rows of each.'),
  skip: z.int().min(1).max(9999).optional().describe('With part: next of the answer before.'),
})
const secondList = <T extends z.ZodType>(row: T) =>
  z
    .strictObject({
      measuredAt: Instant,
      listId: z.hash('sha256'),
      total: count,
      // Rows the supplier sent that were left out, unreadable or repeated.
      skipped: count,
      rows: z.array(row),
      next: z.int().positive().nullable(),
    })
    .nullable()
export const SecondLinks = z.strictObject({
  domain: text,
  scale: DataSupplier.nullable(),
  totals: z
    .strictObject({
      measuredAt: Instant,
      links: count,
      linkingDomains: count,
      inlinkRank: score.nullable(),
    })
    .nullable(),
  // Null without a word in missing: not asked for with part.
  links: secondList(
    z.strictObject({
      from: text,
      to: text,
      anchor: text.nullable(),
      // The title of the linking page.
      title: text.nullable(),
      inlinkRank: score.nullable(),
      // Null here and in the days: the supplier did not say.
      nofollow: z.boolean().nullable(),
      firstSeen: Day.nullable(),
      lastVisited: Day.nullable(),
      // The first supplier knows the same link.
      alsoFirst: z.boolean(),
    }),
  ),
  domains: secondList(z.strictObject({ domain: text, links: count, firstSeen: Day.nullable() })),
  anchors: secondList(z.strictObject({ anchor: text.nullable(), links: count })),
  history: secondList(z.strictObject({ day: Day, new: count, lost: count })),
})
const packageShape = BacklinkPackagePrice.shape
const PackageState = z.enum(['fresh', 'stale', 'never', 'not_shared'])
export const LinkPackages = z.strictObject({
  domain: text,
  packages: z.array(
    z.strictObject({
      id: BacklinkPackage,
      // The oldest of its saved lists.
      day: Day.nullable(),
      state: PackageState,
      running: z.boolean(),
      // Null without buying rights or when unavailable.
      maximumCents: count.nullable(),
      unavailable: packageShape.unavailable,
      parts: z.array(
        z.strictObject({
          domain: text,
          rival: text.nullable(),
          part: Part,
          day: Day.nullable(),
          state: PackageState,
          running: z.boolean(),
          // Its newest order failed and nothing newer was saved.
          failure: z.strictObject({ reason: MarketFailure.nullable(), at: Instant }).nullable(),
          rows: count.nullable(),
          maximumCents: count.nullable(),
        }),
      ),
    }),
  ),
})
export const LinkHistoryInput = ProfileInput.extend({
  interval: Interval.optional().describe('day: up to 100 days. Fits the period if left out.'),
})
export const LinkHistory = z.strictObject({
  domain: text,
  interval: Interval.nullable(),
  points: z.array(
    z.strictObject({
      day: Day,
      ...linkTotals,
      newDomains: count.nullable(),
      lostDomains: count.nullable(),
      newLinks: count.nullable(),
      lostLinks: count.nullable(),
    }),
  ),
  // The website and its confirmed competitors per month, for the domain of the website only.
  rivals: z.array(
    z.strictObject({
      domain: text,
      own: z.boolean(),
      day: Day.nullable(),
      points: z.array(
        z.strictObject({
          day: Day,
          linkingDomains: count.nullable(),
          links: count.nullable(),
          authority: score.nullable(),
        }),
      ),
    }),
  ),
})
const Shares = z.array(z.strictObject({ name: text, count }))
export const Composition = z.strictObject({
  domain: text,
  anchors: z
    .strictObject({
      distinct: count,
      groups: z.array(z.strictObject({ kind: AnchorKind, links: count })),
      top: z.array(z.strictObject({ anchor: text, links: count, kind: AnchorKind })),
      // 0 to 100: how strongly one topic anchor dominates.
      risk: score,
    })
    .nullable(),
  links: z.strictObject({ total: count, attributes: Shares, types: Shares, places: Shares }).nullable(),
  authority: z
    .strictObject({
      median: score,
      // Domains per ten points, from 0-9 to 90-100.
      buckets: z.array(count),
      unrated: count,
    })
    .nullable(),
  origin: z.strictObject({ tlds: Shares, countries: Shares, platforms: Shares }).nullable(),
  health: z.strictObject({
    spam: score.nullable(),
    spamDomains: count.nullable(),
    follow: count.nullable(),
    brokenLinks: count.nullable(),
    brokenPages: count.nullable(),
    redirects: count.nullable(),
    ips: count.nullable(),
    subnets: count.nullable(),
  }),
})

// ---------------------------------------------------------------- lists
export const tableNames = ['domains', 'links', 'anchors', 'pages'] as const
export const listFilters = { ...backlinkFilters, sources: mergedFilters } as const
export const listSorts = {
  ...backlinkSorts,
  sources: mergedSorts,
  unlinked: ['clicks', 'page', 'impressions'],
} as const
const every = <T extends string>(lists: Record<string, readonly T[]>) =>
  [...new Set(Object.values(lists).flat())] as [T, ...T[]]
const help = (lists: Record<string, readonly string[]>) =>
  Object.entries(lists)
    .map(([view, names]) => `${view}: ${names.join(', ')}.`)
    .join(' ')
const filter = z.enum(every<string>(listFilters)).optional().describe(help(listFilters))
const [firstSort, ...otherSorts] = every<string>(listSorts)
const sort = sortBy(firstSort, ...otherSorts)
  .optional()
  .describe(help(listSorts) + ' The most important first if left out.')
const authorityMin = z.int().min(0).max(100).optional().describe('0 to 100.')
const words = search.describe('Part of an address, domain or anchor text.')
const flag = z
  .enum(['open', ...LinkFlag.options])
  .optional()
  .describe('open: nobody decided yet.')

export const TableInput = z.strictObject({
  ...domainInput,
  at: ProfileInput.shape.at,
  span: ProfileInput.shape.period.describe('Window for new links and domains. Defaults to 3m.'),
  target: z
    .string()
    .trim()
    .min(1)
    .max(600)
    .optional()
    .describe('Only links to this page, or to a folder that ends with a slash.'),
  filter,
  search: words,
  authorityMin,
  spamMax: z.int().min(0).max(100).optional().describe('Only domains up to this value.'),
  flag,
  sort,
})
const linkFilters = {
  authorityMax: z.int().min(0).max(100).optional().describe('0 to 100.'),
  linkKind: LinkKind.optional().describe(
    'Only this kind of link. Domains: with one saved link of this kind.',
  ),
  place: LinkPlace.optional().describe('Where the link stands on its page.'),
}
export const DomainsInput = TableInput.extend({
  ...linkFilters,
  origin: BacklinkOrigin.optional().describe(
    'Own website: only domains this source knows. links: market data, search: Search Console import, visits: own visitors.',
  ),
  allSources: z
    .boolean()
    .optional()
    .describe('Own website: also domains only Search Console or the visitors know.'),
})
// Rows each further filter leaves, with all others applied.
const groups = {
  // Authority in steps of ten, the last one up to 100.
  authority: z.array(count),
  linkKinds: z.record(text, count),
  places: z.record(text, count),
}
const table = {
  listId: z.hash('sha256'),
  domain: text,
  day: Day.nullable(),
  // All rows the supplier knows, when the saved list is an excerpt.
  reported: count.nullable(),
  // Rows per filter.
  counts: z.record(text, count),
  // What these rows count, where that differs from backlinks_get.
  note: text.nullable(),
}
export const LinkingDomains = z.strictObject({
  ...table,
  groups: z.strictObject({ ...groups, origins: z.record(text, count).nullable() }),
  items: z.array(
    z.strictObject({
      domain: text,
      state: LinkState,
      authority: score.nullable(),
      links: count.nullable(),
      nofollow: count.nullable(),
      spam: score.nullable(),
      first: Day.nullable(),
      broken: count.nullable().optional(),
      // Its saved single links. Null: none fetched yet, see backlinks_preview with referrer.
      savedLinks: count.nullable(),
      target: text.nullable(),
      targets: count.nullable(),
      // Only for the own website.
      origins: z.array(BacklinkOrigin).nullable(),
      visits: count.nullable(),
      flag: LinkFlag.nullable(),
      note: text.nullable(),
    }),
  ),
})
export const SingleLinksInput = TableInput.extend({
  ...linkFilters,
  referrer: WebsiteDomain.optional().describe(
    'Only links from this referring domain and its subdomains.',
  ),
  anchor: LinkAnchor.optional().describe(
    'Only links with exactly this text. An empty value: links without text.',
  ),
})
export const Links = z.strictObject({
  // With referrer: the links the supplier counts for that domain against the saved ones.
  referrer: ReferrerCoverage.extend({ domain: text }).optional(),
  ...table,
  groups: z.strictObject({
    ...groups,
    // The most linked pages and the most used texts.
    targets: z.array(z.strictObject({ to: text, links: count })),
    anchors: z.array(z.strictObject({ anchor: text.nullable(), links: count })),
  }),
  items: z.array(
    z.strictObject({
      from: text,
      to: text,
      anchor: text.nullable(),
      state: LinkState,
      redirectTo: RedirectTarget,
      follow: z.boolean().nullable(),
      authority: score.nullable(),
      status,
      first: Day.nullable(),
      seen: Day.nullable(),
      type: text.nullable(),
      place: text.nullable(),
      country: text.nullable(),
      spam: score.nullable(),
    }),
  ),
})
export const Anchors = z.strictObject({
  ...table,
  items: z.array(
    z.strictObject({
      anchor: text.nullable(),
      kind: AnchorKind,
      links: count,
      domains: count.nullable(),
      nofollow: count.nullable(),
      authority: score.nullable().optional(),
      broken: count.nullable().optional(),
      first: Day.nullable(),
    }),
  ),
})
export const LinkedPages = z.strictObject({
  ...table,
  items: z.array(
    z.strictObject({
      url: text,
      links: count,
      domains: count.nullable(),
      nofollow: count.nullable(),
      authority: score.nullable().optional(),
      broken: count.nullable().optional(),
      status,
      redirectTo: RedirectTarget,
      first: Day.nullable(),
    }),
  ),
})
export const LinkChangesInput = z.strictObject({
  ...domainInput,
  of: z.enum(['domains', 'links']).optional().describe('domains if left out.'),
  ...betweenLists,
  state: z.enum(['new', 'lost']).optional(),
  authorityMin,
})
export const LinkChanges = z.strictObject({
  domain: text,
  of: z.enum(['domains', 'links']),
  earlier: Stand.nullable(),
  later: Stand.nullable(),
  proof: Proof,
  counts: z.strictObject({ new: count, lost: count }).nullable(),
  // The strongest first.
  items: z.array(
    z.strictObject({
      state: z.enum(['new', 'lost']),
      domain: text,
      // Of domains: one saved link of the domain, null if none is saved.
      from: text.nullable(),
      to: text.nullable(),
      anchor: text.nullable(),
      follow: z.boolean().nullable(),
      links: count.nullable(),
      authority: score.nullable(),
      first: Day.nullable(),
    }),
  ),
})
// Domains to win back or to win. Each becomes one task of the Action Center.
const taskDomains = z.array(WebsiteDomain).min(1).max(20)
export const LinkGapTasksInput = z.strictObject({
  domains: taskDomains.describe('Domains from link_gaps.'),
})
export const LostLinkTasksInput = z.strictObject({
  domains: taskDomains.describe('Lost domains.'),
  ...betweenLists,
})
export const LinkTasksOpened = z.strictObject({
  tasks: z.array(
    z.strictObject({
      domain: text,
      taskId: PackageId,
      // same: it exists, open or done. dismissed: people removed it, so it stays removed.
      status: TaskCreated.shape.status,
    }),
  ),
})
export const SourcesInput = z.strictObject({ filter, search: words, sort })
export const Sources = z.strictObject({
  sources: z.strictObject({
    links: z.strictObject({ day: Day.nullable(), domains: count }),
    search: z.strictObject({ day: Day.nullable(), domains: count }),
    visits: z.strictObject({ from: Day.nullable(), to: Day.nullable(), domains: count }),
  }),
  counts: z.record(text, count),
  items: z.array(
    z.strictObject({
      domain: text,
      state: MergedState,
      // links: market data, search: Search Console import, visits: own visitors.
      origins: z.array(BacklinkOrigin),
      authority: score.nullable(),
      links: count.nullable(),
      visits: count.nullable(),
      first: Day.nullable(),
      last: Day.nullable(),
    }),
  ),
})
export const UnlinkedInput = z.strictObject({
  span: z
    .enum(['7d', '1m', '3m', '6m', '12m', '16m'])
    .optional()
    .describe('Newest clicks of this length. 1m if left out.'),
  search: words,
  clicksMin: count.optional().describe('1 if left out.'),
  sort,
})
export const UnlinkedPages = z.strictObject({
  linkDay: Day.nullable(),
  // The saved links are an excerpt, so a page may have one after all.
  partial: z.boolean(),
  items: z.array(z.strictObject({ url: text, clicks: count, impressions: count })),
})

// ---------------------------------------------------------------- saved fetches and imports
export const Imports = z.strictObject({
  imports: z.array(
    z.strictObject({
      // The day of the export, which also names it for deleting.
      id: Day,
      domains: count,
      links: count,
      pages: count,
      importedAt: Instant,
    }),
  ),
})
const url = z.string().trim().min(8).max(2100)
export const ImportOnly = z.strictObject({ id: Day.describe('Day of the import.') })
export const ListOnly = z.strictObject({ id: Id })
export const ImportInput = z.strictObject({
  day: Day.describe('Day of the export. Only supplied file types replace data for that day.'),
  preview: z.boolean().optional().describe('true if left out: only counts what is new.'),
  sites: z
    .array(z.strictObject({ domain: WebsiteDomain, pages: count.nullable(), targets: count.nullable() }))
    .max(searchImportRows)
    .optional()
    .describe('Report "Top linking sites".'),
  links: z
    .array(z.strictObject({ from: url, seen: Day.nullable() }))
    .max(searchImportRows)
    .optional()
    .describe('Report "Latest links" or "More sample links".'),
  pages: z
    .array(z.strictObject({ url, links: count, domains: count.nullable() }))
    .max(searchImportRows)
    .optional()
    .describe('Report "Top linked pages".'),
})
export const ImportResult = z.strictObject({
  day: Day,
  saved: z.boolean(),
  domains: count,
  added: count,
  known: count,
  sample: z.array(z.strictObject({ domain: text, known: z.array(BacklinkOrigin) })),
})

// ---------------------------------------------------------------- decisions
const decision = {
  flag: z
    .enum([...LinkFlag.options, 'none'])
    .optional()
    .describe('ignored domains leave the profile and the link gaps. none takes the mark away.'),
  note: LinkNote.nullable().optional(),
}
export const FlagDomain = z.strictObject({
  domain: WebsiteDomain.describe('A linking domain.'),
  ...decision,
})
export const FlagDomains = z.strictObject({
  domains: z.array(WebsiteDomain).min(1).max(500).describe('Linking domains.'),
  ...decision,
})
// Domains that carry the decision now, also those that had it before.
export const Flagged = z.strictObject({ changed: count })

// ---------------------------------------------------------------- do the links still exist
export const VerifyInput = z.strictObject({
  ...domainInput,
  links: z
    .array(z.strictObject({ from: url, to: url }))
    .min(1)
    .max(linkCheckLimit)
    .optional()
    .describe('Saved links of the domain. The strongest ones if left out.'),
  strongest: z
    .int()
    .min(1)
    .max(linkCheckLimit)
    .optional()
    .describe('How many of the strongest links, 100 if left out.'),
  authorityMin,
})
export const Verification = z.strictObject({
  id: Id,
  domain: text,
  day: Day,
  state: z.enum(['running', 'complete', 'stopped']),
  startedAt: Instant,
  finishedAt: Instant.nullable(),
  total: count,
  waiting: count,
  present: count,
  changed: count,
  gone: count,
  unknown: count,
})
export const VerificationStarted = z.strictObject({ runId: Id, verification: Verification })
export const Verifications = z.strictObject({ verifications: z.array(Verification) })
const LinkResult = z.enum(['present', 'changed', 'gone', 'unknown'])
export const VerificationInput = z.strictObject({
  id: Id.describe('Of the check, as backlinks_verify answers it.'),
  result: LinkResult.optional(),
})
export const VerifiedLinks = z.strictObject({
  verification: Verification,
  items: z.array(
    z.strictObject({
      from: text,
      to: text,
      // unknown: nothing can be said, reason tells why. It does not mean the link is gone.
      result: LinkResult.nullable(),
      reason: LinkCheckReason.nullable(),
      status,
      changes: z.array(LinkChange),
      anchor: text.nullable(),
      now: z.strictObject({ to: text, anchor: text.nullable(), follow: z.boolean() }).nullable(),
      checkedAt: Instant.nullable(),
    }),
  ),
})

// ---------------------------------------------------------------- checks of other domains
const check = CheckNumber.describe('Number of the check.')
export const CheckPart = z.enum([
  'link_figures',
  'link_history',
  'linking_domains',
  'links',
  'lost_links',
  'anchors',
  'linked_pages',
])
export const checkPartOf = {
  linkTotals: 'link_figures',
  linkHistory: 'link_history',
  referrers: 'linking_domains',
  links: 'links',
  lostLinks: 'lost_links',
  anchors: 'anchors',
  linkPages: 'linked_pages',
} as const satisfies Record<(typeof checkModules)[number], z.infer<typeof CheckPart>>
const Check = z.strictObject({
  check: CheckNumber,
  domain: text,
  state: CheckState,
  startedAt: Instant,
  parts: z.array(z.strictObject({ part: CheckPart, day: Day, rows: count, total: count.nullable() })),
})
export const Checks = z.strictObject({ items: z.array(Check) })
export const CheckOnly = z.strictObject({ check })
export const CheckDetails = z.strictObject({
  ...Check.shape,
  figures: z.strictObject(linkTotals).nullable(),
})
export const CheckRowsInput = z.strictObject({
  check,
  part: CheckPart.optional().describe('linking_domains if left out.'),
})
// The link has already been validated and its two addresses normalized.
export const CheckLink = z.strictObject({ ...MarketLink.shape, from: z.string(), to: z.string() })
export const CheckRows = z.strictObject({
  check: CheckNumber,
  part: CheckPart,
  day: Day.nullable(),
  items: z.array(
    z.strictObject({
      detail: CheckLink.nullable(),
      domain: text.nullable(),
      url: text.nullable(),
      to: text.nullable(),
      anchor: text.nullable(),
      day: Day.nullable(),
      links: count.nullable(),
      linkingDomains: count.nullable(),
      authority: score.nullable(),
      spam: score.nullable(),
      follow: z.boolean().nullable(),
      first: Day.nullable(),
    }),
  ),
})
export const CheckStopped = z.strictObject({
  check: CheckNumber,
  stopped: z.boolean().describe('false: it had ended before.'),
})
export const Adopted = CheckAdopted.omit({ workspaceId: true, missing: true }).extend({
  missing: z.array(
    z.strictObject({
      part: CheckPart,
      reason: z.enum(['erased', 'expired', 'unproven', 'lost']),
      rows: count,
    }),
  ),
})
export const CheckExportInput = z.strictObject({
  check,
  part: CheckRowsInput.shape.part,
  format: Format,
})

export const SecondFileInput = z.strictObject({
  ...domainInput,
  search: words,
  ...SuppliedFile.pick({ part: true, listId: true, sort: true, descending: true }).shape,
})
export const linkFiles = [
  ...tableNames,
  'changes',
  'sources',
  'unlinked_pages',
  'verification',
  'second_source',
] as const
export const LinkExportInput = z.strictObject({
  type: z.enum(linkFiles),
  part: SecondFileInput.shape.part.optional().describe('Required for second_source.'),
  ...SecondFileInput.pick({ listId: true, sort: true, descending: true }).shape,
  format: Format,
  ...DomainsInput.omit({ sort: true }).shape,
  of: LinkChangesInput.shape.of,
  ...betweenLists,
  state: LinkChangesInput.shape.state,
  span: UnlinkedInput.shape.span.describe('Window for new entries (3m) or unlinked page clicks (1m).'),
  clicksMin: UnlinkedInput.shape.clicksMin,
  id: Id.optional().describe('Only with verification.'),
  result: LinkResult.optional().describe('Only with verification.'),
})
