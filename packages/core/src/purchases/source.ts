import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ReadPlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import type {
  Payer,
  PurchaseKind,
  PurchaseLine,
  PurchasePreview,
} from '@crawlfoundry/contracts/agent/purchases'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import type { agentPurchases, Database, Principal } from '@crawlfoundry/database'
import { decimal, scale, units } from '../amount.ts'
import type { PriceLookups } from '../automation.ts'
import type { TextAccess } from '../connect-texts.ts'
import type { CheckAccounts } from '../domain-checks.ts'
import type { DiscoveryDeps } from '../keyword-discovery.ts'
import type { TextDeps, TextHub } from '../model-texts.ts'
import type { KeywordPolicy } from '../keyword-orders.ts'
import type { SupplierSource } from '../providers/market-supplier.ts'
import type { VisibilityService } from '../visibility-runs.ts'

export { orderKey } from './order-key.ts'

export type QuestionDesk = Pick<
  VisibilityService,
  'priceRun' | 'startRun' | 'priceExploration' | 'acceptExploration' | 'reconcileOrder'
>
// What the services behind the sources need beside the database: the suppliers and
// their prices, chosen once in apps/server/src/app.ts.
export type PurchaseDeps = {
  plan?: TextDeps['plan']
  knowledgeHub?: TextHub
  textAccess?: TextAccess
  textSend?: TextDeps['send']
  agentCatalog?: ReadPlatformCatalog | undefined
  keywordRates: RateCard | KeywordPolicy | undefined
  research?: DiscoveryDeps | undefined
  supplier?: SupplierSource | undefined
  schedules?: PriceLookups
  // Built after the purchases, so it is asked for late.
  questions?: () => QuestionDesk
  marketSupplier?: SupplierSource | undefined
  checkAccounts?: CheckAccounts
}
// db is the one to use. While a purchase is accepted it is an open transaction.
export type PurchaseCall = {
  db: Database
  actor: Principal
  site: WorkspaceId
  // The total a person let the app buy without asking. Left out: they confirmed it themselves.
  quietCents?: number | undefined
}
export type Offered<T> = {
  // supplier also for an installation on Connect. service.ts tells them apart.
  unavailable?: PurchasePreview['unavailable']
  payer: Payer
  // The source knows its payer itself: models of an own account stay with it on Connect.
  certain?: true
  // With payer supplier: the rate of the unit prices, if they are in US dollars.
  eurPerUsd?: string | undefined
  items: z.input<typeof PurchaseLine>[]
  // Current values that cost nothing, with the times of their measurement.
  omitted?: PurchasePreview['omitted']
  emptyCents?: number | undefined
  existingCheck?: PurchasePreview['existingCheck']
  reused: { count: number; times: number[] }
  // Runs that already fetch a part of it, whoever started them.
  running: string[]
  // Binding. With payer supplier the estimated ceiling in euros.
  maximumCents: number
  // Left out: everything but the lines that are held back.
  expectedCents?: number
  supplierUsd: string | null
  availableCents: number | null
  budgetCents?: number | null
  // The service already refuses: too little balance, or a limit that no approval lifts.
  limit?: PurchasePreview['limit']
  blocked: 'balance' | 'limit' | null
  expiresAt: number
  // Whose data it is: stored offers as in billing.order_needs, or named directly.
  quotes: { source: string; id: string }[]
  needs: { supplier: string; product: string; account: string }[]
  // Phrases the purchase saves as keywords.
  comparison?: PurchasePreview['comparison']
  analysis?: PurchasePreview['analysis']
  exploration?: PurchasePreview['exploration']
  newKeywords?: number
  unsuited?: PurchasePreview['unsuited']
  // Only for schedules.
  plan?: agentPurchases.PurchasePlan
  grid?: NonNullable<PurchasePreview['schedule']>['grid']
  // Comes back in accept unchanged. Null: nothing to buy.
  order: T | null
}
export type PurchaseSource = {
  kind: PurchaseKind
  input: z.ZodType
  // What the budget of the connection fills in. Stored, so a person decides about the same.
  prepare?: (call: PurchaseCall, input: unknown) => Promise<unknown>
  offer: (call: PurchaseCall, input: unknown) => Promise<Offered<unknown>>
  accept: (
    call: PurchaseCall,
    order: unknown,
    key: string,
  ) => Promise<void | ((db: Database) => Promise<void>)>
}
// An area describes its price and takes its order. Budget, approval, agreements and
// repeated confirmations are the business of service.ts.
export function purchaseSource<I extends z.ZodType, O extends z.ZodType>(spec: {
  kind: PurchaseKind
  input: I
  // What accept needs, checked when it comes back from the database.
  order: O
  prepare?: (call: PurchaseCall, input: z.output<I>) => Promise<z.input<I>>
  offer: (call: PurchaseCall, input: z.output<I>) => Promise<Offered<z.input<O>>>
  accept: (
    call: PurchaseCall,
    order: z.output<O>,
    key: string,
  ) => Promise<void | ((db: Database) => Promise<void>)>
}): PurchaseSource {
  const { prepare } = spec
  return {
    kind: spec.kind,
    input: spec.input,
    ...(prepare && {
      prepare: (call: PurchaseCall, input: unknown) => prepare(call, spec.input.parse(input)),
    }),
    offer: (call, input) => spec.offer(call, spec.input.parse(input)),
    accept: (call, order, key) => spec.accept(call, spec.order.parse(order), key),
  }
}

// Prices carry more digits than anybody reads. Rounded up, so it never looks cheaper.
export function shortPrice(amount: string) {
  const [whole = '0', fraction = ''] = amount.split('.')
  const step = scale / 10n ** 6n
  const rest = /[1-9]/.test(fraction.slice(18)) ? 1n : 0n
  const exact = units(`${whole}.${fraction.slice(0, 18)}`) + rest
  return decimal(((exact + step - 1n) / step) * step)
}
