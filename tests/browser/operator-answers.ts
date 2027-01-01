// Answers of the operator's interface as a hosted installation gives them. The server and its
// numbers have their own tests in tests/db.
import { Cents } from '@crawlfoundry/contracts/access'
import type {
  OperatorBoard,
  OperatorCauses,
  OperatorFigures,
  OperatorOrganization,
  OperatorRuns,
} from '@crawlfoundry/contracts/operator-board'
import type { PaymentBoard } from '@crawlfoundry/contracts/payments'
import type { SignupRequests, WelcomeOverview } from '@crawlfoundry/contracts/signup'
import type { UpdateNotice } from '@crawlfoundry/contracts/update-notice'

export const minute = 60_000
export const hour = 60 * minute
export const day = 24 * hour
type Channel = OperatorFigures['products'][number]['channel']
type Part = Pick<OperatorFigures['total'], 'revenueCents' | 'giftCents' | 'supplierCents'>
const blank: OperatorFigures['total'] = {
  revenueCents: 0,
  giftCents: 0,
  supplierCents: 0,
  marginCents: 0,
  lostCents: 0,
  refundCents: 0,
  chargebackCents: 0,
  restoredCents: 0,
  uncoveredCents: 0,
  paymentFeeCents: 0,
  oldestOpenAt: null,
  openCount: 0,
  openMaximumCents: 0,
}

// ---------- Figures ----------
const sold: [string, Channel, Part][] = [
  ['serp', 'cloud', { revenueCents: 31_290, giftCents: 2_140, supplierCents: 16_860 }],
  ['keywordMetrics', 'cloud', { revenueCents: 24_780, giftCents: 1_900, supplierCents: 13_557 }],
  ['visibility', 'cloud', { revenueCents: 28_720, giftCents: 3_100, supplierCents: 18_370 }],
  ['agent', 'cloud', { revenueCents: 16_650, giftCents: 1_600, supplierCents: 11_810 }],
  ['marketLinks', 'cloud', { revenueCents: 10_100, giftCents: 900, supplierCents: 5_190 }],
  ['serp', 'connect', { revenueCents: 21_000, giftCents: 1_450, supplierCents: 13_000 }],
  ['keywordMetrics', 'connect', { revenueCents: 9_000, giftCents: 400, supplierCents: 6_000 }],
  ['domainSnapshot', 'connect', { revenueCents: 10_740, giftCents: 600, supplierCents: 7_810 }],
]
const own: [string, Channel, Part][] = [
  ['serp', 'selfhost', { ...blank, supplierCents: 1_842 }],
  ['keywordMetrics', 'selfhost', { ...blank, supplierCents: 961 }],
  ['openrouter', 'selfhost', { ...blank, supplierCents: 1_069 }],
]
const wave = [
  5, 6, 8, 6, 3, 3, 8, 7, 6, 8, 8, 3, 4, 5, 9, 8, 7, 11, 3, 5, 10, 10, 8, 9, 10, 4, 5, 9, 8, 11, 7,
]
export function figures(
  { from, until }: { from: number; until: number },
  kind: 'selling' | 'own' | 'empty',
  scale = 1,
): OperatorFigures {
  const rows = kind === 'empty' ? [] : kind === 'own' ? own : [...sold, own[0]!]
  const product = ([name, channel, part]: (typeof rows)[number], factor: number) => {
    const cents = (value: number) => Math.round(value * factor)
    const [revenueCents, giftCents, supplierCents] = [
      cents(part.revenueCents),
      cents(part.giftCents),
      cents(part.supplierCents),
    ]
    const marginCents = revenueCents - supplierCents
    return { ...blank, revenueCents, giftCents, supplierCents, marginCents, product: name, channel }
  }
  const days = Math.max(1, Math.ceil((until - from) / day))
  const weights = Array.from({ length: days }, (_, index) => wave[index % wave.length]!)
  const all = weights.reduce((sum, value) => sum + value, 0)
  const products = rows.map((row) => product(row, scale))
  if (kind === 'selling' && products[0]) {
    Object.assign(products[0], { lostCents: 1_420, openCount: 6, openMaximumCents: 1_480 })
    Object.assign(products[5]!, { lostCents: 310, openCount: 1, openMaximumCents: 230 })
  }
  const total = { ...blank }
  for (const row of products)
    for (const key of [
      'revenueCents',
      'giftCents',
      'supplierCents',
      'marginCents',
      'lostCents',
    ] as const)
      total[key] += row[key]
  return {
    from,
    until,
    balanceCents: kind === 'selling' ? 245_830 : 0,
    balanceGiftCents: kind === 'selling' ? 31_000 : 0,
    reservedCents: 0,
    total,
    products,
    daily: weights.flatMap((weight, index) =>
      rows.map((row) => ({ ...product(row, (scale * weight) / all), day: from + index * day })),
    ),
  }
}

