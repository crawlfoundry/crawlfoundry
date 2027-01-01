import { sample } from '@crawlfoundry/contracts/agent/rankings'
import { KeywordId, type Results } from '@crawlfoundry/contracts/keywords'
import { addReading, importKeywords, trashService } from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import type { Prepared } from './prepared.ts'

const code = 'the reason as a code of this server, never a sentence'
const written = 'a sentence this server writes from figures and dates'
export const googleUpdateTexts = {
  'googleUpdates.name': 'a name from the fixed list in contracts/src/google-updates.ts',
  'googleUpdates.source': 'a Google status URL from the same fixed list',
}
// Free texts nobody else can write (tests/capabilities/untrusted.test.ts), by capability and path.
export const plainTexts: Record<string, Record<string, string>> = {
  'rankings.summary': { verdict: written },
  'rankings.track': { note: written },
  'rankings.change': { note: written },
  'rankings.bulk': { note: written },
  'rankings.stop': { note: written },
  'rankings.timeline': googleUpdateTexts,
  'rankings.competitor_timeline': googleUpdateTexts,
  'rankings.history': { ...googleUpdateTexts, 'points.readingId': 'an ID' },
  'rankings.results': { 'items.type': 'the kind of an element, letters and underscores' },
  'rankings.measurements': { 'items.reason': code },
  'rankings.measurement': { reason: code },
  'rankings.measurement_cancel': { reason: code },
  // What others wrote stands in the evidence.
  'rankings.diagnosis': {
    ...{ summary: written, nextStep: written, 'estimatedVisits.note': written },
    ...{ 'reasons.cause': code, 'reasons.meaning': written, 'reasons.nextStep': written },
    ...{ 'against.fact': code, 'against.meaning': written },
    ...{ 'gaps.meaning': written, 'gaps.nextStep': written },
  },
}

const day = 86400000
const phrases = [
  [sample.keyword, 'trekkingschuhe'],
  [sample.released, 'trekkingstiefel'],
  [sample.edited, 'trekkingsandalen'],
] as const
export const lists = (position: number): Results => ({
  depth: 10,
  types: ['featured_snippet'],
  results: Array.from({ length: 10 }, (_, i) => ({
    absolute: i + 1,
    organic: i + 1,
    url: i + 1 === position ? 'https://garten.example/trekking' : `https://rival${i}.example/`,
    title: `Treffer ${i + 1}`,
  })),
})
// A measurement as an order leaves it behind. Nothing was ever sent or charged.
export async function order(
  { admin, owner, site, org, customer }: Omit<Prepared, 'app'>,
  { id, keywords, open = false }: { id: string; keywords: readonly string[]; open?: boolean },
) {
  if (owner.kind !== 'session') throw new Error('Owner required')
  const at = Date.now() - day
  await admin.query(
    `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
       access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,
       accepted_at,generation,settled_at,charged)
     SELECT $1,$2,$3,$4,epoch,$5,repeat('a',64),repeat('b',64),repeat('c',64),repeat('d',64),$6,$7,0,1,1,
       $8::bigint,$8::bigint+300000,$8::bigint,1,$9,$10 FROM app.installation`,
    [
      ...[id, site, org, customer, owner.subject],
      {
        quote: {
          ...{ kind: 'tracking', depth: 10, channel: 'cloud', simulated: true },
          items: keywords.map((unit) => ({ id: unit, version: 0, unit, measuredAt: null })),
        },
      },
      ...(open ? ['queued', at, null, null] : ['completed', at, at + 60000, 0]),
    ],
  )
}

export async function prepare(t: Prepared) {
  const { admin, app, owner, site } = t
  await importKeywords(app, owner, site, {
    ...{ market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' },
    ...{ source: 'manual', list: null, tracked: true, maximumCents: 0 },
    entries: phrases.map(([, phrase]) => ({ phrase, topic: 'Trekking' })),
  })
  for (const [id, phrase] of phrases)
    await admin.query('UPDATE data.keyword SET id=$1 WHERE workspace_id=$2 AND phrase=$3', [
      ...[id, site, phrase],
    ])
  const measured = [
    [sample.keyword, Date.now() - 40 * day, 2],
    [sample.keyword, Date.now() - 2 * day, 9],
    [sample.keyword, Date.parse(sample.readingAt), 4],
    [sample.keyword, Date.parse(sample.deletedReadingAt), 5],
    [sample.released, Date.now() - 2 * day, 7],
  ] as const
  for (const [id, observedAt, position] of measured)
    await addReading(app, owner, site, {
      id: KeywordId.parse(id),
      reading: {
        ...{ kind: 'serp', source: 'manual', costCents: 0, observedAt },
        value: lists(position),
      },
    })
  const trash = trashService(app)
  const reading = `${sample.keyword}:${Date.parse(sample.deletedReadingAt)}`
  await trash.put(owner, site, { kind: 'rankings.reading', items: [reading] })

  const service = rankingService(app)
  for (const [id, name] of [
    [sample.view, 'Verluste'],
    [sample.spareView, 'Alt'],
    [sample.deletedView, 'Weg'],
  ] as const) {
    await service.saveView(owner, site, { area: 'rankings', name, state: { change: 'down' } })
    await admin.query('UPDATE app.saved_view SET id=$1 WHERE name=$2', [id, name])
  }
  await trash.put(owner, site, { kind: 'rankings.view', items: [sample.deletedView] })
  await service.addCompetitor(owner, site, { domain: 'rival1.example' })
  await order(t, { id: sample.run, keywords: [sample.keyword] })
  await order(t, { id: sample.openRun, keywords: [sample.keyword], open: true })
}
