import { z } from 'zod'
import { Identity, OrganizationId, Revision, Site, WorkspaceId } from './access.ts'
import { reasonEnum, type FailureFamily } from './errors.ts'
import { MailAddress, ReportConsent } from './mail.ts'
import { DocumentId, DocumentTitle, plainText, Report, ReportBrand } from './documents.ts'
import { TemplateId } from './report-service.ts'
import { reportChapterMessages, reportSectionMessages, serpMessages as serp } from './report-text.ts'
export * from './report-text.ts'
export * from './report-sections.ts'
export * from './report-parts.ts'
export * from './report-chapters.ts'
export * from './report-compose.ts'
export * from './report-service.ts'

// The web catalog spreads both dictionaries under its own keys.
export const reportMessages = { ...reportSectionMessages, ...reportChapterMessages }
export const serpMessages = { ...serp }

export const ReleaseState = z.strictObject({
  id: DocumentId,
  version: Revision,
  siteRevision: Revision,
  releasedAt: z.int().positive().nullable(),
  recipients: z.int().nonnegative(),
  eligible: z.boolean(),
  restricted: z.boolean().optional(),
})
export type ReleaseState = z.infer<typeof ReleaseState>
export const ReleaseCommand = ReleaseState.pick({ id: true, version: true, siteRevision: true }).extend({
  action: z.enum(['release', 'withdraw']),
  confirmed: z.literal(true),
})
export type ReleaseCommand = z.infer<typeof ReleaseCommand>

// A customer receives an authenticated reading reference, never a document or workspace identifier.
export const SharedReportKey = z.string().regex(/^[a-f0-9]{64}$/)
export const SharedReportSummary = z.strictObject({
  key: SharedReportKey,
  title: DocumentTitle,
  domain: Site.shape.domain,
  period: Report.shape.period,
})
const Question = plainText(1000)
export const ReportReply = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('approve') }),
  z.strictObject({ kind: z.literal('question'), text: Question }),
])
export type ReportReply = z.infer<typeof ReportReply>
export const ReplyState = z.strictObject({ approved: z.boolean(), questions: z.int().min(0).max(3) })
export type ReplyState = z.infer<typeof ReplyState>
export const AnswerQuery = z.strictObject({ ids: z.array(DocumentId).min(1).max(50) })
export const ReportAnswers = z.array(
  z.strictObject({
    reportId: DocumentId,
    version: Revision,
    person: Identity.shape.name,
    kind: z.enum(['approve', 'question']),
    text: Question.nullable(),
    at: z.int().positive(),
  }),
)
export type ReportAnswers = z.infer<typeof ReportAnswers>
export const SharedReport = SharedReportSummary.extend({
  answer: ReplyState.optional(),
  language: Report.shape.language.unwrap(),
  layout: Report.shape.layout,
  intro: Report.shape.intro,
  theme: Report.shape.theme,
  depth: Report.shape.depth,
  brand: Report.shape.brand,
  sections: z
    .array(
      Report.shape.sections.element.pick({
        heading: true,
        text: true,
        date: true,
        metrics: true,
        chapter: true,
        table: true,
        chart: true,
        next: true,
      }),
    )
    .min(1)
    .max(20),
})
export type SharedReport = z.infer<typeof SharedReport>
// Keep the release key when comparing editions. Replies may change between reads.
export const reportEdition = (report: SharedReport): Omit<SharedReport, 'answer'> => {
  const edition = { ...report }
  delete edition.answer
  return edition
}
export const ReportPreview = SharedReport.omit({ key: true, answer: true })
export type ReportPreview = z.infer<typeof ReportPreview>
// A stored report for whoever reads it. A connection gets no purchased data that may not leave
// the application on its way. Such a section keeps its place and its heading.
export const WithheldSection = Report.shape.sections.element
  .pick({ heading: true, chapter: true, part: true, date: true })
  .extend({ withheld: z.literal(true) })
