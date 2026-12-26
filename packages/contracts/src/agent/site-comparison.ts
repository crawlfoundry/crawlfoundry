import { z } from 'zod'
import { Rule, Severity } from '../audit-rules.ts'
import {
  ComparedMeasure,
  ComparedPage,
  ComparedFacts,
  ComparisonState,
  Rating,
} from '../site-comparison.ts'
import { Id, Instant } from './common.ts'

// Pages of the website beside pages of its competitors as agents and programs see them
// (site_comparisons.sql). The app speaks site-comparison.ts.

// Rows the examples below name. tests/capabilities/chrome-speed.ts creates them.
export const comparisonSample = {
  comparison: 'a0000000-0000-4000-8000-0000000000f1',
  spare: 'a0000000-0000-4000-8000-0000000000f2',
  deleted: 'a0000000-0000-4000-8000-0000000000f3',
} as const

const count = z.int().min(0)
export const ComparisonRead = z.strictObject({
  comparisonId: Id.optional().describe(
    'An older comparison, from audit_start. Left out: the newest one.',
  ),
  domain: z
    .string()
    .min(3)
    .max(253)
    .optional()
    .describe('Only this website out of items, with its pages and its findings.'),
})
export const ComparisonOnly = z.strictObject({
  comparisonId: Id.describe('Of a comparison, from chrome_speed with view competitor_pages.'),
})
const head = {
  comparisonId: Id.nullable(),
  // Null: nobody started one yet.
  state: ComparisonState.nullable(),
}
export const ComparisonStarted = z.strictObject({
  ...head,
  // Websites it compares, the own one among them.
  websites: count,
})
export const ComparisonView = z.strictObject({
  ...head,
  startedAt: Instant.nullable(),
  finishedAt: Instant.nullable(),
  items: z.array(
    z.strictObject({
      ...{ domain: z.string(), own: z.boolean() },
      // Pages chosen, pages done and pages that could be read.
      ...{ total: count, done: count, read: count },
      // Why no page could be read.
      reason: ComparedPage.shape.reason,
      // response in milliseconds, size in bytes and files as a number are the median of the pages.
      // All others count the pages in order, structured those that carry structured data.
      values: z.record(ComparedMeasure, z.number().nullable()),
      // files is never judged.
      ratings: z.record(ComparedMeasure, Rating.nullable()),
      // Pages by their worst finding.
      pages: z.strictObject({ good: count, medium: count, poor: count }),
    }),
  ),
  // With domain only: broken rules of the audit, errors first.
  findings: z.array(z.strictObject({ rule: Rule, severity: Severity, pages: count })),
  // With domain only.
  pages: z.array(
    z.strictObject({
      ...{ ...ComparedPage.omit({ facts: true }).shape, ...ComparedFacts.partial().shape },
    }),
  ),
})
