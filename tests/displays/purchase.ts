import type { z } from 'zod'
import { PreviewedSchedule } from '@crawlfoundry/contracts/agent/automation'
import type { Frame } from '@crawlfoundry/contracts/agent/common'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'

// Answers a display is tested and drawn with. Every one of them fits the contract of its tool.
const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const frame: Frame = {
  site: { id: id(1), domain: 'laufschuhe-profi.example' },
  period: null,
  asOf: null,
  source: null,
  coverage: null,
  missing: [],
  cost: { cents: 0, currency: 'EUR' },
  page: null,
  link: null,
  untrusted: [],
}
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
const budget = {
  perPurchaseCents: 200,
  periodLeftCents: 1684,
  periodEndsAt: '2027-01-24T00:00:00.000Z',
  totalLeftCents: 5684,
  endsAt: '2027-03-25T00:00:00.000Z',
  paused: false,
}
export const preview = PurchasePreview.parse({
  previewId: id(20),
  state: 'ready',
  reason: null,
  kind: 'keywords.data',
  payer: 'wallet',
  currency: 'EUR',
  items: [{ item: 'keyword_metrics', quantity: 88, unitPrice: '0.0004', fee: '0.01', cents: 5 }],
  reused: { count: 12, oldestAt: '2026-11-28T08:00:00.000Z', newestAt: '2026-12-19T08:00:00.000Z' },
  running: [],
  ...{ expectedCents: 5, maximumCents: 5 },
  supplierUsd: null,
  availableCents: 3120,
  missingCents: null,
  budget,
  schedule: null,
  expiresAt: later(5),
  link: 'https://app.example/o/profi/w/laufschuhe/agents',
})
export const bought = Purchase.parse({
  previewId: id(20),
  kind: 'keywords.data',
  state: 'accepted',
  afterSeconds: 10,
  reason: null,
  runs: [id(30)],
  scheduleId: null,
  maximumCents: 5,
  chargedCents: null,
  payer: 'wallet',
  budget,
  approval: null,
})
const answer = (data: object) => ({ ...frame, data })
const nothing = { count: 0, oldestAt: null, newestAt: null }
// One purchase of an area, by item, quantity, price of one in euros and cents.
type Sold = [item: string, quantity: number, unitPrice: string, cents: number]
const sale = (kind: string, sold: Sold[]) => ({
  ...{ ...preview, kind, reused: nothing },
  items: sold.map(([item, quantity, unitPrice, cents]) => ({
    ...{ item, quantity, unitPrice, fee: null, cents },
  })),
  expectedCents: sold.reduce((sum, [, , , cents]) => sum + cents, 0),
  maximumCents: sold.reduce((sum, [, , , cents]) => sum + cents, 0),
})

const unread = (status: string, link: string | null = null) => ({
  tool: 'knowledge_preview',
  input: { language: 'de' },
  answered: answer({
    ...sale('knowledge.analysis', []),
    ...{ previewId: null, state: 'nothing_to_buy', expiresAt: null, link },
    analysis: { pages: 0, status, choices: [], unchangedFree: true },
  }),
})

