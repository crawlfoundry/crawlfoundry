import { z } from 'zod'
import {
  DocumentTitle,
  plainText,
  ReportBrand,
  ReportChapter,
  reportSectionLimit,
} from '../documents.ts'
import { MailAddress } from '../mail.ts'
import {
  PublicLinkId,
  PublicLinkPassword,
  ReportDeliveries,
  ReportDraft,
  ReportRecipients,
  ReportSettings,
  reportSources,
  ReportStep,
  ScheduleCadence,
  ScheduleState,
  SaveReportPlan,
  SendReport,
  TemplateName,
} from '../shared-reports.ts'
import { Day, GivenDay, Id, Instant, largestNumber, periodInput, searchTerm } from './common.ts'

// Rows the examples below name. tests/capabilities/reports.ts creates them.
export const sample = {
  report: '9e907000-0000-4000-8000-000000000001',
  draft: '9e907000-0000-4000-8000-000000000002',
  spare: '9e907000-0000-4000-8000-000000000003',
  trashed: '9e907000-0000-4000-8000-000000000004',
  template: '9e907000-0000-4000-8000-000000000011',
  otherTemplate: '9e907000-0000-4000-8000-000000000014',
  spareTemplate: '9e907000-0000-4000-8000-000000000012',
  trashedTemplate: '9e907000-0000-4000-8000-000000000013',
  link: 'agentlink-01',
  // Planned, so that it can be called off.
  delivery: '9e907000-0000-4000-8000-000000000021',
  // Nobody allowed this one yet, so it gets nothing.
  recipient: 'kontakt@kunde.example',
  // recipientKey of former@kunde.example.
  recipientId: '6407bcb1f79cd608bb20',
} as const

const text = z.string()
const total = z.int().min(0)
const { theme, depth, layout, language, chapters, compare } = ReportSettings.shape
const State = z.enum(['draft', 'finished'])
const Period = z.strictObject({ from: Day, to: Day })
const reportId = Id.describe('ID of the report from reports_get with view list.')
const version = z
  .int()
  .min(0)
  .max(largestNumber)
  .describe('The version you read. Somebody else changed it if it differs.')

// What a report shows. Without them the template decides, then the usual choice.
const choices = {
  theme: theme
    .optional()
    .describe(
      'seo shows results, work shows completed tasks and next steps with page paths and available results.',
    ),
  depth: depth.optional().describe('full shows everything, changes only what moved.'),
  layout: layout.optional(),
  language: language.optional(),
  chapters: chapters
    .optional()
    .describe(
      'In the order you want, all if left out. summary always stands first and needs two others.',
    ),
  compare: compare.optional().describe('The period next to it. previous if left out.'),
}
const texts = ReportDraft.shape.texts.describe(
  'Your own words for a chapter, such as a summary, a recommendation or its heading.',
)
const words = {
  title: ReportDraft.shape.title,
  intro: ReportDraft.shape.intro.describe('The text at the top, written for the client.'),
  texts,
}
const span = {
  ...periodInput,
  period: periodInput.period.describe(
    'Ends on the last day with data. The last full month if nothing is given.',
  ),
}
const about = {
  ...span,
  ...choices,
  templateId: Id.optional().describe('Starts from this template. Your other fields win.'),
  rivalId: Id.optional().describe('The saved competitor to compare with. The newest if left out.'),
}

export const ReportsInput = z.strictObject({
  state: State.optional(),
  search: searchTerm(200).optional().describe('Words of the title.'),
  theme: theme.optional(),
  scheduled: z.boolean().optional().describe('Only reports that repeat, or only the others.'),
  from: GivenDay.optional().describe('Reports whose period reaches this day or later.'),
  to: GivenDay.optional().describe('Reports whose period starts on this day or before.'),
})
const row = {
  id: Id,
  title: text,
  state: State,
  period: Period,
  theme,
  language,
  version: z.int(),
  updatedAt: Instant,
  // How it repeats. Change it with schedules_save.
  schedule: z
    .strictObject({
      id: Id,
      cadence: ScheduleCadence,
      day: z.int(),
      state: ScheduleState,
      nextAt: Instant.nullable(),
    })
    .nullable(),
}
export const Reports = z.strictObject({
  items: z.array(
    z.strictObject({
      ...row,
      sentAt: Instant.nullable(),
      recipients: total,
      // First time somebody opened one of its links.
      openedAt: Instant.nullable(),
      openLinks: total,
    }),
  ),
})
export const TeamReports = z.strictObject({
  items: z.array(z.strictObject({ ...row, siteId: Id, domain: text })),
})

