import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day } from './analytics.ts'
import { reasonEnum } from './errors.ts'
import { fetchFailureFamily } from './fetch.ts'
import { count, pageOf, Paging } from './market-insights.ts'
import { MarketTarget } from './market-target.ts'
import { MarketDomain } from './market-domain.ts'
import { WebsiteDomain } from './settings.ts'

// The free check whether saved links still stand (docs/backlinks.md, link_checks.sql). The own
// crawler opens the linking pages. Nothing here buys.

// Why nothing can be said about a link. status: the page answered with an error. address: its
// address cannot be opened. incomplete: the address is saved without its query, so another page
// answered.
export const linkCheckReasonFamily = {
  ...fetchFailureFamily,
  status: 'site',
  address: 'user',
  incomplete: 'user',
} as const
export const LinkCheckReason = reasonEnum(linkCheckReasonFamily)
export type LinkCheckReason = z.infer<typeof LinkCheckReason>

export const linkCheckLimit = 500
export const LinkCheckId = z.uuid().brand<'LinkCheckId'>()
export type LinkCheckId = z.infer<typeof LinkCheckId>
const url = z.string().min(1).max(2100)
export const LinkCheckStart = z.strictObject({
  // The website itself when left out.
  domain: MarketDomain.optional(),
  target: MarketTarget.optional(),
  selection: z
    .discriminatedUnion('kind', [
      // Links of the newest saved list, named by both addresses.
      z.strictObject({
        kind: z.literal('links'),
        links: z
          .array(z.strictObject({ from: url, to: url }))
          .min(1)
          .max(linkCheckLimit),
      }),
      // The strongest links of the newest saved list.
      z.strictObject({
        kind: z.literal('strongest'),
        count: z.int().min(1).max(linkCheckLimit).default(100),
        minAuthority: z.int().min(0).max(100).optional(),
      }),
    ])
    .default({ kind: 'strongest', count: 100 }),
})
export type LinkCheckStart = z.input<typeof LinkCheckStart>
export const LinkCheckState = z.enum(['present', 'changed', 'gone', 'unreachable'])
export type LinkCheckState = z.infer<typeof LinkCheckState>
export const LinkChange = z.enum(['target', 'anchor', 'follow'])
export type LinkChange = z.infer<typeof LinkChange>
export const LinkCheck = z.strictObject({
  id: LinkCheckId,
  domain: WebsiteDomain,
  // The day of the saved list the links come from.
  day: Day,
  state: z.enum(['running', 'complete', 'stopped']),
  createdAt: z.int().positive(),
  finishedAt: z.int().positive().nullable(),
  counts: z.strictObject({
    total: count,
    open: count,
    present: count,
    changed: count,
    gone: count,
    unreachable: count,
  }),
})
export type LinkCheck = z.infer<typeof LinkCheck>
export const LinkCheckStarted = z.strictObject({ workspaceId: WorkspaceId, check: LinkCheck })
export const LinkChecks = z.strictObject({
  workspaceId: WorkspaceId,
  checks: z.array(LinkCheck).max(20),
})
export const LinkCheckQuery = z.strictObject({
  id: LinkCheckId,
  state: LinkCheckState.optional(),
  ...Paging,
})
export type LinkCheckQuery = z.input<typeof LinkCheckQuery>
export const LinkCheckRow = z.strictObject({
  from: url,
  to: url,
  // Null while the page waits for its turn.
  state: LinkCheckState.nullable(),
  reason: LinkCheckReason.nullable(),
  status: z.int().min(100).max(599).nullable(),
  changes: z.array(LinkChange).max(3),
  // What the list says and what the page says now.
  anchor: z.string().max(300).nullable(),
  follow: z.boolean().nullable(),
  now: z
    .strictObject({
      to: url,
      anchor: z.string().max(300).nullable(),
      follow: z.boolean(),
    })
    .nullable(),
  checkedAt: z.int().positive().nullable(),
})
export type LinkCheckRow = z.infer<typeof LinkCheckRow>
export const LinkCheckDetail = z.strictObject({
  workspaceId: WorkspaceId,
  check: LinkCheck,
  ...pageOf(LinkCheckRow),
})
