import { sample } from '@crawlfoundry/contracts/agent/keywords'
import { createKeywordTag, importKeywords, modifyKeywords, trashService } from '@crawlfoundry/core'
import type { PlainTexts, Prepared } from './prepared.ts'

export const plainTexts: PlainTexts = {
  'keywords.lookup': { 'matches.phrase': 'what this call itself sent' },
  'keywords.matrix': { 'topics.cells.column': 'an intent, a status key or a range of places' },
  'keywords.stages': { 'stages.key': 'a key of letters and digits' },
  'keywords.stages_save': { 'stages.key': 'a key of letters and digits' },
}

const phrases = [
  [sample.keyword, 'laufschuhe damen', 'Laufschuhe'],
  [sample.question, 'Womit pflege ich Rosen', null],
  [sample.planned, 'laufschuhe herren', 'Laufschuhe'],
  [sample.measured, 'wanderschuhe', 'Altes Thema'],
  // The examples delete one and bring the other back.
  [sample.spare, 'badeschuhe', null],
  [sample.deleted, 'gartenclogs', null],
  ['a0000000-0000-4000-8000-000000000006', 'sandalen', sample.spareTopic],
  ['a0000000-0000-4000-8000-000000000007', 'gummistiefel', sample.deletedTopic],
] as const
const lists = [
  [sample.list, 'Bestand'],
  [sample.spareList, 'Alte Liste'],
  [sample.deletedList, 'Frühere Liste'],
] as const
const tags = [
  [sample.tag, 'bestand'],
  [sample.spareTag, 'alt'],
  [sample.deletedTag, 'frueher'],
] as const
const views = [
  [sample.view, 'Bestand'],
  [sample.spareView, 'Alte Ansicht'],
  [sample.deletedView, 'Frühere Ansicht'],
] as const
export async function prepare({ admin, app, owner, site }: Prepared) {
  const measuredAt = Date.now() - 86400000
  await importKeywords(app, owner, site, {
    market: 'DE',
    language: 'de',
    device: 'desktop',
    location: null,
    engine: 'google',
    source: 'manual',
    list: null,
    tracked: true,
    maximumCents: 0,
    entries: phrases.map(([, phrase, topic]) => ({ phrase, topic })),
  })
  for (const [id, phrase] of phrases)
    await admin.query('UPDATE data.keyword SET id=$1 WHERE workspace_id=$2 AND phrase=$3', [
      id,
      site,
      phrase,
    ])
  const results = Array.from({ length: 10 }, (_, i) => ({
    absolute: i + 1,
    organic: i + 1,
    url: i === 2 ? 'https://garten.example/schuhe' : `https://rival${i || ''}.example/`,
    title: `Treffer ${i + 1}`,
  }))
  await admin.query(
    `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,absolute,landing)
    VALUES ($1,$2,'serp',$3,'manual',$4,10,3,3,'https://garten.example/schuhe'),
      ($1,$2,'metrics',$3,'manual',$5,NULL,NULL,NULL,NULL)`,
    [
      site,
      sample.measured,
      measuredAt,
      JSON.stringify({ depth: 10, results }),
      JSON.stringify({
        volume: 5400,
        difficulty: 41,
        competition: 60,
        cpc: { minor: 85, currency: 'EUR' },
        intent: 'commercial',
        trend: [{ month: '2026-10-01', volume: 5400 }],
      }),
    ],
  )
  for (const [, name] of lists)
    await modifyKeywords(app, owner, site, { kind: 'createList', input: { mode: 'manual', name } })
  for (const [, name] of tags) await createKeywordTag(app, owner, site, { name, color: 'teal' })
  for (const [, name] of views)
    await modifyKeywords(app, owner, site, {
      kind: 'createView',
      input: { name, state: { order: 'volume', desc: true, columns: 'standard' } },
    })
  const named = [
    ...lists.map(([id, name]) => ['keyword_list', id, name]),
    ...views.map(([id, name]) => ['keyword_saved_view', id, name]),
    ...tags.map(([id, name]) => ['keyword_tag', id, name]),
  ]
  for (const [table, id, name] of named)
    await admin.query(`UPDATE data.${table} SET id=$1 WHERE workspace_id=$2 AND name=$3`, [
      id,
      site,
      name,
    ])
  const trash = trashService(app)
  await trash.put(owner, site, { kind: 'keywords.keyword', items: [sample.deleted] })
  await trash.put(owner, site, { kind: 'keywords.list', items: [sample.deletedList] })
  await trash.put(owner, site, { kind: 'keywords.view', items: [sample.deletedView] })
  await trash.put(owner, site, { kind: 'keywords.tag', items: [sample.deletedTag] })
  await trash.put(owner, site, { kind: 'keywords.topic', items: [sample.deletedTopic] })
}