const Metric = z.strictObject({
  label: text,
  value: text,
  previous: text.optional(),
  change: text.optional(),
})
const Section = z.strictObject({
  // Its place, for reports_save.
  index: z.int().min(0),
  chapter: ReportChapter.nullable(),
  heading: text,
  // As of this day.
  date: Day.nullable(),
  text: text.optional(),
  metrics: z.array(Metric).optional(),
  table: z.strictObject({ columns: z.array(text), rows: z.array(z.array(text)), total }).optional(),
  chart: z
    .strictObject({
      labels: z.array(text),
      series: z.array(z.strictObject({ name: text, values: z.array(z.number().nullable()) })),
    })
    .optional(),
  next: text.optional(),
  // Purchased data that stays in the application.
  withheld: z.literal(true).optional(),
})
export type Section = z.infer<typeof Section>
// What brings the figures of an empty chapter.
const Steps = z.array(ReportStep)
const rows = z.int().min(0).max(25).optional()
const view = {
  only: z
    .array(ReportChapter)
    .min(1)
    .max(ReportChapter.options.length)
    .optional()
    .describe('Only these chapters.'),
  rows: rows.describe('Rows of each table. 0 if left out.'),
  charts: z.boolean().optional().describe('Also the values behind the charts.'),
}
const brand = ReportBrand.shape
export const ReportOnly = z.strictObject({ reportId })
export const ReportInput = ReportOnly.extend(view)
export const ReportContent = z.strictObject({
  id: Id,
  title: text,
  state: State,
  version: z.int(),
  theme,
  depth,
  layout,
  language,
  intro: text,
  agency: text.nullable(),
  logo: z.boolean(),
  // The colors and the font of the agency. Null: the report has no branding.
  primary: brand.primary.nullable(),
  accent: brand.accent.nullable(),
  font: brand.font.nullable(),
  updatedAt: Instant,
  sections: z.array(Section),
})

const LinkState = z.enum(['open', 'expired', 'revoked'])
export const Links = z.strictObject({
  // The address itself is shown only once, when a link is made.
  items: z.array(
    z.strictObject({
      id: PublicLinkId,
      state: LinkState,
      createdAt: Instant,
      expiresAt: Instant.nullable(),
      views: total,
      firstViewedAt: Instant.nullable(),
      lastViewedAt: Instant.nullable(),
      password: z.boolean(),
    }),
  ),
})
const delivery = ReportDeliveries.shape.items.element.shape
export const Deliveries = z.strictObject({
  way: ReportDeliveries.shape.way,
  items: z.array(
    z.strictObject({
      id: Id,
      state: delivery.state,
      at: Instant,
      note: text.nullable(),
      linkId: PublicLinkId.nullable(),
      failure: delivery.failure,
      pdf: delivery.pdf,
      recipients: delivery.recipients,
    }),
  ),
  // Who gets every new edition while the report repeats.
  editions: z.strictObject({
    pdf: SaveReportPlan.shape.pdf,
    recipients: z.array(MailAddress),
    note: text.nullable(),
    // These wait for a person and get nothing before.
    waiting: z.array(MailAddress),
  }),
})
export const Release = z.strictObject({
  // Whether the client sees this version in their own account. Only a person can start it.
  released: z.boolean(),
  releasedAt: Instant.nullable(),
  accounts: total,
  possible: z.boolean(),
})

const filter = z.strictObject({ search: searchTerm(200).optional() })
export const TemplatesInput = filter
export const TemplateRow = z.strictObject({
  id: Id,
  name: text,
  version: z.int(),
  updatedAt: Instant,
  // This connection wrote it and may change it.
  mine: z.boolean(),
  ...{ theme, depth, layout, language, compare, chapters },
})
export const Templates = z.strictObject({ items: z.array(TemplateRow) })
export const TemplateOnly = z.strictObject({ templateId: Id })
export const TemplateDetail = TemplateRow.extend({ intro: text.optional(), texts })

