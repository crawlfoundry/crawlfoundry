import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { sample } from '@crawlfoundry/contracts/agent/research'
import {
  ResearchPreview,
  type ResearchData,
  type ResearchDataOrder,
} from '@crawlfoundry/contracts/agent/research-data'
import { runLimits } from '@crawlfoundry/contracts/keyword-discovery'
import { Fault, researchKeys, researchOf, researchVolume } from '../index.ts'
import { wrong } from './execute.ts'
import { previewed } from './purchases.ts'
import { capability, tool, type Call } from './registry.ts'
import { candidates, keysOf } from './research-runs.ts'
import { trendsPreview } from './search-trends.ts'
import { historyPreview, pagesPreview } from './serp-lookups.ts'

// Which inputs belong to which data. Everything else is refused instead of ignored.
const uses: Record<ResearchData, readonly (keyof ResearchPreview)[]> = {
  metrics: ['phrases', 'filter', 'fresh'],
  questions: ['phrases', 'filter', 'rows', 'supplier'],
  related: ['phrases', 'filter', 'methods', 'rows', 'supplier'],
  competitor: ['domain', 'gap', 'rows'],
  ai_searches: ['phrases', 'filter', 'questions', 'thorough'],
  local_volume: ['phrases', 'filter', 'place', 'fresh'],
}
const always = new Set<string>(['run', 'data'])

async function townOf(call: Call, input: ResearchPreview) {
  const { run, phrases, filter, place, fresh = false } = input
  if (!place) throw wrong('place', 'required')
  const actor = call.as('research', 'read')
  if (!actor) throw new Fault('forbidden')
  const wish = await researchVolume(call.db, actor, call.site.id, run, {
    ...{ place, fresh },
    ...(phrases && { keys: keysOf(phrases) }),
    ...(filter && { filter: candidates(filter) }),
  })
  if (!wish) throw new Fault('not_found')
  return wish
}
async function wishOf(call: Call, input: ResearchPreview): Promise<ResearchDataOrder['wish']> {
  const { run, data, phrases, filter, domain, gap = false, methods, rows, questions } = input
  const { db, site } = call
  // Choosing keywords only reads.
  const actor = call.as('research', 'read')
  if (!actor) throw new Fault('forbidden')
  const chosen = (most: number) =>
    researchKeys(db, actor, site.id, run, {
      most,
      ...(phrases && { keys: keysOf(phrases) }),
      ...(filter && { filter: candidates(filter) }),
    })
  const some = async (most: number) => {
    if (!phrases && !filter) return undefined
    const keys = await chosen(most)
    if (!keys.length) throw new Fault('not_found')
    return keys
  }
  if (data === 'metrics') {
    const keys = await chosen(runLimits.metricsPerOrder)
    if (!keys.length) throw new Fault('not_found')
    return { kind: 'metrics', keys, fresh: false }
  }
  if (data === 'related' || data === 'questions') {
    const keys = await some(runLimits.selection)
    const modes =
      data === 'questions' ? (['questions'] as const) : (methods ?? ['related', 'suggestions'])
    return {
      kind: 'related',
      modes: [...modes],
      ...(input.supplier && { supplier: input.supplier }),
      ...(keys && { keys }),
      ...(rows && { limit: rows }),
    }
  }
  if (data === 'competitor') {
    if (!domain) throw wrong('domain', 'required')
    return { kind: 'competitor', domain, gapOnly: gap, ...(rows && { limit: rows }) }
  }
  if (questions && (phrases ?? filter)) throw wrong('questions', 'unrecognized_keys')
  const { models } = await researchOf(db).models(actor, site.id)
  if (!models.length) throw new Fault('not_configured')
  const keys = await some(runLimits.selection)
  return {
    kind: 'fanout',
    models: models.map(({ provider, model }) => ({ provider, model })),
    scope: input.thorough ? 'extended' : 'compact',
    ...(questions ? { prompts: questions } : keys && { keys }),
  }
}

const preview = capability({
  id: 'research.preview',
  right: 'buy',
  title: { de: 'Preis für Recherche-Daten', en: 'Price of research data' },
  text: {
    de: 'Zeigt vor dem Kauf, was weitere Daten für eine Recherche kosten: Kennzahlen, verwandte Keywords, Keywords eines Wettbewerbers oder die Suchen von KI-Modellen. Nennt, was kostenlos vorliegt oder schon unterwegs ist und ob das Budget reicht. Kauft nichts.',
    en: 'Shows before buying what more data for a research costs: search volume and difficulty (metrics), more keywords (related), keywords of a rival (competitor) or the searches of AI models (ai_searches). Says what is free or on its way and whether the budget covers it. Buys nothing. Then purchases_confirm with previewId within five minutes. The results appear in research_get.',
  },
  input: ResearchPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/research-runs/{run}/orders/preview' },
  additive: true,
  example: { run: sample.run, data: 'metrics', phrases: [sample.phrase] },
  async run(call, input) {
    const allowed = uses[input.data]
    for (const name of Object.keys(input) as (keyof ResearchPreview)[])
      if (!always.has(name) && !allowed.includes(name)) throw wrong(name, 'unrecognized_keys')
    if (input.phrases && input.filter) throw wrong('filter', 'unrecognized_keys')
    if (input.data === 'local_volume')
      return previewed(call, 'research.local_volume', await townOf(call, input))
    const order: ResearchDataOrder = {
      run: input.run,
      fresh: input.fresh ?? false,
      wish: await wishOf(call, input),
    }
    return previewed(call, 'research.data', order)
  },
})
export const researchPreview = tool(
  {
    name: 'research_preview',
    title: { de: 'Preise der Keyword-Recherche', en: 'Prices of keyword research' },
    text: {
      de: 'Zeigt vor dem Kauf, was Daten zu beliebigen Begriffen kosten. research: mehr Daten für eine vorhandene Recherche (run), mit data als Art. serp_pages: aktuelle Google-Ergebnisseiten, auch ohne gespeichertes Keyword. serp_history: die ersten zehn jedes Monats im letzten Jahr. trends: monatliche Suchen seit 2019. Kauft nichts. Danach purchases_confirm. Vorhandenes wird kostenlos genutzt: Seiten von heute, Verläufe und Trends der letzten 30 Tage. Lesen mit research_get, mit serp_get lookups und history oder mit trends_get. Daten für gespeicherte Keywords bepreist keyword_data_preview.',
      en: 'Shows before buying what data about any phrases costs. research: more data for a research that exists (run), data names the kind. serp_pages: current Google result pages by country, language, device, place and depth, also without a saved keyword. serp_history: the first ten of each month of the last year. trends: monthly searches since 2019. Buys nothing. Then purchases_confirm with previewId within five minutes. What is there is reused for free: result pages younger than a day, courses and trends younger than 30 days. Read the results with research_get, serp_get views lookups and history, or trends_get. For saved keywords use keyword_data_preview.',
    },
  },
  {
    action: {
      research: preview,
      serp_pages: pagesPreview,
      serp_history: historyPreview,
      trends: trendsPreview,
    },
  },
)