// ---------- Board ----------
const budget: WelcomeOverview['budget'] = {
  status: 'open',
  committedCents: 41_000,
  promisedCents: 2_000,
  reservedCents: 0,
  riskCents: 0,
  pendingCents: 0,
  actualCents: 39_000,
  todayCents: 1_500,
  monthCents: 18_500,
  remainingCents: 59_000,
}
export const welcome: WelcomeOverview = {
  available: true,
  active: true,
  total: 100_000,
  daily: 5_000,
  monthly: 30_000,
  freeAudit: true,
  addressDays: 90,
  budget,
  reviews: [],
}
export const switches = (open: boolean) =>
  (['cloud', 'connect'] as const).flatMap((channel) =>
    (['dataforseo', 'seranking', 'openrouter'] as const).map((supplier) => ({
      channel,
      supplier,
      open,
    })),
  )
const idle = { active: 0, failed: 0 }
export const queues: OperatorBoard['attention']['queues'] = [
  { ...idle, name: 'audit-crawl', active: 2, waiting: 3, oldestMs: 2 * minute },
  { ...idle, name: 'keyword-data-run', active: 4, waiting: 41, oldestMs: 26 * minute },
  { ...idle, name: 'agent-run', active: 1, waiting: 2, oldestMs: minute },
  { ...idle, name: 'mail-send', waiting: 0, oldestMs: null },
  { ...idle, name: 'report-pdf', waiting: 1, oldestMs: 3 * minute },
]
export function board(
  change: Partial<OperatorBoard['attention']> = {},
  kind: 'selling' | 'own' = 'selling',
): OperatorBoard {
  const selling = kind === 'selling'
  return {
    complete: true,
    attention: {
      refunds: 0,
      paymentReviews: 0,
      signups: 0,
      giftReviews: 0,
      welcome: {
        available: selling,
        active: selling,
        total: welcome.total,
        daily: welcome.daily,
        monthly: welcome.monthly,
        freeAudit: welcome.freeAudit,
        addressDays: welcome.addressDays,
        budget,
      },
      dailyMail: false,
      dailyTo: 'betreiber@seo.example',
      sales: selling ? switches(true) : [],
      openRouterRefused: false,
      connectUsedCents: selling ? 42_130 : 0,
      connectMissing: false,
      connectLimitCents: selling ? 50_000 : null,
      connectRefused: false,
      queues,
      runs: { unresolved: 0, failedDay: 0, stalled: 0 },
      welcomeLow: false,
      connectLow: selling,
      backlog: 0,
      ...change,
    },
    status: null,
    backup: null,
    providers: null,
    mail: null,
    connect: null,
  }
}

// ---------- Runs ----------
export function causes(now: number): OperatorCauses {
  const cause = (
    state: OperatorCauses['items'][number]['state'],
    reason: OperatorCauses['items'][number]['reason'],
    runs: number,
    organizations: number,
    age: number,
    maximumCents: number | null,
  ) => ({ state, reason, runs, organizations, oldestAt: now - age, maximumCents })
  return {
    since: now - day,
    items: [
      cause('unresolved', null, 3, 2, 5 * hour, 420),
      cause('failed', 'balance', 8, 4, 2 * hour, 1_160),
      cause('stalled', null, 2, 2, 3 * hour, 90),
      cause('failed', 'fetch_denied', 5, 3, 9 * hour, null),
      cause('failed', 'timed_out', 2, 1, 14 * hour, 60),
    ],
  }
}
export function runs(now: number, organizationId: string, count: number): OperatorRuns {
  const kinds = ['serp', 'visibility', 'metrics', 'audit', 'connect'] as const
  return {
    more: false,
    items: Array.from({ length: count }, (_, index) => ({
      id: `5e0b7c1${index}-0000-4000-8000-00000000000${index}`,
      kind: kinds[index % kinds.length]!,
      startedAt: now - (index + 1) * hour,
      state: 'unresolved' as const,
      maximumCents: 140,
      organizationId: organizationId as OperatorRuns['items'][number]['organizationId'],
      organization: 'Studio Nord',
      ageMs: (index + 1) * hour,
      reason: null,
    })),
  }
}

