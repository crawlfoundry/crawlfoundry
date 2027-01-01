import { z } from 'zod'
import { visibleIssue, visibleText } from './whitespace.ts'
import { WorkspaceId, Revision, Identity } from './access.ts'
import type { Feature } from './modules.ts'
import { WebsiteDomain, Preferences } from './settings.ts'
import { SearchExport, VisitorExport, Day, Window } from './analytics.ts'
import { Market, PublicPage } from './keywords.ts'
import { contrastOnWhite, textContrast } from './contrast.ts'
import { DocumentId } from './document-id.ts'
import type { LinkScope as LinkTargetScope } from './link-list.ts'
import { DomainSnapshot, SnapshotInfo } from './market-snapshots.ts'
import { Link, MarketLink, PublicAddress, shortText } from './market-link.ts'
import { AreaInfo, AreaMeasurement } from './area-measurement.ts'
import { MapsInfo, MapsMeasurement } from './maps-measurement.ts'
import {
  DocumentReportType,
  DomainReportDocument,
  AnyLinkReportDocument,
  isDomainReport,
  isAnyLinkReport,
  TargetLinkReportDocument,
  TargetReportDocument,
} from './market-reports.ts'
import { isTargetLinkReport, isTargetReport } from './target-report.ts'
export * from './contrast.ts'
export * from './document-id.ts'
export * from './market-snapshots.ts'
export * from './market-link.ts'
export * from './area-measurement.ts'
export * from './area-figures.ts'
export * from './local-business.ts'
export * from './maps-measurement.ts'
export * from './maps-figures.ts'
export * from './local-results.ts'
export * from './local-overview.ts'
export * from './area-now.ts'
export * from './search-operators.ts'
export * from './link-list.ts'
export type LinkScope = LinkTargetScope

// Word, PowerPoint and PDF tools put a vertical tab or a form feed where a line or page ends.
export const plainText = (max: number) =>
  z
    .string()
    .overwrite((text) => text.replace(/[\v\f]/g, '\n'))
    .trim()
    .min(1)
    .max(max)
    .regex(/^(?:[^\p{Cc}\p{Cs}]|[\n\r\t])+$/u)
