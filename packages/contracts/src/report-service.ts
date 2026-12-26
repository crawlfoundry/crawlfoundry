import { z } from 'zod'
import { OrganizationId, Revision } from './access.ts'
import { DocumentId, DocumentTitle, plainText, reportSectionLimit } from './documents.ts'
import { ReportDraft, ReportSettings } from './report-compose.ts'

// Commands of the report service. The browser, the API and agents send the same ones.
export const TemplateId = z.uuid().brand('ReportTemplate')
export type TemplateId = z.infer<typeof TemplateId>
// What the writer chooses. A template fills in what is not named.
export const ReportRequest = ReportDraft.omit({ settings: true }).extend({
  template: TemplateId.optional(),
  settings: ReportSettings.partial().optional(),
})
export type ReportRequest = z.infer<typeof ReportRequest>
export const CreateReport = ReportRequest.extend({ id: DocumentId, draft: z.boolean() })
export type CreateReport = z.infer<typeof CreateReport>

// A template keeps the choices and the words that come back in every report, never figures.
export const TemplateContent = ReportDraft.pick({ settings: true, intro: true, texts: true })
export type TemplateContent = z.infer<typeof TemplateContent>
export const TemplateName = z.string().trim().min(1).max(120)
export const ReportTemplate = TemplateContent.extend({
  id: TemplateId,
  name: TemplateName,
  version: z.int().positive(),
  updatedAt: z.int().positive(),
  updatedBy: z.string().nullable(),
  // False for a connection that did not write it. It reads the template and uses it.
  mine: z.boolean(),
})
export type ReportTemplate = z.infer<typeof ReportTemplate>
export const ReportTemplates = z.strictObject({
  organizationId: OrganizationId,
  canChange: z.boolean(),
  items: z.array(ReportTemplate).max(500),
})
export type ReportTemplates = z.infer<typeof ReportTemplates>
// Version null creates the template.
export const SaveTemplate = TemplateContent.extend({
  id: TemplateId,
  version: z.int().positive().nullable(),
  name: TemplateName,
})
export type SaveTemplate = z.infer<typeof SaveTemplate>
// Takes chapters, order, look and introduction of a saved report.
export const TemplateFromReport = z.strictObject({
  id: TemplateId,
  name: TemplateName,
  report: DocumentId,
})
export type TemplateFromReport = z.infer<typeof TemplateFromReport>

// Changing a draft. Sections are named by their place in the saved version, and everything
// measured in them stays as it is. A section without `from` is new and holds words only.
export const UpdateReport = z.strictObject({
  id: DocumentId,
  version: Revision,
  title: DocumentTitle.optional(),
  intro: plainText(2000).optional(),
  layout: ReportSettings.shape.layout.optional(),
  sections: z
    .array(
      z.union([
        z.strictObject({
          from: z
            .int()
            .min(0)
            .max(reportSectionLimit - 1),
          heading: DocumentTitle.optional(),
          text: plainText(10000).optional(),
          next: plainText(600).optional(),
        }),
        z.strictObject({
          heading: DocumentTitle,
          text: plainText(10000).refine((text) => text.length > 0),
          next: plainText(600).optional(),
        }),
      ]),
    )
    .min(1)
    .max(reportSectionLimit)
    .refine((list) => {
      const kept = list.flatMap((s) => ('from' in s ? [s.from] : []))
      return new Set(kept).size === kept.length
    })
    .optional(),
  // False finishes the report. A finished report no longer changes, only a copy does.
  draft: z.boolean().optional(),
})
export type UpdateReport = z.infer<typeof UpdateReport>
export const CopyReport = z.strictObject({
  from: DocumentId,
  id: DocumentId,
  title: DocumentTitle.optional(),
})
export type CopyReport = z.infer<typeof CopyReport>
