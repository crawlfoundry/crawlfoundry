import { z } from 'zod'
import { WorkspaceId, Revision, Identity } from './access.ts'
import type { Feature } from './modules.ts'
import { WebsiteDomain, Preferences } from './settings.ts'
import { SearchExport, VisitorExport, Day, Window } from './analytics.ts'
import { Market, PublicPage } from './keywords.ts'
import { Authority, DomainSnapshot, SnapshotInfo } from './market-snapshots.ts'
import { AreaInfo, AreaMeasurement } from './area-measurement.ts'
import {
  DocumentReportType,
  DomainReportDocument,
  LinkReportDocument,
  isDomainReport,
  isLinkReport,
} from './market-reports.ts'
export * from './market-snapshots.ts'
export * from './area-measurement.ts'

export const DocumentId = z.uuid().toLowerCase().brand<'Document'>()
export type DocumentId = z.infer<typeof DocumentId>
export const shortText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
export const plainText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^(?:[^\p{Cc}\p{Cs}]|[\n\r\t])+$/u)
export const DocumentTitle = shortText(200)
const tag = shortText(60)
const address = PublicPage.transform((value) => new URL(value).href)
export const Link = z
  .strictObject({
    from: address,
    to: address,
    anchor: shortText(300).nullable(),
    follow: z.boolean().nullable(),
    first: Day.nullable(),
    lost: Day.nullable(),
  })
  .refine((row) => !row.first || !row.lost || row.first <= row.lost)
export type Link = z.infer<typeof Link>
export const LinkList = z.strictObject({
  kind: z.literal('links'),
  domain: WebsiteDomain,
  date: Day,
  partial: z.boolean(),
  links: z.array(Link).min(1).max(2000),
})
export type LinkList = z.infer<typeof LinkList>
export const MarketLink = Link.safeExtend({
  // Platform and authority refer to the referring page. Status is the target's HTTP response.
  platform: shortText(64).optional(),
  authority: Authority.optional(),
  status: z.int().min(100).max(599).optional(),
})
export type MarketLink = z.infer<typeof MarketLink>
export const MarketLinks = SnapshotInfo.omit({ depth: true })
  .extend({
    kind: z.literal('marketLinks'),
    links: z.array(MarketLink).max(2000),
  })
  .refine(
    ({ links, domain, date, total, partial }) =>
      (links.length > 0 || total === 0) &&
      (total === undefined || (partial ? total >= links.length : total === links.length)) &&
      links.every((link) => {
        const host = new URL(link.to).hostname
        return (
          (host === domain || host.endsWith('.' + domain)) &&
          (!link.first || link.first <= date) &&
          (!link.lost || link.lost <= date)
        )
      }),
  )
export type MarketLinks = z.infer<typeof MarketLinks>
export const Competitor = z.strictObject({
  kind: z.literal('competitor'),
  domain: WebsiteDomain,
  market: Preferences.shape.market,
  note: plainText(600).nullable(),
})
export type Competitor = z.infer<typeof Competitor>
export const Prompt = z.strictObject({
  kind: z.literal('prompt'),
  text: plainText(1200),
  market: Preferences.shape.market,
  language: Preferences.shape.language,
  brand: shortText(120),
  tracked: z.boolean(),
})
export type Prompt = z.infer<typeof Prompt>
export const Answer = z.strictObject({
  kind: z.literal('answer'),
  prompt: DocumentId,
  model: shortText(100),
  observedAt: z.int().positive(),
  response: plainText(48000),
  mentionRank: z.int().min(1).max(1000).optional(),
  citations: z.array(PublicPage).max(50),
  sources: z.array(PublicPage).max(50),
  followUps: z.array(shortText(200)).max(25),
})
export type Answer = z.infer<typeof Answer>
export const Profile = z.strictObject({
  kind: z.literal('profile'),
  brand: shortText(120),
  audience: plainText(2400),
  offer: plainText(5000),
  tone: plainText(1600).nullable(),
})
export type Profile = z.infer<typeof Profile>
const noteMeta = {
  category: z.enum(['brand', 'audience', 'offer', 'tone', 'fact', 'rule', 'other']).optional(),
  chamber: z.enum(['client', 'competitor', 'industry']).optional(),
  validFrom: Day.optional(),
  validUntil: Day.optional(),
}
export const Note = z
  .strictObject({
    ...noteMeta,
    kind: z.literal('note'),
    content: plainText(150000),
    origin: shortText(240).nullable(),
    tags: z.array(tag).max(12),
    reviewed: z.boolean(),
  })
  .refine((note) => !note.validFrom || !note.validUntil || note.validFrom <= note.validUntil)
export type Note = z.infer<typeof Note>
export const Review = z.strictObject({
  kind: z.literal('review'),
  url: address,
  title: shortText(500),
  text: plainText(150000),
  purpose: plainText(1000),
  term: shortText(180).nullable(),
})
export type Review = z.infer<typeof Review>
const reportStyle = {
  draft: z.boolean().optional(),
  layout: z.enum(['letter', 'ledger', 'cards']).optional(),
}
export const Report = z.strictObject({
  ...reportStyle,
  language: z.enum(['de', 'en']).optional(),
  kind: z.literal('report'),
  period: Window,
  intro: plainText(2000),
  sections: z
    .array(
      z.strictObject({
        part: z
          .enum([
            'audit',
            'visitors',
            'vitals',
            'search',
            'work',
            'rankings',
            'competition',
            'backlinks',
            'visibility',
          ])
          .optional(),
        heading: DocumentTitle,
        metrics: z
          .array(
            z
              .strictObject({
                label: shortText(80),
                value: shortText(60),
                previous: shortText(60).optional(),
                change: shortText(60).optional(),
              })
              .refine((metric) => !metric.change || !!metric.previous),
          )
          .max(12)
          .optional(),
        text: plainText(10000),
        source: shortText(240),
        date: Day,
      }),
    )
    .min(1)
    .max(15),
})
export type Report = z.infer<typeof Report>