export const ReportView = z.strictObject({
  id: DocumentId,
  // Names it in the address of its page.
  number: z.int().positive(),
  version: Revision,
  title: DocumentTitle,
  createdAt: z.int().positive(),
  updatedAt: z.int().positive(),
  body: Report.extend({
    sections: z.array(z.union([WithheldSection, Report.shape.sections.element])),
  }),
})
export type ReportView = z.infer<typeof ReportView>
export const SharedReportsQuery = z.strictObject({ page: z.int().min(1).max(5000) })
export const sharedReportLimit = 25
export const SharedReportIndex = z.strictObject({
  items: z.array(SharedReportSummary).max(sharedReportLimit),
  more: z.boolean(),
})
export type SharedReportIndex = z.infer<typeof SharedReportIndex>

// Why a planned mail did not go out. Without a mail server it waits a day first.
export const reportSendFamily = {
  access: 'user',
  report: 'user',
  not_shared: 'user',
  limit_reached: 'user',
  recipients: 'user',
  unavailable: 'transient',
} as const satisfies Record<string, FailureFamily>
export const ReportSendFailure = reasonEnum(reportSendFamily)
export type ReportSendFailure = z.infer<typeof ReportSendFailure>

const editionMail = z.enum([
  ...ReportSendFailure.options,
  'planned',
  'cancelled',
  'pending',
  'sent',
  'failed',
])
// A schedule freezes a new edition of a report from stored data. It never buys data.
export const ScheduleCadence = z.enum(['weekly', 'monthly'])
export type ScheduleCadence = z.infer<typeof ScheduleCadence>
// Weekly: ISO weekday 1 (Monday) to 7. Monthly: day 1 to 28 so every month has the slot.
export const ScheduleDay = z.int().min(1).max(28)
const validDay = (plan: { cadence: ScheduleCadence; day: number }) =>
  plan.cadence === 'monthly' || plan.day <= 7
export const ScheduleState = z.enum(['active', 'paused', 'ended'])
export const EditionState = z.enum(['pending', 'ready', 'empty', 'skipped'])
export const editionLimit = 50
export const ReportSchedule = z.strictObject({
  id: DocumentId,
  canChange: z.boolean(),
  schedule: z
    .strictObject({
      version: Revision,
      cadence: ScheduleCadence,
      day: ScheduleDay,
      state: ScheduleState,
      nextAt: z.int().positive().nullable(),
    })
    .refine(validDay)
    .nullable(),
  editions: z
    .array(
      z.strictObject({
        dueAt: z.int().positive(),
        period: Report.shape.period,
        state: EditionState,
        mail: z.strictObject({ state: editionMail }).nullish(),
        documentId: DocumentId.nullable(),
      }),
    )
    .max(editionLimit),
})
export type ReportSchedule = z.infer<typeof ReportSchedule>
export const ScheduleCommand = z.discriminatedUnion('action', [
  z
    .strictObject({
      id: DocumentId,
      version: Revision.nullable(),
      action: z.literal('save'),
      cadence: ScheduleCadence,
      day: ScheduleDay,
    })
    .refine(validDay),
  z.strictObject({ id: DocumentId, version: Revision, action: z.enum(['pause', 'resume', 'end']) }),
])
export type ScheduleCommand = z.infer<typeof ScheduleCommand>

