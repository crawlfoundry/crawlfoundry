// Crawl Foundry Connect as the operator of an installation sees it.
import { z } from 'zod'
import { LinkState, StopReason as PayerStop } from './connect-link.ts'

const id = z.uuid()
const at = z.int().nonnegative()
const cents = z.int().nonnegative()
const revision = z.int().nonnegative()

export const ConnectOrderProduct = z.enum([
  'keywordMetrics',
  'organic',
  'keywordDiscovery',
  'area',
  'areaMaps',
  'visibility_app',
  'localKeywordMetrics',
  'businessProfiles',
  'domainSnapshot',
  'marketLinks',
  'visibility',
  'text',
  'agent',
])
export type ConnectProduct = z.infer<typeof ConnectOrderProduct>
export const ConnectProduct = ConnectOrderProduct
export const SupplyArea = z.enum(['data', 'answers'])
export type SupplyArea = z.infer<typeof SupplyArea>
export const SupplySource = z.enum(['connect', 'own_key'])
export type SupplySource = z.infer<typeof SupplySource>

// `sales`: Crawl Foundry sells nothing now, whatever the balance. Then the balance
// of the payer, then the limits of this link.
export const StopReason = z.enum(['sales', ...PayerStop.options, 'month', 'day'])
export type StopReason = z.infer<typeof StopReason>

export const ConnectOverview = z.strictObject({
  at,
  // The organization that pays, its state and what the relay last reported.
  link: z
    .strictObject({
      id,
      payer: z.string(),
      state: LinkState,
      ended: z.enum(['payer', 'installation', 'agreement', 'replaced']).nullable(),
      since: at,
      contactAt: at.nullable(),
      availableCents: cents.nullable(),
      stopped: StopReason.nullable(),
      fundsUrl: z.url().nullable(),
      monthlyLimit: cents,
      // What the payer allows. Here it can only be lowered.
      payerLimit: cents,
      products: z.array(z.string()),
    })
    .nullable(),
  monthCents: cents,
  // Confirmed purchases that are still running or wait for the connection.
  waiting: z.int().nonnegative(),
  organizations: z.array(
    z.strictObject({ id, name: z.string(), limit: cents.nullable(), revision, usedCents: cents }),
  ),
  uses: z.record(z.string(), cents),
  sources: z.strictObject({
    data: z.strictObject({ source: SupplySource, revision, login: z.string().nullable() }),
    // stored: an own key for the models exists. It rests while the balance pays.
    answers: z.strictObject({ source: SupplySource, revision, stored: z.boolean() }),
  }),
})
export type ConnectOverview = z.infer<typeof ConnectOverview>
export const ConnectView = ConnectOverview.extend({
  // false: this build knows no key of the relay or runs in another service mode.
  available: z.boolean(),
  reachable: z.boolean(),
  // A started request that waits for the payer.
  attempt: z.strictObject({ url: z.url(), expiresAt: at }).nullable(),
})
export type ConnectView = z.infer<typeof ConnectView>

export const ConnectAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('start') }),
  z.strictObject({ action: z.literal('collect') }),
  z.strictObject({ action: z.literal('cancel') }),
  z.strictObject({ action: z.literal('refresh') }),
  // Only this copy of a restored installation keeps running.
  z.strictObject({ action: z.literal('confirm'), link: id }),
  z.strictObject({ action: z.literal('end'), link: id }),
  // null returns to the limit of the payer.
  z.strictObject({ action: z.literal('limit'), link: id, cents: z.int().positive().nullable() }),
  z.strictObject({ action: z.literal('share'), link: id, organizationId: id, cents, revision }),
  z.strictObject({
    action: z.literal('source'),
    area: SupplyArea,
    source: SupplySource,
    revision,
  }),
])
export type ConnectAction = z.infer<typeof ConnectAction>
// denied and expired: the request at the payer. busy: too many requests.
export const ConnectIssue = z.enum([
  'unavailable',
  'busy',
  'denied',
  'expired',
  'ended',
  'invalid',
  'conflict',
])
export type ConnectIssue = z.infer<typeof ConnectIssue>
export const ConnectResult = z.strictObject({ issue: ConnectIssue.nullable(), view: ConnectView })
export type ConnectResult = z.infer<typeof ConnectResult>

export const TextPreview = z.strictObject({
  request: id,
  proof: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: at,
  payer: z.string().min(1).max(120),
  availableCents: cents,
  currency: z.literal('EUR'),
  quantity: z.literal(1),
  unitCents: cents,
  feesCents: z.literal(0),
  reused: z.literal(0),
})
export type TextPreview = z.infer<typeof TextPreview>
export const TextConsent = TextPreview.pick({ proof: true, expiresAt: true }).extend({
  confirmed: z.literal(true),
})
export type TextConsent = z.infer<typeof TextConsent>

export const ConnectOrder = z.strictObject({
  id,
  organization: z.string(),
  product: z.string(),
  state: z.enum(['open', 'complete', 'failed', 'unresolved']),
  maximumCents: cents,
  chargedCents: cents.nullable(),
  acceptedAt: at,
})
export type ConnectOrder = z.infer<typeof ConnectOrder>
export const ConnectOrders = z.strictObject({ items: z.array(ConnectOrder) })
export type ConnectOrders = z.infer<typeof ConnectOrders>