export const RecipientsInput = filter
const known = ReportRecipients.shape.items.element.shape
const Recipient = z.strictObject({
  id: text,
  address: MailAddress,
  // Only a person allows an address. waiting and denied get nothing.
  state: known.state,
  addedAt: Instant,
  // The connection that named it.
  connection: text.nullable(),
  lastSentAt: Instant.nullable(),
  connect: known.connect,
})
export const Recipients = z.strictObject({
  way: ReportRecipients.shape.way,
  items: z.array(Recipient),
})

const Look = {
  agency: text,
  initials: text,
  contact: text.nullable(),
  footer: text.nullable(),
  primary: brand.primary,
  accent: brand.accent,
  font: brand.font,
  logo: z.boolean(),
  logoForDark: z.boolean(),
}
const BrandLook = z.strictObject(Look)
const BrandChoice = BrandLook.extend({
  senderName: text.nullable(),
  replyTo: MailAddress.nullable(),
})
export const Brand = z.strictObject({
  // Where it comes from. Null: nobody set one up, reports then have no logo.
  from: z.enum(['website', 'organization']).nullable(),
  brand: BrandChoice.nullable(),
})
export const Nothing = z.strictObject({})

const around = {
  brand: BrandLook.pick({
    agency: true,
    logo: true,
    primary: true,
    accent: true,
    font: true,
  }).nullable(),
  // Who got the last report, or the few allowed addresses before the first one.
  usualRecipients: z.array(MailAddress),
}
export const OptionsInput = z.strictObject(span)
export const Options = z.strictObject({
  sources: z.array(
    z.strictObject({
      source: z.enum(reportSources),
      // The newest day with data in the period.
      measured: Day.nullable(),
      chapters: z.array(ReportChapter),
      empty: z.array(ReportChapter),
    }),
  ),
  steps: Steps,
  usual: ReportSettings.omit({ chapters: true }),
  templates: z.array(z.strictObject({ id: Id, name: text })),
  ...around,
})
export const PreviewInput = z.strictObject({
  ...about,
  ...words,
  ...view,
  rows: rows.describe('Rows of each table. 3 if left out.'),
})
export const Preview = z.strictObject({
  title: text,
  sections: z.array(Section),
  steps: Steps,
  ...around,
})

export const CreateInput = z.strictObject({
  ...about,
  ...words,
  draft: z
    .boolean()
    .optional()
    .describe('true keeps it open for changes. A finished report can be sent and shared.'),
})
const Saved = {
  id: Id,
  title: text,
  state: State,
  version: z.int(),
  sections: z.array(
    z.strictObject({ index: z.int(), chapter: ReportChapter.nullable(), heading: text }),
  ),
}
export const SavedReport = z.strictObject({
  ...Saved,
  steps: Steps,
  // Your words for these chapters are not in the report, because the chapter is not.
  unusedTexts: z.array(ReportChapter),
})
export const UpdateInput = z.strictObject({
  reportId,
  version,
  ...words,
  layout: layout.optional(),
  sections: z
    .array(
      z.strictObject({
        from: z
          .int()
          .min(0)
          .max(reportSectionLimit - 1)
          .optional()
          .describe('index of a section in the report. Leave it out for a new section with your words.'),
        heading: DocumentTitle.optional(),
        text: plainText(10000).optional(),
        next: plainText(600).optional(),
      }),
    )
    .min(1)
    .max(reportSectionLimit)
    .optional()
    .describe('The whole report in its new order. Sections you leave out are removed.'),
  finish: z.boolean().optional().describe('true finishes the draft. After that only a copy changes.'),
})
export const CopyInput = z.strictObject({ reportId, title: DocumentTitle.optional() })
export const ChangedReport = z.strictObject({ ...Saved, unusedTexts: z.array(ReportChapter) })