// Public report links (ADR 0010): /r/<id>#<secret>. The secret travels only in the
// fragment and in a POST body. The server stores its SHA-256 digest.
export const PublicLinkId = z.string().regex(/^[A-Za-z0-9_-]{12}$/)
export const PublicLinkSecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const PublicLinkExpiry = z.enum(['30d', '90d', '1y', 'never'])
export type PublicLinkExpiry = z.infer<typeof PublicLinkExpiry>
export const publicLinkDays = { '30d': 30, '90d': 90, '1y': 365, never: null } as const
export const PublicLinkPassword = z.string().min(8).max(200)
export const PublicLinkInfo = z.strictObject({
  id: PublicLinkId,
  createdAt: z.int().positive(),
  expiresAt: z.int().positive().nullable(),
  revokedAt: z.int().positive().nullable(),
  views: z.int().nonnegative(),
  lastViewedAt: z.int().positive().nullable(),
  firstViewedAt: z.int().positive().nullable(),
  password: z.boolean(),
})
export type PublicLinkInfo = z.infer<typeof PublicLinkInfo>
export const PublicLinks = z.strictObject({ items: z.array(PublicLinkInfo).max(50) })
export const CreatePublicLink = z.strictObject({
  expiry: PublicLinkExpiry,
  password: PublicLinkPassword.optional(),
  confirmed: z.literal(true),
})
export type CreatePublicLink = z.infer<typeof CreatePublicLink>
export const CreatedPublicLink = PublicLinkInfo.extend({ secret: PublicLinkSecret })
export type CreatedPublicLink = z.infer<typeof CreatedPublicLink>
export const OpenPublicReport = z.strictObject({
  id: PublicLinkId,
  secret: PublicLinkSecret,
  password: z.string().min(1).max(200).optional(),
})
export type OpenPublicReport = z.infer<typeof OpenPublicReport>
// Unknown, revoked, expired, foreign and wrong secrets all answer not_found.
export const PublicReportResult = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('password'), retry: z.boolean() }),
  z.strictObject({ state: z.literal('ready'), report: ReportPreview }),
])
export type PublicReportResult = z.infer<typeof PublicReportResult>

// Branding (report_delivery.sql). The organization default and an optional complete
// override per website. Sender name and reply address shape the delivery e-mail.
export { ReportBrand } from './documents.ts'
const BrandRecord = z.strictObject({
  version: z.int().positive(),
  brand: ReportBrand,
  senderName: z.string().trim().min(1).max(120).nullable(),
  replyTo: MailAddress.nullable(),
  updatedAt: z.int().positive(),
})
export const BrandState = z.strictObject({
  workspaceId: WorkspaceId,
  canManageSite: z.boolean(),
  canManageOrg: z.boolean(),
  organization: BrandRecord.nullable(),
  site: BrandRecord.nullable(),
})
export type BrandState = z.infer<typeof BrandState>
// The default alone, read and changed without a website. No brand yet is version 0.
export const OrganizationBrand = z.strictObject({
  organizationId: OrganizationId,
  canChange: z.boolean(),
  brand: BrandRecord.nullable(),
})
export type OrganizationBrand = z.infer<typeof OrganizationBrand>
// What the start page of the own website shows. A missing value was not found there.
export const BrandHints = z.strictObject({
  primary: ReportBrand.shape.primary.nullable(),
  accent: ReportBrand.shape.accent.nullable(),
  font: ReportBrand.shape.font.nullable(),
  logoLight: ReportBrand.shape.logoLight,
  logoDark: ReportBrand.shape.logoDark,
})
export type BrandHints = z.infer<typeof BrandHints>
// `reached` is false when the page could not be read, and then every hint is missing.
export const BrandSuggestion = BrandHints.extend({ url: z.url(), reached: z.boolean() })
export type BrandSuggestion = z.infer<typeof BrandSuggestion>
export const SaveBrand = z.strictObject({
  scope: z.enum(['org', 'site']),
  version: z.int().min(0),
  // Null removes the website override, so the organization default applies again.
  brand: ReportBrand.nullable(),
  senderName: z.string().trim().min(1).max(120).nullable(),
  replyTo: MailAddress.nullable(),
})
export type SaveBrand = z.infer<typeof SaveBrand>
export const SaveOrganizationBrand = SaveBrand.omit({ scope: true }).extend({ brand: ReportBrand })
export type SaveOrganizationBrand = z.infer<typeof SaveOrganizationBrand>
// The brand in force for one website: its override, else the organization default.
export function effectiveBrand(state: BrandState | undefined) {
  return state?.site ?? state?.organization ?? null
}

// Where a brand starts that nobody set up yet.
export function neutralBrand(organization: string): ReportBrand {
  const letters = organization.match(/[\p{L}\p{N}]+/gu)?.map((word) => word.slice(0, 1)) ?? []
  return {
    agency: organization,
    initials: (letters.join('') || 'CF').slice(0, 2).toUpperCase(),
    contact: null,
    footer: null,
    primary: '#1f4e5f',
    accent: '#e08a3c',
    font: 'modern',
    logoLight: null,
    logoDark: null,
  }
}