// "Watch my rankings every week for at most 40 cents a month."
const wish = { kind: 'rankings', limits: { perMonthCents: 40 } }
const rhythm = {
  ...{ frequency: 'weekly', weekdays: [1], monthDay: null, timeOfDay: '06:00' },
  ...{ timezone: 'Europe/Berlin', startDate: '2026-12-25', endDate: '2027-03-25' },
}
type Plan = z.input<typeof PreviewedSchedule>['plan']
export const plan = PreviewedSchedule.parse({
  previewId: id(41),
  step: 'purchases_confirm',
  plan: {
    kind: 'rankings',
    scheduleId: null,
    name: 'Rankings jede Woche',
    scope: { keywords: 'all', depth: 10 },
    rhythm,
    chosen: ['name', 'scope', 'rhythm', 'end', 'perRun', 'total', 'alerts'],
    next: [
      ...['2026-12-28T05:00:00.000Z', '2027-01-04T05:00:00.000Z'],
      ...['2027-01-11T05:00:00.000Z', '2027-01-18T05:00:00.000Z'],
    ],
    ...{ runs: 13, items: 42, expectedRunCents: 11, expectedThisMonthCents: 11 },
    runsPerMonth: { planned: 5, covered: 3 },
    limits: { perRunCents: 14, perMonthCents: 40, totalCents: 143, maximumRuns: null },
    ...{ tightest: 'month', problems: [] },
  },
  purchase: {
    ...{ ...preview, previewId: id(41), kind: 'automation.schedule', reused: nothing },
    items: [{ item: 'scheduled_run', quantity: 13, unitPrice: '0.11', fee: null, cents: 143 }],
    // Enough for the next run, not for all of them.
    ...{ maximumCents: 143, availableCents: 100, missingCents: 43 },
    schedule: {
      ...{ perRunCents: 14, perMonthCents: 40, totalCents: 143 },
      endsAt: '2027-03-25T00:00:00.000Z',
    },
  },
})
const planned = (change: Partial<Plan>, sold: Partial<z.input<typeof PurchasePreview>>) => ({
  ...plan,
  plan: { ...plan.plan, ...change },
  purchase: { ...plan.purchase, ...sold },
})
const unsold = (step: string, change: Partial<Plan>) => ({
  ...{ previewId: null, step, purchase: null },
  plan: { ...plan.plan, ...change },
})
const tool = 'keyword_data_preview'
const input = { filter: { focus: 'buyable' } }
export const cases = {
  agent: {
    tool: 'actions_site_buy',
    input: { taskId: id(1) },
    answered: answer(sale('actions.start', [['agent_run', 1, '0.20', 20]])),
  },
  antwort: {
    tool: 'local_preview',
    input: { action: 'reply', reviewId: id(50) },
    answered: answer(sale('local.answer', [['review_answer', 1, '0.01', 1]])),
  },
  firma: {
    tool: 'knowledge_site_buy',
    input: { language: 'de', source: { kind: 'stored' } },
    answered: answer(sale('knowledge.brief', [['company_brief', 1, '0.02', 2]])),
  },
  bereit: { tool, input, answered: answer(preview) },
  freigabe: {
    tool,
    input,
    answered: answer({
      ...preview,
      state: 'needs_approval',
      reason: 'per_purchase',
      maximumCents: 412,
      items: [
        { item: 'ranking_measurement', quantity: 1200, unitPrice: '0.0031', fee: null, cents: 372 },
        { item: 'complete_results', quantity: 1200, unitPrice: '0.00033', fee: null, cents: 40 },
      ],
      reused: nothing,
      running: [id(31), id(32)],
    }),
  },
  anbieter: {
    tool,
    input,
    answered: answer({ ...preview, payer: 'supplier', supplierUsd: '0.0552', availableCents: null }),
  },
  guthaben: {
    tool,
    input,
    answered: answer({
      ...preview,
      state: 'insufficient_funds',
      maximumCents: 860,
      missingCents: 540,
      availableCents: 320,
      items: [
        { item: 'keyword_metrics', quantity: 21400, unitPrice: '0.0004', fee: '0.04', cents: 860 },
      ],
    }),
  },
  nichts: {
    tool,
    input,
    answered: answer({
      ...preview,
      previewId: null,
      state: 'nothing_to_buy',
      items: [],
      maximumCents: 0,
      expiresAt: null,
      reused: { count: 100, oldestAt: '2026-12-19T08:00:00.000Z', newestAt: '2026-12-19T09:00:00.000Z' },
    }),
  },
  zeitplan: { tool: 'schedules_preview', input: wish, answered: answer(plan) },
  zeitplanAendern: {
    tool: 'schedules_preview',
    input: { scheduleId: id(40), limits: { perMonthCents: 900 } },
    answered: answer(
      planned(
        {
          scheduleId: id(40),
          kind: 'ai_visibility',
          name: 'Fragen zu Laufschuhen',
          scope: { providers: ['openai'] },
          rhythm: { ...rhythm, frequency: 'monthly', monthDay: 15, timezone: 'America/New_York' },
          chosen: [],
          next: [
            ...['2027-01-15T11:00:00.000Z', '2027-02-15T11:00:00.000Z'],
            ...['2027-03-15T10:00:00.000Z'],
          ],
          ...{ runs: 3, items: 24, tightest: null, runsPerMonth: { planned: 1, covered: 1 } },
          ...{ expectedRunCents: 310, expectedThisMonthCents: 0 },
          limits: { perRunCents: 390, perMonthCents: 900, totalCents: 1170, maximumRuns: null },
        },
        { state: 'needs_approval', reason: 'schedule', maximumCents: 1170 },
      ),
    ),
  },
  zeitplanGuthaben: {
    tool: 'schedules_preview',
    input: wish,
    answered: answer({
      ...planned(
        { problems: ['balance'], tightest: 'balance' },
        {
          ...{ previewId: null, state: 'insufficient_funds', expiresAt: null },
          ...{ availableCents: 4, missingCents: 7 },
        },
      ),
      step: 'change_request',
    }),
  },
  zeitplanSpeichern: {
    tool: 'schedules_preview',
    input: { scheduleId: id(40), limits: { perMonthCents: 33 } },
    answered: answer(
      unsold('schedules_save', {
        scheduleId: id(40),
        chosen: [],
        limits: { ...plan.plan.limits, perMonthCents: 33 },
      }),
    ),
  },
  zeitplanOhneDaten: {
    tool: 'schedules_preview',
    input: { kind: 'keywords' },
    answered: answer(
      unsold('change_request', {
        kind: 'keywords',
        name: 'Kennzahlen',
        scope: { olderThanDays: 27 },
        rhythm: { ...rhythm, frequency: 'monthly', monthDay: 1 },
        next: ['2027-01-01T05:00:00.000Z', '2027-02-01T05:00:00.000Z', '2027-03-01T05:00:00.000Z'],
        runs: 3,
        problems: ['nothing_to_measure'],
        ...{ items: 0, expectedRunCents: 0, expectedThisMonthCents: 0, tightest: null },
        runsPerMonth: { planned: 1, covered: 1 },
        limits: { perRunCents: 0, perMonthCents: 0, totalCents: null, maximumRuns: null },
      }),
    ),
  },
  zeitplanGrenze: {
    tool: 'schedules_preview',
    input: { ...wish, limits: { perRunCents: 5 } },
    answered: answer(
      unsold('change_request', {
        problems: ['below_expected'],
        tightest: 'run',
        limits: { ...plan.plan.limits, perRunCents: 5 },
      }),
    ),
  },
  zeitplanBeleg: {
    tool: 'purchases_confirm',
    answered: answer({
      ...bought,
      ...{ kind: 'automation.schedule', runs: [], scheduleId: id(40) },
      ...{ maximumCents: 143, chargedCents: 0 },
    }),
  },
  // Measuring again from a display: part of it is there, needs an approval, too little money.
  messung: {
    tool: 'rankings_preview',
    input: { filter: { tag: 'Winter' }, sort: 'position', first: 20 },
    answered: answer({
      ...sale('rankings.measurement', [
        ['ranking_measurement', 20, '0.0031', 7],
        ['complete_results', 20, '0.00033', 1],
        ['second_measurement', 4, '0.0031', 2],
      ]),
      reused: { ...preview.reused, count: 3 },
    }),
  },
  rasterFreigabe: {
    tool: 'local_preview',
    input: { action: 'grid', gridId: id(51), keywords: ['laufschuhe kaufen'], devices: ['mobile'] },
    answered: answer({
      ...sale('local.grid', [['grid_point', 49, '0.0022', 11]]),
      ...{ state: 'needs_approval', reason: 'not_included' },
    }),
  },
  fragenGuthaben: {
    tool: 'ai_preview',
    input: { action: 'questions', topic: 'Beratung', providers: ['openai', 'chatgpt_app'] },
    answered: answer({
      ...sale('ai_visibility.questions', [
        ['answers_openai', 24, '0.011', 27],
        ['answers_chatgpt_app', 24, '0.0044', 11],
      ]),
      ...{ previewId: null, state: 'insufficient_funds', expiresAt: null },
      ...{ availableCents: 12, missingCents: 26 },
    }),
  },
  recherche: {
    tool: 'research_preview',
    input: { action: 'research', run: 12, data: 'related', phrases: ['laufschuhe'] },
    answered: answer({
      ...{ ...preview, kind: 'research.data', reused: nothing, maximumCents: 9 },
      items: [
        { item: 'related_searches', quantity: 1, unitPrice: '0.02', fee: null, cents: 2 },
        { item: 'keyword_suggestions', quantity: 1, unitPrice: '0.03', fee: null, cents: 3 },
        { item: 'keyword_ideas', quantity: 1, unitPrice: '0.04', fee: null, cents: 4 },
      ],
    }),
  },
  ergebnisseiten: {
    tool: 'research_preview',
    input: { action: 'serp_pages', phrases: ['laufschuhe damen'], market: 'DE', language: 'de' },
    answered: answer({
      ...{ ...preview, kind: 'research.serps', maximumCents: 14 },
      items: [{ item: 'result_page', quantity: 40, unitPrice: '0.0035', fee: null, cents: 14 }],
      reused: { ...preview.reused, count: 3 },
    }),
  },
  zurueck: {
    tool: 'research_preview',
    input: { action: 'serp_history', phrases: ['laufschuhe damen'], market: 'DE', language: 'de' },
    answered: answer({
      ...{ ...preview, kind: 'research.serp_history', reused: nothing, maximumCents: 60 },
      ...{ state: 'needs_approval', reason: 'not_included' },
      items: [{ item: 'result_history', quantity: 2, unitPrice: '0.3', fee: null, cents: 60 }],
    }),
  },
  domain: {
    tool: 'domains_preview',
    input: { action: 'data', domain: 'laufmagazin.example' },
    answered: answer(
      sale('domains.data', [
        ['figures', 1, '0.0101', 2],
        ['keywords', 1000, '0.00015', 15],
        ['history', 1, '0.0101', 2],
        ['pages', 100, '0.0002', 2],
        ['rivals', 100, '0.0002', 2],
      ]),
    ),
  },
  wettbewerb: {
    tool: 'competitors_preview',
    input: { domains: ['laufmagazin.example', 'sporthaus.example'] },
    answered: answer(
      sale('competitors.data', [
        ['link_figures', 2, '0.02', 4],
        ['keyword_gap', 2000, '0.0001', 20],
        ['link_gap', 1000, '0.00005', 5],
        ['link_history', 2, '0.02', 4],
      ]),
    ),
  },
  backlinks: {
    tool: 'backlinks_preview',
    input: { action: 'data' },
    answered: answer(
      sale('backlinks.data', [
        ['linking_domains', 1000, '0.00005', 5],
        ['links', 1000, '0.00005', 5],
        ['anchors', 100, '0.0003', 3],
        ['linked_pages', 100, '0.0003', 3],
        ['link_days', 1, '0.02', 2],
        ['link_changes', 1, '0.02', 2],
      ]),
    ),
  },
  linkpruefung: {
    tool: 'backlinks_preview',
    input: { action: 'check', domain: 'laufmagazin.example' },
    answered: answer(sale('backlinks.domain_check', [['lost_links', 100, '0.0003', 3]])),
  },
  linkpruefungOrganisation: {
    tool: 'backlinks_organization_buy',
    input: { domain: 'laufmagazin.example' },
    answered: answer(sale('backlinks.domain_check', [['lost_links', 100, '0.0003', 3]])),
  },
  massenpruefung: {
    tool: 'domains_preview',
    input: {
      ...{ action: 'check', targets: ['laufmagazin.example', 'sporthaus.example'] },
      ...{ market: 'DE', language: 'de' },
    },
    answered: answer(
      sale('domains.check', [
        ['bulk_search', 80, '0.0003', 3],
        ['bulk_authority', 80, '0.0004', 4],
        ['bulk_domains', 80, '0.0004', 4],
        ['bulk_links', 80, '0.0004', 4],
        ['bulk_spam', 80, '0.0004', 4],
      ]),
    ),
  },
  suchtrend: {
    tool: 'research_preview',
    input: { action: 'trends', phrases: ['laufschuhe'], market: 'DE', language: 'de' },
    answered: answer(sale('research.trends', [['search_trend', 1, '0.01', 1]])),
  },
  profile: {
    tool: 'local_preview',
    input: { action: 'profiles', businessIds: [id(50)], market: 'DE', language: 'de' },
    answered: answer(sale('local.profiles', [['business_profile', 3, '0.0054', 2]])),
  },
  rezensionen: {
    tool: 'local_preview',
    input: { action: 'reviews', businessIds: [id(50)], market: 'DE', language: 'de' },
    answered: answer(sale('local.reviews', [['business_reviews', 15, '0.00075', 2]])),
  },
  positionen: {
    tool: 'rankings_preview',
    input: { sort: 'position', first: 20 },
    answered: answer(
      sale('rankings.measurement', [
        ['ranking_measurement', 20, '0.0031', 7],
        ['complete_results', 20, '0.00033', 1],
      ]),
    ),
  },
  raster: {
    tool: 'local_preview',
    input: { action: 'grid', gridId: id(51) },
    answered: answer(sale('local.grid', [['grid_point', 50, '0.0031', 16]])),
  },
  messreihe: {
    tool: 'local_preview',
    input: { action: 'schedule', gridId: id(51), version: 0 },
    answered: answer({
      ...sale('local.schedule', [['local_schedule', 2, '0.16', 32]]),
      schedule: {
        ...{ perRunCents: 16, perMonthCents: 32, totalCents: 32 },
        endsAt: '2027-01-25T06:00:00.000Z',
      },
    }),
  },
  unternehmen: {
    tool: 'local_preview',
    input: { action: 'search', phrase: 'Laufladen', place: 1004074 },
    answered: answer(sale('local.search', [['business_search', 1, '0.0031', 1]])),
  },
  fragen: {
    tool: 'ai_preview',
    input: { action: 'questions', promptIds: [id(52)], providers: ['chatgpt_app', 'gemini_app'] },
    answered: answer(
      sale('ai_visibility.questions', [
        ['answers_chatgpt_app', 12, '0.0052', 7],
        ['answers_gemini_app', 12, '0.0052', 7],
      ]),
    ),
  },
  modellfrage: {
    tool: 'ai_preview',
    input: {
      ...{ action: 'exploration', text: 'Wo kaufe ich Laufschuhe?', brand: 'Laufladen' },
      ...{ market: 'DE', language: 'de', providers: ['openai'] },
    },
    answered: answer({
      ...sale('ai_visibility.exploration', [['answers_openai', 1, '0.03', 3]]),
      exploration: {
        ...{ text: 'Wo kaufe ich Laufschuhe?', brand: 'Laufladen', market: 'DE', language: 'de' },
        models: ['gpt-6-luna'],
      },
    }),
  },
  einzelfrage: {
    tool: 'ai_preview',
    input: { action: 'check', question: 'Wo kaufe ich Laufschuhe?', assistants: ['chatgpt'] },
    answered: answer(sale('ai_visibility.check', [['answers_openai', 1, '0.03', 3]])),
  },
  themenfragen: {
    tool: 'ai_preview',
    input: { action: 'topic', topic: 'Laufschuhe', rows: 100 },
    answered: answer(sale('ai_visibility.check', [['topic_questions', 100, '0.0013', 26]])),
  },
  markenpruefung: {
    tool: 'ai_preview',
    input: {
      action: 'tool',
      target: {
        ...{ kind: 'brand', domain: null, brand: 'Garten', facts: [], engines: ['chatgpt'], mood: true },
        questions: { known: 'Wer?', facts: 'Was?', tone: 'Wie?', advice: 'Warum?' },
      },
    },
    answered: answer(sale('ai_visibility.check', [['answers_openai', 4, '0.03', 11]])),
  },
  vergleich: {
    tool: 'content_comparison_preview',
    input: {
      comparison: {
        action: 'start',
        phrase: 'Gartenhaus kaufen',
        market: 'DE',
        language: 'de',
        device: 'desktop',
        location: null,
        assistants: [],
        ownChoice: null,
      },
    },
    answered: answer({
      ...sale('content.comparison', [
        ['result_page', 1, '0.01', 1],
        ['read_pages', 19, '0', 0],
      ]),
      comparison: {
        method: 'words',
        pages: 19,
        calls: 0,
        serpStored: false,
        visibility: true,
        assistants: [],
        charges: [
          {
            part: 'serp',
            payer: 'wallet',
            currency: 'EUR',
            maximumCents: 1,
            maximumUsd: null,
            availableCents: 3120,
            lines: [0],
          },
        ],
      },
    }),
  },
  formulierung: {
    tool: 'competitors_wording_preview',
    input: { id: id(61), language: 'de' },
    answered: answer({
      ...sale('competitors.wording', [['study_wording', 1, '0.04', 4]]),
      ...{ payer: 'supplier', supplierUsd: '0.04', availableCents: null },
    }),
  },
  auswertung: {
    tool: 'knowledge_preview',
    input: { language: 'de' },
    answered: answer({
      ...sale('knowledge.analysis', [['website_groups', 4, '0.02', 8]]),
      analysis: {
        ...{ pages: 38, status: 'ready', unchangedFree: true },
        choices: [
          { group: 'company', pages: 8, maximumCents: 2 },
          { group: 'offer', pages: 30, maximumCents: 6 },
        ],
      },
    }),
  },
  // Nothing was read and nothing can be bought, for a reason somebody can do something about.
  auswertungOhnePruefung: unread('no_audit', 'https://garten.example/o/garten/w/shop/audit'),
  auswertungOhneModell: unread('setup'),
  auswertungLaeuft: unread('running'),
  belegTrend: {
    tool: 'purchases_confirm',
    answered: answer({ ...bought, kind: 'research.trends', chargedCents: 1 }),
  },
  abgelaufen: {
    tool,
    input,
    answered: answer({ ...preview, expiresAt: '2026-12-24T09:00:00.000Z' }),
  },
  wartet: {
    tool: 'purchases_confirm',
    answered: answer({
      ...bought,
      state: 'waiting_approval',
      reason: 'per_purchase',
      runs: [],
      scheduleId: null,
      maximumCents: 412,
      approval: {
        number: 7,
        url: 'https://app.example/o/profi/w/laufschuhe/approvals/7',
        expiresAt: '2026-12-26T09:30:00.000Z',
      },
    }),
  },
  bestellt: { tool: 'purchases_confirm', answered: answer(bought) },
  beleg: {
    tool: 'purchases_confirm',
    answered: answer({ ...bought, state: 'delivered', afterSeconds: null, chargedCents: 4 }),
  },
  teilweise: {
    tool: 'purchases_confirm',
    answered: answer({ ...bought, state: 'incomplete', afterSeconds: null, chargedCents: 3 }),
  },
}