export const CreateTemplateInput = z.strictObject({
  name: TemplateName,
  reportId: Id.optional().describe('Takes chapters, order, look and introduction of this report.'),
  ...choices,
  intro: words.intro,
  texts,
})
export const UpdateTemplateInput = CreateTemplateInput.omit({ reportId: true }).extend({
  templateId: Id,
  // Unlike a report, a template starts with version 1.
  version: version.min(1),
  name: TemplateName.optional(),
})
export const BrandInput = z.strictObject({
  agency: brand.agency.optional().describe('Name on the cover and at the start of the subject.'),
  initials: brand.initials.optional(),
  contact: brand.contact.optional(),
  footer: brand.footer.optional(),
  primary: brand.primary.optional().describe('Dark enough to read on white.'),
  accent: brand.accent.optional(),
  font: brand.font.optional(),
  logoLight: brand.logoLight
    .optional()
    .describe('Data address of a PNG, JPEG or WebP. null removes it.'),
  logoDark: brand.logoDark.optional(),
  senderName: text.trim().min(1).max(120).nullable().optional(),
  replyTo: MailAddress.nullable()
    .optional()
    .describe('An address a person allowed for reports, see propose_recipients of reports_save.'),
})
export const SuggestInput = z.strictObject({
  save: z.boolean().optional().describe('true also takes over what was found, with the logo.'),
})
export const Suggestion = z.strictObject({
  url: z.url(),
  // Whether the start page of the website could be read.
  reached: z.boolean(),
  found: z.strictObject({
    primary: brand.primary.nullable(),
    accent: brand.accent.nullable(),
    font: brand.font.nullable(),
    logo: z.boolean(),
  }),
  saved: z.boolean(),
})

const expiry = z
  .enum(['30d', '90d', '1y'])
  .optional()
  .describe('How long the link works. 90d if left out.')
export const ShareInput = z.strictObject({
  reportId,
  expiry,
  password: PublicLinkPassword.optional(),
})
export const Shared = z.strictObject({
  linkId: PublicLinkId,
  // Only in this answer. Nobody can read it again, a new link is quickly made.
  url: z.url(),
  expiresAt: Instant,
  password: z.boolean(),
})
export const RevokeInput = z.strictObject({ reportId, linkId: PublicLinkId })
export const Revoked = z.strictObject({ linkId: PublicLinkId, state: LinkState })

const list = SendReport.shape.recipients
const Code = z.string().regex(/^[0-9a-f]{32}$/)
const confirm = Code.optional().describe(
  'The code of the answer before, once the user agreed to exactly that.',
)
export const SendInput = z.strictObject({
  pdf: SendReport.shape.pdf.describe('Attach a PDF. Unlike the link, a PDF cannot be revoked.'),
  reportId,
  recipients: list.optional().describe('The usual recipients if left out.'),
  note: plainText(2000).optional().describe('Your text in the mail, such as a short summary.'),
  expiry,
  // The link works for a while longer and names its last day.
  at: Instant.refine((at) => at < '9999')
    .optional()
    .describe('Sends later, at this time.'),
  confirm,
})
const Addressee = z.strictObject({
  connect: known.connect,
  address: MailAddress,
  state: z.enum(['allowed', 'waiting', 'denied']),
})
export const Sending = z.strictObject({
  way: ReportRecipients.shape.way.unwrap().optional(),
  pdf: SendReport.shape.pdf,
  // confirm: nothing left yet. waiting: a person has to allow an address first, see link.
  state: z.enum(['confirm', 'waiting', 'sent', 'planned']),
  recipients: z.array(Addressee),
  subject: text,
  title: text,
  period: Period,
  note: text.nullable(),
  at: Instant.nullable(),
  linkWorksUntil: Day,
  // Mails of this report before this one.
  sentBefore: total,
  confirm: Code.nullable(),
  deliveryId: Id.nullable(),
})
export const EditionsInput = z.strictObject({
  pdf: SendReport.shape.pdf.describe('Attach a PDF. Unlike the link, a PDF cannot be revoked.'),
  reportId,
  recipients: SaveReportPlan.shape.recipients.describe('Empty: nobody gets new editions.'),
  note: plainText(2000).optional(),
  confirm,
})
export const Editions = z.strictObject({
  way: ReportRecipients.shape.way.unwrap().optional(),
  pdf: SendReport.shape.pdf,
  state: z.enum(['confirm', 'saved']),
  recipients: z.array(Addressee),
  note: text.nullable(),
  // Whether the report repeats at all. Without a schedule nothing is sent.
  repeats: z.boolean(),
  confirm: Code.nullable(),
})
export const CancelInput = z.strictObject({ reportId, deliveryId: Id })
export const Cancelled = z.strictObject({ deliveryId: Id, state: z.literal('cancelled') })
export const ProposeInput = z.strictObject({ recipients: list })
export const RemoveRecipientInput = z.strictObject({
  recipientId: text.regex(/^[0-9a-f]{20}$/).describe('ID from reports_get with view recipients.'),
})

export const FileInput = z.strictObject({
  reportId,
  format: z.enum(['pdf', 'html', 'json', 'csv', 'xlsx']).optional().describe('pdf if left out.'),
})