// ---------- Decisions ----------
export const refund = (now: number): PaymentBoard['refunds'][number] => ({
  id: '0b7f0a52-7a0e-4a30-9d6f-2f7f4a1f0a01' as PaymentBoard['refunds'][number]['id'],
  version: 2,
  organization: 'Büro Beispiel',
  provider: 'stripe',
  mode: 'test',
  seller: 'operator',
  paidAt: now - 16 * day,
  requestedAt: now - 26 * hour,
  netCents: Cents.parse(2_000),
  grossCents: Cents.parse(2_380),
  failed: false,
  reason: null,
  proof: 'none',
  decideAt: null,
  paymentId: 'pi_beispiel',
})
export const payments = (now: number): PaymentBoard => ({
  accounts: [],
  hookPrefix: null,
  saleApproval: null,
  seller: null,
  retentionPaused: false,
  refunds: [refund(now)],
  reviews: [],
  recent: [],
})
export const signups = (now: number): SignupRequests => ({
  allowed: true,
  way: 'approval',
  links: { terms: null, privacy: null },
  requests: [
    {
      id: '6f1d8c14-3df5-4c0e-8a35-5b0a0b6a0c11',
      email: 'neu@optik.example',
      createdAt: now - 3 * hour,
      expiresAt: now + 7 * day - 3 * hour,
      known: false,
    },
  ],
})
export const gifts = (now: number, organizationId: string): WelcomeOverview => ({
  ...welcome,
  reviews: [
    {
      userId: 'pruefling',
      email: 'verein@beispiel.example',
      organizationId,
      at: now - 7 * hour,
      claimed: false,
      reason: 'address',
    },
  ],
})
const nothing = { features: [], steps: [], fixes: [], security: [], breaking: [] }
export const offer = (now: number): UpdateNotice => ({
  status: 'available',
  current: '0.0.6',
  target: '0.0.8',
  schema: 1,
  targetSchema: 2,
  checkedAt: now - hour,
  sequence: 7,
  expiresAt: now + 20 * day,
  notes: {
    version: '0.0.8',
    automation: 'feature',
    downtimeMinutes: 2,
    published: new Date(now - 2 * day).toISOString().slice(0, 10),
    de: { ...nothing, features: ['Betreiberbereich mit Rechnung und Ursachen'] },
    en: { ...nothing, features: ['Operator area with bill and causes'] },
  },
})

// ---------- One organization ----------
export function organization(
  now: number,
  { id, owner, full }: { id: string; owner: string; full: boolean },
): OperatorOrganization {
  return {
    id: id as OperatorOrganization['id'],
    name: full ? 'Studio Nord' : 'Neu GmbH',
    createdAt: full ? now - 117 * day : now - 2 * hour,
    ownerEmail: full ? 'kontakt@studio-nord.example' : 'nina@neu.example',
    credit: true,
    balanceCents: full ? 8_460 : 0,
    reservedCents: full ? 320 : 0,
    availableCents: full ? 8_140 : 0,
    origins: full
      ? {
          paid: { leftCents: 7_460, usableCents: 7_140 },
          start: { leftCents: 1_000, usableCents: 1_000 },
          goodwill: { leftCents: 0, usableCents: 0 },
        }
      : {
          paid: { leftCents: 0, usableCents: 0 },
          start: { leftCents: 0, usableCents: 0 },
          goodwill: { leftCents: 0, usableCents: 0 },
        },
    monthCents: full ? 6_215 : 0,
    limits: [],
    members: full
      ? [
          { id: owner, name: 'Ruth Krause', role: 'owner' },
          { id: 'person-2', name: 'Emil Editor', role: 'admin' },
          { id: 'person-3', name: 'Lina Leser', role: 'member' },
        ]
      : [{ id: owner, name: 'Nina Neu', role: 'owner' }],
    websites: full ? ['a', 'b', 'c'].map((end) => `6f1d8c14-3df5-4c0e-8a35-5b0a0b6a0c1${end}`) : [],
    payments: full
      ? [
          { id: '0b7f0a52-7a0e-4a30-9d6f-2f7f4a1f0a01', at: now - 3 * day, cents: 5_000 },
          { id: '0b7f0a52-7a0e-4a30-9d6f-2f7f4a1f0a02', at: now - 33 * day, cents: 5_000 },
        ]
      : [],
    runs: [],
    open: full ? { runs: 4, maximumCents: 320 } : { runs: 0, maximumCents: 0 },
    links: full
      ? [
          {
            id: '6f1d8c14-3df5-4c0e-8a35-5b0a0b6a0d01',
            name: 'seo.studio-nord.example',
            host: 'seo.studio-nord.example',
            since: now - 80 * day,
            seenAt: now - 6 * minute,
            monthCents: 3_140,
            monthlyCents: 10_000,
            dailyCents: null,
            paused: false,
          },
        ]
      : [],
  }
}