export const DocumentBody = z.discriminatedUnion('kind', [
  SearchExport,
  VisitorExport,
  LinkList,
  DomainSnapshot,
  AreaMeasurement,
  MarketLinks,
  DomainReportDocument,
  LinkReportDocument,
  Competitor,
  Prompt,
  Answer,
  Profile,
  Note,
  Review,
  Report,
])
export type DocumentBody = z.infer<typeof DocumentBody>
export const ownerOf = {
  search: 'googleSearch',
  traffic: 'monitoring',
  links: 'backlinks',
  domainSnapshot: 'keywords',
  areaMeasurement: 'keywords',
  marketLinks: 'backlinks',
  domainReport: 'keywords',
  linkReport: 'backlinks',
  competitor: 'competition',
  prompt: 'visibility',
  answer: 'visibility',
  profile: 'knowledge',
  note: 'knowledge',
  report: 'reports',
  review: 'content',
} as const satisfies Record<DocumentBody['kind'], Feature>
export const Kind = z.enum(Object.keys(ownerOf) as (keyof typeof ownerOf)[])
export type Kind = z.infer<typeof Kind>
export const DocumentInfo = z.strictObject({
  ...reportStyle,
  snapshot: SnapshotInfo.optional(),
  reportType: DocumentReportType.optional(),
  area: AreaInfo.optional(),
  period: Window.optional(),
  note: z
    .strictObject({
      ...noteMeta,
      origin: Note.shape.origin,
      reviewed: Note.shape.reviewed,
      tags: Note.shape.tags.optional(),
    })
    .optional(),
  workspaceId: WorkspaceId,
  id: DocumentId,
  kind: Kind,
  title: DocumentTitle,
  createdAt: z.int().positive(),
  updatedAt: z.int().positive(),
  version: Revision,
})
export type DocumentInfo = z.infer<typeof DocumentInfo>
export const Stored = DocumentInfo.extend({ body: DocumentBody }).refine(
  (doc) => doc.kind === doc.body.kind,
)
export type Stored = z.infer<typeof Stored>
export const ReportStatus = z.enum(['all', 'draft', 'ready'])
export type ReportStatus = z.infer<typeof ReportStatus>
export const Browse = z
  .strictObject({
    reportStatus: ReportStatus.optional(),
    areaSeries: DocumentId.optional(),
    comparable: SnapshotInfo.pick({
      origin: true,
      delivery: true,
      source: true,
      sourceVersion: true,
      depth: true,
    }).optional(),
    domain: WebsiteDomain.optional(),
    market: Market.optional(),
    from: Day.optional(),
    to: Day.optional(),
    kind: Kind,
    reportType: DocumentReportType.optional(),
    text: shortText(200).optional(),
    page: z.int().min(1).max(5000),
  })
  .refine((value) => !value.reportStatus || value.kind === 'report')
  .refine((value) => !value.areaSeries || value.kind === 'areaMeasurement')
  .refine(
    ({ kind, reportType }) =>
      !reportType ||
      (kind === 'domainReport' && isDomainReport(reportType)) ||
      (kind === 'linkReport' && isLinkReport(reportType)),
  )
  .refine(({ kind, domain, market, from, to, comparable }) =>
    kind === 'areaMeasurement' || kind === 'domainReport' || kind === 'linkReport'
      ? !comparable && (!from || !to || from <= to)
      : kind === 'domainSnapshot' || kind === 'marketLinks'
        ? (!from || !to || from <= to) &&
          (!comparable ||
            (!!domain && !!market && (kind === 'domainSnapshot') === (comparable.depth !== undefined)))
        : !domain && !market && !from && !to && !comparable,
  )
export type Browse = z.infer<typeof Browse>
export const documentPage = 25
export const Index = z.strictObject({
  workspaceId: WorkspaceId,
  items: z
    .array(
      DocumentInfo.extend({
        author: Identity.shape.name.optional(),
        releasedAt: z.int().positive().optional(),
      }),
    )
    .max(documentPage),
  total: z.int().nonnegative(),
})
export type Index = z.infer<typeof Index>
export const SaveDocument = z.strictObject({
  id: DocumentId,
  version: Revision.nullable(),
  title: DocumentTitle,
  body: DocumentBody,
  maximumCents: z.literal(0),
})
export type SaveDocument = z.infer<typeof SaveDocument>
export const DeleteDocument = z.strictObject({
  kind: Kind,
  id: DocumentId,
  version: Revision,
  confirmed: z.literal(true),
})
export type DeleteDocument = z.infer<typeof DeleteDocument>
export const Removed = z.strictObject({
  workspaceId: WorkspaceId,
  id: DocumentId,
  receipt: z.string().regex(/^[a-f0-9]{64}$/),
})