// Delivery: one public link e-mailed to up to five external addresses.
export const recipientLimit = 5
const Recipients = z
  .array(MailAddress)
  .max(recipientLimit)
  .refine((list) => new Set(list.map((a) => a.toLowerCase())).size === list.length)
export const ReportPdf = z.boolean().optional()
export const SendReport = z.strictObject({
  pdf: ReportPdf,
  delivery: z.uuid().optional(),
  recipients: Recipients.min(1),
  note: z.string().trim().min(1).max(2000).optional(),
  expiry: PublicLinkExpiry,
  confirmed: z.literal(true),
})
export type SendReport = z.infer<typeof SendReport>
export const reportMailFamily = {
  ...reportSendFamily,
  unresolved: 'user',
  server_changed: 'user',
} as const satisfies Record<string, FailureFamily>
export const ReportMailFailure = reasonEnum(reportMailFamily)
export const ReportMailWay = z.enum(['connect', 'smtp']).nullable()
export const ReportMailStatus = z.strictObject({
  askedAt: z.int().positive().optional(),
  nextAttemptAt: z.int().positive().optional(),
  waiting: z.enum(['unavailable', 'delayed', 'limit', 'recipient_limit', 'confirmation']).optional(),
  unclear: z.literal(true).optional(),
  consent: ReportConsent,
  sentAt: z.int().positive().nullable(),
  failure: ReportMailFailure.nullable(),
})
export const SentReport = z.strictObject({
  link: CreatedPublicLink,
  connect: z
    .array(ReportMailStatus.extend({ address: MailAddress }))
    .max(recipientLimit)
    .optional(),
  queued: z.int().nonnegative(),
})
export type SentReport = z.infer<typeof SentReport>

// The same mail now or later. An address a connection names for the first time waits until a
// person allows it once in the application, and nothing is sent or planned before.
export const DeliverReport = SendReport.extend({ at: z.int().positive().optional() })
export type DeliverReport = z.infer<typeof DeliverReport>
export const DeliveredReport = z.discriminatedUnion('state', [
  SentReport.extend({ state: z.literal('sent') }),
  z.strictObject({ state: z.literal('planned'), id: z.uuid(), at: z.int().positive() }),
  z.strictObject({ state: z.literal('waiting'), recipients: z.array(MailAddress).min(1) }),
])
export type DeliveredReport = z.infer<typeof DeliveredReport>
export const reportPdfFamily = {
  print_failed: 'transient',
  too_large: 'user',
  not_shared: 'user',
} as const satisfies Record<string, FailureFamily>
export const ReportPdfFailure = reasonEnum(reportPdfFamily)
const mailState = z.enum(['pending', 'sent', 'failed'])
export const ReportDeliveries = z.strictObject({
  way: ReportMailWay,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  items: z
    .array(
      z.strictObject({
        id: z.uuid(),
        state: z.enum(['planned', 'sent', 'failed', 'cancelled']),
        at: z.int().positive(),
        note: z.string().nullable(),
        linkId: PublicLinkId.nullable(),
        failure: ReportSendFailure.nullable(),
        pdf: ReportPdf,
        recipients: z.array(
          z.strictObject({
            address: MailAddress,
            state: mailState,
            connect: ReportMailStatus.optional(),
            pdfFailure: ReportPdfFailure.nullable().optional(),
          }),
        ),
      }),
    )
    .max(100),
})
export type ReportDeliveries = z.infer<typeof ReportDeliveries>

