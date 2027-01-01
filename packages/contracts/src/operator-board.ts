import { z } from 'zod'
import { OrganizationId } from './access.ts'
import { ConnectView } from './connect-installation.ts'
import { MailSettings } from './mail.ts'
import { OrderKind } from './orders.ts'
import { ProviderSetting, ProviderSettings } from './provider-settings.ts'
import { AutomaticBackup, Credentials, OperatorDiagnostics } from './session.ts'
import { WelcomeOverview } from './signup.ts'
import { CloseSales, LimitConnect } from './supplier-contract.ts'

export const operatorPreviewHeaders = {
  'X-Crawl-Diagnostics': '1',
  'X-Crawl-Update-Preview': '1',
} as const

const count = z.int().nonnegative()
const time = count.max(8_640_000_000_000_000)
export const OperatorPeriod = z
  .strictObject({ from: time, until: time })
  .refine(({ from, until }) => until > from && until - from <= 31 * 86400000)
export const OperatorTotals = z.strictObject({
  revenueCents: count,
  giftCents: count,
  supplierCents: count,
  marginCents: z.int(),
  lostCents: count,
  refundCents: count,
  chargebackCents: count,
  restoredCents: count,
  uncoveredCents: z.int(),
  paymentFeeCents: count,
  oldestOpenAt: time.nullable(),
  openCount: count,
  openMaximumCents: count,
})
const product = OperatorTotals.extend({
  channel: z.enum(['cloud', 'connect', 'selfhost']),
  product: z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{0,63}$/),
})
export const OperatorFigures = z
  .strictObject({
    from: time,
    until: time,
    balanceCents: count,
    balanceGiftCents: count,
    reservedCents: count,
    total: OperatorTotals,
    products: z.array(product),
    daily: z.array(product.extend({ day: time })),
  })
  .refine((v) => v.balanceGiftCents <= v.balanceCents)
export type OperatorFigures = z.infer<typeof OperatorFigures>

const kind = OrderKind.or(z.enum(['area', 'agent', 'discovery', 'linkCheck', 'domainCheck', 'connect']))
const state = z.enum(['queued', 'running', 'failed', 'unresolved'])
const reason = z.enum([
  'reconcile',
  'access_changed',
  'timed_out',
  'check_failed',
  'fetch_denied',
  'dns_failed',
  'redirect_foreign',
  'robots',
  'unreachable',
  'oversize',
  'unsupported',
  'busy',
  'interrupted',
  'tariff',
  'balance',
  'rates',
  'account',
  'expired',
  'revoked',
  'undelivered',
  'declined',
  'unfunded',
  'rejected',
  'unreadable',
  'oversized',
  'late',
  'unavailable',
  'limit',
  'not_exposed',
  'permission',
  'budget',
  'selection',
  'day',
  'cancelled',
  'budget_exhausted',
  'no_access',
  'model_price',
  'invalid_response',
  'unknown_receipt',
  'access',
  'provider_limit',
  'invalid',
  'unresolved',
  'empty',
])
const cursor = z.strictObject({ startedAt: time, id: z.guid(), kind })
export const OperatorRunQuery = z.strictObject({
  state: state.or(z.enum(['all', 'stalled'])),
  since: time,
  cursor: cursor.nullable(),
  reason: reason.or(z.literal('none')).optional(),
})
export type OperatorRunQuery = z.infer<typeof OperatorRunQuery>
const run = cursor.extend({ state, maximumCents: count })
export const OperatorRuns = z.strictObject({
  more: z.boolean(),
  items: z
    .array(
      run.extend({
        organizationId: OrganizationId,
        organization: z.string(),
        ageMs: count,
        reason: reason.nullable(),
      }),
    )
    .max(50),
})
export type OperatorRuns = z.infer<typeof OperatorRuns>
export const OperatorCauses = z.strictObject({
  since: time,
  items: z
    .array(
      z.strictObject({
        state: z.enum(['unresolved', 'failed', 'stalled']),
        reason: reason.nullable(),
        runs: count,
        organizations: count,
        oldestAt: time,
        maximumCents: count.nullable(),
      }),
    )
    .max(50),
})
export type OperatorCauses = z.infer<typeof OperatorCauses>
export const OperatorQueue = z.array(
  z.strictObject({
    name: z.string(),
    active: count,
    failed: count,
    waiting: count,
    oldestMs: count.nullable(),
  }),
)
export const OperatorStopSales = CloseSales.omit({ action: true })
export const OperatorStopAll = OperatorStopSales.pick({ confirmed: true })
export const OperatorStopped = z.strictObject({ closed: count })
export const OperatorConnectLimit = LimitConnect.omit({ action: true })
  .extend({
    expectedCents: count.nullable(),
    password: Credentials.shape.password.optional(),
    code: z
      .string()
      .regex(/^[0-9]{6}$/)
      .optional(),
  })
  .refine((v) => (v.expectedCents !== null && v.cents <= v.expectedCents) || !!v.password)
