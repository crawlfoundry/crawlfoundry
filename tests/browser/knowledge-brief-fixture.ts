import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { Page } from 'playwright'
import type { z } from 'zod'
import { errorRules, problemBody, type ErrorCode } from '@crawlfoundry/contracts/errors'
import {
  AnalysisPreview,
  AnalysisRun,
  AnalysisStatus,
  PageGroup,
  type StatementArea,
  type StatementKey,
} from '@crawlfoundry/contracts/website-knowledge'
import { saveProfile } from '@crawlfoundry/core'
import {
  addStatement,
  listStatements,
  proposeStatements,
  reviewStatements,
} from '@crawlfoundry/core/website-knowledge'
import type { Local } from '../../tools/local.ts'

export const key = ({ id, version, field }: StatementKey) => ({ id, version, field })
const quoted = (area: StatementArea, text: string, page: string, quote: string) => ({
  ...{ area, text, page, quote },
})

// What people and an analysis know about a garden shop. Only the reading itself is left out.
export async function gardenShop({ db, fixture, urls }: Local) {
  const { owner, a } = fixture
  await saveProfile(db, owner, a, {
    brand: 'Garten Nord',
    offer: 'Saatgut und Stauden für kleine Flächen, mit Beratung vor Ort.',
    audience: 'Menschen mit Balkon oder kleinem Garten in Norddeutschland',
    tone: 'Du, freundlich und sachlich',
  })
  const own = [
    ['locations', 'Laden in Kiel, Hafenstraße 4'],
    ['people_evidence', 'Zwei Gärtnermeisterinnen im Team'],
    ['competitors', 'Pflanzenhof Süd wirbt mit Versand am selben Tag.'],
    ['taboos', 'Keine Rabatte nennen'],
  ] as const
  for (const [area, text] of own) await addStatement(db, owner, a, { id: randomUUID(), area, text })
  const read = [
    quoted('products_prices', 'Balkonset ab 39 €', '/balkon', 'Unser Balkonset gibt es ab 39 €.'),
    quoted('offer', 'Beratung vor Ort bis 20 km um Kiel', '/beratung', 'Wir beraten bis 20 km um Kiel.'),
    quoted('questions', 'Bis wann kann ich säen?', '/fragen', 'Bis wann kann ich säen? Bis Ende Mai.'),
  ]
  await proposeStatements(db, owner, a, { items: read })
  const { items } = await listStatements(db, owner, a, { state: 'proposed' })
  await reviewStatements(db, owner, a, {
    items: items.map((row) => ({ ...key(row), action: 'confirm' as const })),
  })
  await proposeStatements(db, owner, a, {
    items: [
      quoted('offer', 'Stauden auch im Abo', '/abo', 'Unser Staudenabo kommt dreimal im Jahr.'),
      quoted(
        'brand',
        'Familienbetrieb seit 1987',
        '/ueber-uns',
        'Seit 1987 sind wir ein Familienbetrieb.',
      ),
      quoted(
        'questions',
        'Liefert ihr nach Dänemark?',
        '/fragen',
        'Liefert ihr nach Dänemark? Ja, ab 60 €.',
      ),
      quoted(
        'people_evidence',
        'Über 4.000 Kundinnen im Jahr',
        '/ueber-uns',
        'Mehr als 4.000 Kundinnen im Jahr.',
      ),
    ],
  })
  // The price on the page is another one by now, so its sentence takes over from the old one.
  const admin = new Client({ connectionString: urls.migrate })
  await admin.connect()
  try {
    const changed = await admin.query(
      `WITH old AS (UPDATE data.knowledge_claim SET gone=true WHERE workspace_id=$1 AND page='/balkon' RETURNING *)
       INSERT INTO data.knowledge_claim(workspace_id,area,words,page,quote,origin,read_at,replaces,signature,updated_at)
       SELECT workspace_id,area,'Balkonset ab 44 €',page,'Unser Balkonset gibt es ab 44 €.','analysis',$2,id,'price-44',$2 FROM old`,
      [a, Date.now()],
    )
    assert.equal(changed.rowCount, 1)
    await admin.query(
      `UPDATE data.knowledge_claim SET gone=true WHERE workspace_id=$1 AND page='/beratung'`,
      [a],
    )
  } finally {
    await admin.end()
  }
}

const day = Date.UTC(2026, 11, 20, 9)
export const analysisRun = (change: Partial<z.input<typeof AnalysisRun>> = {}) =>
  AnalysisRun.parse({
    ...{ id: randomUUID(), state: 'completed', reason: null, pages: 86, processed: 86 },
    ...{ reused: 38, skipped: 2, proposed: 5, maximumCents: 9, chargedCents: 4 },
    ...{ createdAt: day, finishedAt: day + 60_000, ...change },
  })
const sizes = { company: 6, offer: 34, guide: 41, other: 58 } satisfies Record<PageGroup, number>
export const offer = (
  groups: readonly PageGroup[] = PageGroup.options,
  change: object = {},
  most = 100,
) => {
  const pages = Math.min(
    most,
    groups.reduce((n, group) => n + sizes[group], 0),
  )
  const requests = Math.ceil(pages / 10)
  return AnalysisPreview.parse({
    status: 'ready',
    choices: PageGroup.options.map((group) => ({
      group,
      pages: sizes[group],
      maximumCents: Math.ceil(sizes[group] / 10),
    })),
    offer: {
      ...{ previewId: randomUUID(), expiresAt: Date.now() + 295_000, payer: 'wallet' },
      ...{ currency: 'EUR', pages, groups: requests, unitPrice: '0.01', feeCents: 0 },
      ...{ maximumCents: requests, supplierUsd: null, availableCents: 1240, unchangedFree: true },
    },
    ...change,
  })
}

// The two requests that need a model and a crawler. The page never notices the difference.
export async function playAnalysis(page: Page) {
  const played = {
    status: AnalysisStatus.parse({ run: null, completed: null }),
    preview: (groups?: readonly PageGroup[], most?: number): AnalysisPreview => offer(groups, {}, most),
    asked: [] as { language: string; groups?: PageGroup[]; pages?: number }[],
    started: [] as unknown[],
    refuse: undefined as ErrorCode | undefined,
    begin: () => {
      const run = analysisRun({
        ...{ state: 'running', processed: 0, reused: 0, skipped: 0, proposed: 0 },
        ...{ chargedCents: null, finishedAt: null },
      })
      played.status = { ...played.status, run }
      return run
    },
  }
  await page.route('**/company/website/*', async (route) => {
    const request = route.request()
    const body: unknown = request.postDataJSON()
    const step = new URL(request.url()).pathname.split('/').at(-1)
    const release = await page.locator('meta[name=cf-release]').getAttribute('content')
    const answer = (json: unknown, status = 200) =>
      route.fulfill({ status, json, headers: { 'X-Crawl-Release': release ?? '' } })
    if (step === 'preview') {
      const input = body as (typeof played.asked)[number]
      played.asked.push(input)
      return answer(played.preview(input.groups, input.pages))
    }
    if (step === 'status') return answer(played.status)
    if (step === 'start') {
      played.started.push(body)
      const { refuse } = played
      played.refuse = undefined
      if (refuse) return answer(problemBody(refuse, randomUUID()), errorRules[refuse].status)
      played.begin()
      return answer(played.status)
    }
    const { run } = played.status
    assert.ok(step === 'cancel' && run)
    played.status = { ...played.status, run: { ...run, state: 'cancelling' } }
    return answer(played.status)
  })
  return played
}
