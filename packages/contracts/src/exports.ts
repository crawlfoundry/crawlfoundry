import { z } from 'zod'

// Files made of a list, for a person or a connection. A link opens only for whoever asked and
// only for a day (exports.sql).
// A list is a table (csv, xlsx, json). A page such as a report can also be html and pdf.
export const ExportFormat = z.enum(['csv', 'xlsx', 'json', 'html', 'pdf'])
export type ExportFormat = z.infer<typeof ExportFormat>
export const ExportLocale = z.enum(['de', 'en'])
export type ExportLocale = z.infer<typeof ExportLocale>
export const ExportCreate = z.strictObject({
  // <area>.<thing>. Every area adds its own (export-sources.ts).
  kind: z.string().regex(/^[a-z_]{2,30}\.[a-z_]{2,30}$/),
  format: ExportFormat.default('csv'),
  // Headers and shown values of an Excel file. CSV and JSON keep fixed names and codes.
  locale: ExportLocale.default('en'),
  // The filters of the list, checked by the area.
  filter: z.record(z.string(), z.unknown()).default({}),
})
export type ExportCreate = z.input<typeof ExportCreate>
export const ExportFile = z.strictObject({
  id: z.uuid(),
  kind: z.string(),
  format: ExportFormat,
  name: z.string(),
  rows: z.int().nonnegative(),
  bytes: z.int().nonnegative(),
  at: z.int().positive(),
  expiresAt: z.int().positive(),
})
export type ExportFile = z.infer<typeof ExportFile>