export type OperatorConnectLimit = z.infer<typeof OperatorConnectLimit>
export const OperatorDaily = z.strictObject({ enabled: z.boolean() })
export const OperatorChanged = z.strictObject({ changed: z.boolean() })
export const OperatorAttention = z.strictObject({
  refunds: count,
  paymentReviews: count,
  signups: count,
  giftReviews: count,
  welcome: WelcomeOverview.omit({ reviews: true }),
  dailyMail: z.boolean(),
  dailyTo: z.string().nullable(),
  sales: z.array(OperatorStopSales.omit({ confirmed: true }).extend({ open: z.boolean() })),
  openRouterRefused: z.boolean(),
  connectUsedCents: count,
  connectMissing: z.boolean(),
  connectLimitCents: count.nullable(),
  connectRefused: z.boolean(),
  queues: OperatorQueue,
  runs: z.strictObject({ unresolved: count, failedDay: count, stalled: count }),
})
export const OperatorBoard = z.strictObject({
  complete: z.boolean(),
  attention: OperatorAttention.extend({
    welcomeLow: z.boolean(),
    connectLow: z.boolean(),
    backlog: count,
  }),
  status: OperatorDiagnostics.nullable(),
  backup: AutomaticBackup.nullable(),
  providers: ProviderSettings.pick({ market: true, fallback: true })
    .extend({
      items: z.array(
        ProviderSetting.pick({
          kind: true,
          testOutcome: true,
          testedAt: true,
          testReason: true,
          usage: true,
        }).extend({
          monthlyLimitCents: count.nullable(),
          dailyLimitCents: count.nullable(),
        }),
      ),
    })
    .nullable(),
  mail: MailSettings.pick({ configured: true, test: true }).nullable(),
  connect: ConnectView.pick({ available: true, reachable: true, waiting: true })
    .extend({
      source: ConnectView.shape.sources.shape.data.shape.source,
      link: ConnectView.shape.link
        .unwrap()
        .pick({ state: true, stopped: true, contactAt: true })
        .nullable(),
    })
    .nullable(),
})
export type OperatorBoard = z.infer<typeof OperatorBoard>

const origin = z.strictObject({ leftCents: count, usableCents: count })
export const OperatorOrganization = z.strictObject({
  id: OrganizationId,
  name: z.string(),
  // Unknown for an organization from before the journal.
  createdAt: time.nullable(),
  ownerEmail: z.string().nullable(),
  credit: z.boolean(),
  balanceCents: count,
  reservedCents: count,
  availableCents: count,
  // Null while the book and the balance disagree.
  origins: z.strictObject({ paid: origin, start: origin, goodwill: origin }).nullable(),
  monthCents: count,
  limits: z.array(
    z.strictObject({
      unit: z.string(),
      period: z.string(),
      maximum: count,
      used: count,
    }),
  ),
  members: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      role: z.enum(['owner', 'admin', 'member']),
    }),
  ),
  websites: z.array(z.uuid()),
  payments: z.array(z.strictObject({ id: z.guid(), at: time, cents: count })).max(50),
  runs: z.array(run),
  open: z.strictObject({ runs: count, maximumCents: count }),
  links: z.array(
    z.strictObject({
      id: z.uuid(),
      name: z.string().nullable(),
      host: z.string().nullable(),
      since: time,
      seenAt: time.nullable(),
      monthCents: count,
      monthlyCents: count.nullable(),
      dailyCents: count.nullable(),
      paused: z.boolean(),
    }),
  ),
})
export type OperatorOrganization = z.infer<typeof OperatorOrganization>

export const operatorReportMessages = {
  de: {
    title: 'Tagesbericht für den',
    deposits: 'Einzahlungen netto',
    refunds: 'Erstattungen',
    chargebacks: 'Rückbuchungen',
    restored: 'Wieder gutgeschrieben',
    uncovered: 'Neue offene Schulden abzüglich Ausgleich',
    fees: 'Bekannte Zahlungsgebühren',
    revenue: 'Umsatz',
    gifts: 'Eingelöste Geschenke',
    credits: 'Kulanzguthaben vergeben',
    cost: 'Einkauf',
    margin: 'Marge',
    lost: 'Bezahlt ohne Ergebnis',
    failed: 'Gescheiterte Läufe',
    accounts: 'Neue Konten',
  },
  en: {
    title: 'Daily report for',
    deposits: 'Net deposits',
    refunds: 'Refunds',
    chargebacks: 'Chargebacks',
    restored: 'Reinstatements',
    uncovered: 'New debt less recoveries',
    fees: 'Reported payment fees',
    revenue: 'Revenue',
    gifts: 'Gifts used',
    credits: 'Goodwill credit issued',
    cost: 'Supplier costs',
    margin: 'Margin',
    lost: 'Paid without a result',
    failed: 'Failed runs',
    accounts: 'New accounts',
  },
} as const
