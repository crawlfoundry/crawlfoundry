import { randomUUID } from 'node:crypto'
import { sample } from '@crawlfoundry/contracts/agent/research'
import { trendSample } from '@crawlfoundry/contracts/agent/search-trends'
import { benchmarkSample } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { lookupSample } from '@crawlfoundry/contracts/agent/serp-lookups'
import { keywordDiscoveryService, trashService } from '@crawlfoundry/core'
import { storeTrend } from '../trend-rows.ts'
import type { PlainTexts, Prepared } from './prepared.ts'

const [sent, asks] = ['what this call itself sent', 'a question word from a fixed list']
const hosts = 'host names, which hold no sentence'
export const plainTexts: PlainTexts = {
  'research.models': { 'items.name': 'an AI model this installation offers' },
  'research.keywords': { 'items.question': asks },
  'research.keyword': { 'keyword.question': asks },
  'research.questions_by_word': { 'items.word': asks },
  'research.metrics': {
    ...{ 'items.phrase': sent, unknown: sent, withheld: sent },
    note: 'a sentence this server writes',
  },
  'research.serp_changes': { note: 'a sentence this server writes from days' },
  'research.serp_history': { 'items.entered': hosts, 'items.left': hosts },
}

const phrases = [sample.phrase, 'gartenhaus holz']
// Looked-up result pages, and comparisons of the own page with them.
async function results({ admin, app, owner, site }: Prepared) {
  const at = Date.now() - 3_600_000
  const urls = Array.from({ length: 10 }, (_, i) =>
    i === 2 ? 'https://garten.example/haus' : `https://platz${i + 1}.example/seite`,
  )
  const value = {
    depth: 10,
    results: urls.map((url, i) => ({
      ...{ absolute: i + 1, organic: i + 1, url },
      title: `Treffer ${i + 1}`,
    })),
    questions: ['Was kostet ein Gartenhaus?'],
    related: ['gartenhaus holz'],
  }
  const { page, spare, deleted, phrase } = lookupSample
  for (const [id, name] of [
    [page, phrase],
    [spare, 'gartenhaus streichen'],
    [deleted, 'gartenhaus kaufen'],
  ])
    await admin.query(
      `INSERT INTO data.serp_lookup(id,workspace_id,order_id,kind,phrase,normalized,market,language,device,
         measured_at,asked,depth,position,url,types,value,created_at)
       VALUES($1,$2,$3,'page',$4,$4,'DE','de','desktop',$5,10,10,3,$6,'{people_also_ask}',$7,$5)`,
      [id, site, randomUUID(), name, at, urls[2], JSON.stringify(value)],
    )
  const { results: first } = value
  const month = (at: number) => ({
    ...{ at, depth: 10, position: 3, url: urls[2], types: [] },
    hits: first.map(({ organic, url }) => ({
      ...{ position: organic, host: new URL(url).hostname, url },
    })),
  })
  const months = [at - 20 * 86_400_000, at - 50 * 86_400_000].map(month)
  await admin.query(
    `INSERT INTO data.serp_lookup(workspace_id,order_id,kind,phrase,normalized,market,language,device,
       measured_at,asked,depth,position,url,value,created_at)
     VALUES($1,$2,'history',$3,$3,'DE','de','',$4,10,10,3,$5,$6,$4)`,
    [site, randomUUID(), 'gartenhaus streichen', at, urls[2], JSON.stringify({ pages: months })],
  )
  const facts = (words: number, terms: string[]) => ({
    ...{ title: 'Gartenhaus', words, headings: 2, internalLinks: 12, externalLinks: 1, terms },
    outline: [{ level: 1, text: 'Gartenhaus bauen' }],
    ...{ kind: 'guide', sign: 'article_data' },
  })
  const { benchmark, ...others } = benchmarkSample
  for (const id of [benchmark, others.spare, others.deleted]) {
    await admin.query(
      `INSERT INTO data.serp_benchmark(id,workspace_id,epoch,actor,lookup_id,phrase,market,language,device,location,
         measured_at,own_url,own_position,state,created_at,finished_at)
       VALUES($1,$2,$3,$4,$5,$6,'DE','de','desktop','',$7,$8,3,'complete',$7,$7)`,
      [id, site, randomUUID(), 'subject' in owner ? owner.subject : '', page, phrase, at, urls[2]],
    )
    for (const [i, url] of [urls[2]!, ...urls.filter((_, i) => i !== 2)].entries())
      await admin.query(
        `INSERT INTO data.serp_benchmark_page(benchmark_id,place,position,host,url,state,status,facts,due_at,checked_at)
         VALUES($1,$2,$3,$4,$5,'read',200,$6,$7,$7)`,
        [
          ...[id, i, urls.indexOf(url) + 1, new URL(url).hostname, url],
          JSON.stringify(facts(600 + i * 100, i ? ['fundament', 'bauantrag'] : ['holz'])),
          at,
        ],
      )
  }
  await trashService(app).put(owner, site, { kind: 'research.serp', items: [deleted] })
  await trashService(app).put(owner, site, { kind: 'research.benchmark', items: [others.deleted] })
}
// Four years of a summer phrase, one without a season, and one in the trash.
async function trends({ admin, app, owner, site }: Prepared) {
  const { trend, spare, deleted } = trendSample
  const summer = (month: number) => ({ 5: 900, 6: 1200, 7: 900 })[month] ?? 200
  await storeTrend(admin, site, sample.phrase, summer, { id: trend })
  await storeTrend(admin, site, 'gartenhaus streichen', () => 90, { id: spare })
  await storeTrend(admin, site, 'gartenhaus kaufen', () => 300, { id: deleted })
  await trashService(app).put(owner, site, { kind: 'research.trend', items: [deleted] })
}
export async function prepare(t: Prepared) {
  const { admin, app, owner, site } = t
  const service = keywordDiscoveryService(app, {
    profile: () => ({ market: undefined, ai: {} }),
    autocomplete: () => undefined,
    meter: {
      reserve: () => Promise.reject(new Error('Nothing is bought here')),
      settle: () => Promise.reject(new Error('Nothing is bought here')),
    },
    channel: () => 'selfhost',
  })
  // The number of a research is its order.
  for (const seeds of [phrases, [...phrases, 'gartenhaus bauen'], ['zaun'], ['teich']])
    await service.create(owner, site, { seeds, market: 'DE', language: 'de' })
  const { id } = await service.get(owner, site, sample.deleted)
  await trashService(app).put(owner, site, { kind: 'research.run', items: [id] })
  // Topics of its own with a known number. The last one lies in the trash.
  for (const [topic, name] of [
    [sample.topic, 'Beratung'],
    [sample.spareTopic, 'Aufbau'],
    [sample.deletedTopic, 'Pflege'],
  ])
    await admin.query(
      `INSERT INTO data.discovery_own_topic(run_id,workspace_id,id,name,created_at)
       SELECT id,workspace_id,$2,$3,$4 FROM data.discovery_run WHERE workspace_id=$1 AND number=$5`,
      [site, topic, name, Date.now(), sample.run],
    )
  await trashService(app).put(owner, site, { kind: 'research.topic', items: [sample.deletedTopic] })
  // Current figures, so that the example of research.preview has nothing to buy.
  await admin.query(
    `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,difficulty,trend,measured_at)
     VALUES($1,'DE','de',$2,$2,90,20,'[]',$3)`,
    [site, sample.phrase, Date.now()],
  )
  await results(t)
  await trends(t)
}