// Addresses that may receive reports of a website. Only a person decides.
export const ReportRecipients = z.strictObject({
  way: ReportMailWay,
  workspaceId: WorkspaceId,
  canDecide: z.boolean(),
  items: z
    .array(
      z.strictObject({
        address: MailAddress,
        state: z.enum(['waiting', 'allowed', 'denied']),
        at: z.int().positive(),
        by: z.string().nullable(),
        connection: z.string().nullable(),
        connect: ReportMailStatus.optional(),
        lastSentAt: z.int().positive().nullable(),
      }),
    )
    .max(500),
})
export type ReportRecipients = z.infer<typeof ReportRecipients>
export const DecideRecipient = z.strictObject({
  address: MailAddress,
  decision: z.enum(['allow', 'deny', 'remove']),
})
export type DecideRecipient = z.infer<typeof DecideRecipient>
export const ReportActivityQuery = z.strictObject({ ids: z.array(DocumentId).min(1).max(25) })
export const ReportActivity = z.strictObject({
  workspaceId: WorkspaceId,
  items: z
    .array(
      z.strictObject({
        id: DocumentId,
        links: z.int().nonnegative(),
        firstViewedAt: z.int().positive().nullable(),
        sentAt: z.int().positive().nullable(),
        recipients: z
          .array(
            z.strictObject({
              address: MailAddress,
              state: mailState,
              connect: ReportMailStatus.optional(),
            }),
          )
          .max(recipientLimit),
      }),
    )
    .max(25),
})
export type ReportActivity = z.infer<typeof ReportActivity>
export const RecipientSuggestions = z.array(MailAddress).max(20)

// Recipients of the editions of a scheduled report (docs/reports.md). Readers get an
// empty plan with canManage false.
export const ReportPlan = z.strictObject({
  pdf: ReportPdf,
  mailReady: z.boolean().optional(),
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  canManage: z.boolean(),
  recipients: z.array(MailAddress).max(recipientLimit),
  note: z.string().min(1).max(2000).nullable(),
  // Addresses in the plan that receive nothing until a person allows them.
  waiting: z.array(MailAddress).max(recipientLimit),
  version: z.int().min(0),
})
export type ReportPlan = z.infer<typeof ReportPlan>
export const SaveReportPlan = z.strictObject({
  pdf: ReportPdf,
  version: z.int().min(0),
  recipients: Recipients,
  note: z.string().trim().min(1).max(2000).nullable(),
})
export type SaveReportPlan = z.infer<typeof SaveReportPlan>

// A schedule that starts from a template: the first report, its rhythm and its recipients.
export const ScheduleFromTemplate = z
  .strictObject({
    pdf: ReportPdf,
    id: DocumentId,
    template: TemplateId,
    title: DocumentTitle.optional(),
    cadence: ScheduleCadence,
    day: ScheduleDay,
    recipients: Recipients,
    note: z.string().trim().min(1).max(2000).nullable(),
  })
  .refine(validDay)
export type ScheduleFromTemplate = z.infer<typeof ScheduleFromTemplate>

// All reports of an organization with their schedules, last changed first.
export const ReportDirectoryQuery = z.strictObject({
  site: WorkspaceId.optional(),
  text: z.string().trim().min(1).max(200).optional(),
  draft: z.boolean().optional(),
  scheduled: z.boolean().optional(),
  theme: Report.shape.theme.unwrap().optional(),
  // Reports whose period touches these days.
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: z.int().min(1).max(500).default(50),
  cursor: z
    .string()
    .regex(/^\d{1,15}\.[0-9a-f-]{36}$/)
    .optional(),
})
export type ReportDirectoryQuery = z.input<typeof ReportDirectoryQuery>
export const ReportEntry = z.strictObject({
  answers: ReportAnswers.optional(),
  id: DocumentId,
  workspaceId: WorkspaceId,
  domain: Site.shape.domain,
  title: DocumentTitle,
  version: Revision,
  draft: z.boolean(),
  theme: Report.shape.theme.unwrap(),
  layout: Report.shape.layout.unwrap(),
  language: Report.shape.language.unwrap(),
  period: Report.shape.period,
  createdAt: z.int().positive(),
  updatedAt: z.int().positive(),
  schedule: z
    .strictObject({
      id: z.uuid(),
      cadence: ScheduleCadence,
      day: ScheduleDay,
      state: ScheduleState,
      nextAt: z.int().positive().nullable(),
    })
    .nullable(),
})
export type ReportEntry = z.infer<typeof ReportEntry>
export const ReportDirectory = z.strictObject({
  organizationId: OrganizationId,
  items: z.array(ReportEntry).max(500),
  nextCursor: z.string().nullable(),
})
export type ReportDirectory = z.infer<typeof ReportDirectory>