export const DocumentTitle = shortText(200)
const tag = shortText(60)
export const LinkList = z.strictObject({
  kind: z.literal('links'),
  domain: WebsiteDomain,
  date: Day,
  partial: z.boolean(),
  links: z.array(Link).min(1).max(2000),
})
export type LinkList = z.infer<typeof LinkList>
export const LinkScope = z.union([z.literal('one_per_domain'), WebsiteDomain])
export const MarketLinks = SnapshotInfo.omit({ depth: true, order: true })
  .extend({
    kind: z.literal('marketLinks'),
    links: z.array(MarketLink).max(2000),
    lostOnly: z.literal(true).optional(),
    linkScope: LinkScope.optional(),
  })
  .refine(
    ({ links, domain, date, total, partial, lostOnly, linkScope }) =>
      (!linkScope || (!lostOnly && links.length <= 1000)) &&
      (!lostOnly || links.every((link) => !!link.lost)) &&
      (links.length > 0 || total === 0) &&
      (total === undefined || (partial ? total >= links.length : total === links.length)) &&
      links.every((link) => {
        if (linkScope && linkScope !== 'one_per_domain') {
          const source = new URL(link.from).hostname
          if (source !== linkScope && !source.endsWith('.' + linkScope)) return false
        }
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
  // The name people use. AI answers name a brand, rarely its domain.
  brand: shortText(120).optional(),
  // Other spellings of this name. Without a name they count for nothing.
  names: z.array(shortText(120)).max(20).optional(),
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
export const visibleAnswer = (v: string) => /[^\s\p{Default_Ignorable_Code_Point}]/u.test(v)
export const RecordedAnswer = z.strictObject({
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
export const Answer = RecordedAnswer.extend({
  response: RecordedAnswer.shape.response.refine(visibleAnswer, {
    params: { issue: 'visible_text_required' },
  }),
})
export type Answer = z.infer<typeof Answer>
export const WordRule = z.strictObject({ avoid: shortText(80), use: shortText(80).nullable() })
export const Profile = z.strictObject({
  words: z.array(WordRule).max(100).optional(),
  kind: z.literal('profile'),
  brand: shortText(120),
  audience: plainText(2400),
  offer: plainText(5000),
  tone: plainText(1600).nullable(),
})
export type Profile = z.infer<typeof Profile>
const noteMeta = {
  category: z
    .enum(['brand', 'audience', 'offer', 'tone', 'goal', 'decision', 'fact', 'rule', 'other'])
    .optional(),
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
  url: PublicAddress,
  title: shortText(500),
  text: plainText(150000),
  purpose: plainText(1000),
  term: shortText(180).nullable(),
})
export type Review = z.infer<typeof Review>
const reportStyle = {
  draft: z.boolean().optional(),
  layout: z.enum(['letter', 'ledger', 'cards']).optional(),
  theme: z.enum(['seo', 'work']).optional(),
}
// Customer report chapters (docs/reports.md). A chapter is frozen with formatted
// cells and plain chart numbers, so a later change of a source never alters it.
export const ReportChapter = z.enum([
  'summary',
  'rankShare',
  'movers',
  'newLost',
  'nearFirst',
  'cannibal',
  'serpFeatures',
  'search',
  'searchPages',
  'visitors',
  'health',
  'vitals',
  'rivals',
  'links',
  'ai',
  'local',
  'work',
])
export type ReportChapter = z.infer<typeof ReportChapter>
export const ReportTable = z
  .strictObject({
    columns: z.array(shortText(60)).min(1).max(6),
    // Column indexes holding numbers, aligned right.
    numeric: z.array(z.int().min(0).max(5)).max(6),
    rows: z.array(z.array(shortText(300)).min(1).max(6)).max(25),
    // Set when the table holds fewer rows than there are.
    total: z.int().positive().optional(),
  })
  .refine((t) => t.rows.every((row) => row.length === t.columns.length))
export type ReportTable = z.infer<typeof ReportTable>
export const ReportChart = z
  .strictObject({
    kind: z.enum(['area', 'bars', 'stack', 'ring']),
    labels: z.array(shortText(40)).min(1).max(24),
    series: z
      .array(
        z.strictObject({
          name: shortText(80),
          values: z.array(z.number().finite().nullable()).max(24),
        }),
      )
      .min(1)
      .max(6),
  })
  .refine((c) => c.series.every((s) => s.values.length === c.labels.length))
export type ReportChart = z.infer<typeof ReportChart>
// Branding of customer reports. Colors are checked against white (WCAG 2.x). The main
// color carries text and must reach 4.5:1. An accent below 4.5:1 only fills areas, and
// its text falls back to the main color.
const hex = z.string().regex(/^#[0-9a-f]{6}$/)
// PNG, JPEG or WebP only. An SVG could carry script into the public report.
const logo = z
  .string()
  .max(200_000)
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/)
export const ReportBrand = z
  .strictObject({
    agency: shortText(120),
    initials: z
      .string()
      .trim()
      .min(1)
      .max(3)
      .regex(/^[\p{L}\p{N}]+$/u),
    contact: shortText(240).nullable(),
    footer: shortText(240).nullable(),
    primary: hex,
    accent: hex,
    font: z.enum(['modern', 'classic', 'technical']),
    logoLight: logo.nullable(),
    logoDark: logo.nullable(),
  })
  .refine((b) => contrastOnWhite(b.primary) >= textContrast, { path: ['primary'] })
export type ReportBrand = z.infer<typeof ReportBrand>
export const reportSectionLimit = 20
export const ReportComparison = z.enum(['previous', 'year', 'none'])
export const Report = z.strictObject({
  ...reportStyle,
  rival: DocumentId.optional(),
  brand: ReportBrand.optional(),
  language: z.enum(['de', 'en']).optional(),
  kind: z.literal('report'),
  depth: z.enum(['changes', 'full']).optional(),
  compare: z.union([ReportComparison, Window]).optional(),
  period: Window,
  intro: plainText(2000),
  // Absent only before the server has classified an older report.
  generatedText: z.boolean().optional(),
  sections: z
    .array(
      z.strictObject({
        chapter: ReportChapter.optional(),
        table: ReportTable.optional(),
        chart: ReportChart.optional(),
        next: plainText(600).optional(),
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
        // Where the links of the section come from. Only the server says so (report-origin.ts).
        links: z.enum(['own', 'bought']).optional(),
      }),
    )
    .min(1)
    .max(reportSectionLimit),
})
export type Report = z.infer<typeof Report>

export const DocumentBody = z.discriminatedUnion('kind', [
  SearchExport,
  VisitorExport,
  LinkList,
  DomainSnapshot,
  AreaMeasurement,
  MapsMeasurement,
  MarketLinks,
  DomainReportDocument,
  AnyLinkReportDocument,
  TargetReportDocument,
  TargetLinkReportDocument,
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
  mapsMeasurement: 'keywords',
  marketLinks: 'backlinks',
  domainReport: 'keywords',
  linkReport: 'backlinks',
  targetReport: 'keywords',
  targetLinkReport: 'backlinks',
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
  maps: MapsInfo.optional(),
  areaTrend: z.array(z.int().min(0).max(100).nullable()).max(6).optional(),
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
// Keep older, unreadable answers accessible as documents.
export const Stored = DocumentInfo.extend({
  body: DocumentBody.or(RecordedAnswer),
}).refine((doc) => doc.kind === doc.body.kind)
export type Stored = z.infer<typeof Stored>
export const documentPage = 25
const knowledgeKind = z.enum(['profile', 'note'])
const chamber = Note.shape.chamber.unwrap().or(z.literal('unknown'))
export const KnowledgeSelection = z.strictObject({
  workspaceId: WorkspaceId,
  revision: Revision.optional(),
  entries: z
    .array(z.strictObject({ id: DocumentId, kind: knowledgeKind, version: Revision, chamber }))
    .min(1)
    .max(documentPage)
    .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
})
export type KnowledgeSelection = z.infer<typeof KnowledgeSelection>
export const KnowledgePage = z.strictObject({
  workspaceId: WorkspaceId,
  revision: Revision,
  entries: z
    .array(
      DocumentInfo.extend({
        kind: knowledgeKind,
        body: z.discriminatedUnion('kind', [Profile, Note]),
      }).refine((doc) => doc.kind === doc.body.kind),
    )
    .min(1)
    .max(documentPage),
})
export type KnowledgePage = z.infer<typeof KnowledgePage>
export const noteStates = ['ready', 'open', 'upcoming', 'expired', 'missing'] as const
const NoteFilters = z.strictObject({
  category: Note.shape.category.unwrap().or(z.literal('unknown')).optional(),
  chamber: chamber.optional(),
  state: z.enum(noteStates).optional(),
  meta: shortText(240).optional(),
  origin: Note.shape.origin.optional(),
  grouped: z.literal(true).optional(),
})
const KnowledgeSource = z.strictObject({
  kind: knowledgeKind,
  chamber,
  origin: Note.shape.origin,
  total: z.int().positive(),
  ready: z.int().nonnegative(),
  updatedAt: z.int().positive(),
})
export type KnowledgeSource = z.infer<typeof KnowledgeSource>
export const ReportStatus = z.enum(['all', 'draft', 'ready'])
export type ReportStatus = z.infer<typeof ReportStatus>
const isLocal = (kind: Kind) => kind === 'areaMeasurement' || kind === 'mapsMeasurement'
export const Browse = z
  .strictObject({
    knowledge: NoteFilters.optional(),
    reportStatus: ReportStatus.optional(),
    areaSeries: DocumentId.optional(),
    latestPerArea: z.literal(true).optional(),
    areaTrend: z.literal(true).optional(),
    comparable: SnapshotInfo.pick({
      origin: true,
      delivery: true,
      source: true,
      sourceVersion: true,
      depth: true,
      order: true,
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
  .refine((value) => !value.knowledge || value.kind === 'note')
  .refine((value) => !value.reportStatus || value.kind === 'report')
  .refine((value) => !value.areaSeries || isLocal(value.kind))
  .refine((value) => !value.latestPerArea || (isLocal(value.kind) && !value.areaSeries))
  .refine(
    (value) => !value.areaTrend || (value.latestPerArea === true && value.kind === 'areaMeasurement'),
  )
  .refine(
    ({ kind, reportType }) =>
      !reportType ||
      (kind === 'domainReport' && isDomainReport(reportType)) ||
      (kind === 'linkReport' && isAnyLinkReport(reportType)) ||
      (kind === 'targetReport' && isTargetReport(reportType)) ||
      (kind === 'targetLinkReport' && isTargetLinkReport(reportType)),
  )
  .refine(({ kind, domain, market, from, to, comparable }) =>
    isLocal(kind) ||
    kind === 'domainReport' ||
    kind === 'linkReport' ||
    kind === 'targetReport' ||
    kind === 'targetLinkReport'
      ? !comparable && (!from || !to || from <= to)
      : kind === 'domainSnapshot' || kind === 'marketLinks'
        ? (!from || !to || from <= to) &&
          (!comparable ||
            (!!domain && !!market && (kind === 'domainSnapshot') === (comparable.depth !== undefined)))
        : !domain && !market && !from && !to && !comparable,
  )
export type Browse = z.infer<typeof Browse>
export const Index = z.strictObject({
  workspaceId: WorkspaceId,
  revision: Revision.optional(),
  sources: z.array(KnowledgeSource).max(documentPage).optional(),
  noteTotal: z.int().nonnegative().optional(),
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
  body: DocumentBody.refine(
    (body) => body.kind !== 'prompt' || (visibleText(body.text) && visibleText(body.brand)),
    visibleIssue,
  ),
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
