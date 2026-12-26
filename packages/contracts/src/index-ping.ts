import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { reasonEnum } from './errors.ts'

// Reporting changed addresses of the own website to search engines through IndexNow
// (docs/public/index-now.md). A file with a key on the website proves who may report.
// missing, different and unreachable speak about that file, the others about the report.
export const pingIssueFamily = {
  missing: 'site',
  different: 'site',
  unreachable: 'site',
  // The search engines do not accept the key of this website.
  refused: 'site',
  // Too many reports in a short time.
  busy: 'transient',
  unavailable: 'transient',
  invalid: 'internal',
} as const
export const PingIssue = reasonEnum(pingIssueFamily)
export type PingIssue = z.infer<typeof PingIssue>

// The most addresses of one request and of one day.
export const pingLimit = 10_000
// sent: the answer is still open. accepted: taken, which promises neither a visit nor a place.
export const PingState = z.enum(['sent', 'accepted', 'failed'])
export type PingState = z.infer<typeof PingState>
const time = z.int().positive()
const outcome = { sentAt: time, state: PingState, reason: PingIssue.nullable() }
export const IndexPing = z.strictObject({
  workspaceId: WorkspaceId,
  mayRun: z.boolean(),
  // The name and the content of the file. Null until somebody who may report asks for it.
  key: z.string().nullable(),
  // The host whose file was right. Null: not proven, and reason says why once it was checked.
  host: z.string().nullable(),
  checkedAt: time.nullable(),
  reason: PingIssue.nullable(),
  used: z.int().min(0),
  limit: z.int().positive(),
  last: z.strictObject({ ...outcome, addresses: z.int().positive() }).nullable(),
})
export type IndexPing = z.infer<typeof IndexPing>
export const PingAddress = z.strictObject({ host: z.string(), path: z.string(), ...outcome })
export type PingAddress = z.infer<typeof PingAddress>
export const PingAddresses = z.strictObject({
  total: z.int().min(0),
  items: z.array(PingAddress),
})
// What became of one report. skipped: reported within the last ten minutes.
export const PingReport = z.strictObject({
  state: z.enum(['accepted', 'failed', 'already_reported', 'unproven']),
  reason: PingIssue.nullable(),
  addresses: z.int().min(0),
  skipped: z.int().min(0),
})
export type PingReport = z.infer<typeof PingReport>
// What a person picks in the app.
export const PingSubmit = z.strictObject({
  paths: z.array(z.string().min(1).max(2000)).min(1).max(pingLimit),
})
export type PingSubmit = z.infer<typeof PingSubmit>
// Pages of one change that is live, of which no search engine behind IndexNow heard since.
export const UnreportedChange = z.strictObject({
  id: z.uuid(),
  paths: z.array(z.string()).min(1),
  // The key file of the website was found, so a report can be sent.
  proven: z.boolean(),
})
export type UnreportedChange = z.infer<typeof UnreportedChange>
export const keyFile = (host: string, key: string) => `https://${host}/${key}.txt`
