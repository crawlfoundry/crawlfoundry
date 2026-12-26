import { z } from 'zod'
import { pingLimit, PingIssue, PingState } from '../index-ping.ts'
import { Instant, searchTerm } from './common.ts'

// IndexNow as agents and programs see it. The app speaks index-ping.ts.
const report = { submittedAt: Instant, state: PingState, issue: PingIssue.nullable() }
export const IndexNowInput = z.strictObject({})
export const IndexNowState = z.strictObject({
  // ready: reports are possible. proof_missing: the file with the key does not stand on the website.
  state: z.enum(['ready', 'proof_missing']),
  // What the last look at the file found. Null: right, or never looked.
  issue: PingIssue.nullable(),
  checkedAt: Instant.nullable(),
  host: z.string().nullable(),
  // The file the website has to serve as plain text. Null until index_now_submit checked once.
  file: z.strictObject({ address: z.string(), content: z.string() }).nullable(),
  today: z.strictObject({ used: z.int(), limit: z.int() }),
  last: z.strictObject({ ...report, addresses: z.int() }).nullable(),
  // Fixed, because it is often misunderstood.
  google: z.literal('not_included'),
})
export const IndexNowAddressesInput = z.strictObject({
  search: searchTerm(200).optional().describe('Only addresses that contain this text.'),
})
export const IndexNowAddresses = z.strictObject({
  items: z.array(z.strictObject({ url: z.string(), ...report })),
})
export const IndexNowSubmitInput = z.strictObject({
  addresses: z
    .array(z.string().min(1).max(2000))
    .min(1)
    .max(pingLimit)
    .describe('New, changed, moved or removed pages of the own website, as addresses or paths.'),
})
export const IndexNowSubmitted = z.strictObject({
  state: z.enum(['accepted', 'failed', 'already_reported', 'proof_missing']),
  issue: PingIssue.nullable(),
  submitted: z.int(),
  // Reported within the last ten minutes and left out.
  skipped: z.int(),
})
