import { instant, sorted, type Missing } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import {
  AddSeeds,
  CompareInput,
  ComparedRows,
  EditResearch,
  ExportResearch,
  FanoutRows,
  FanoutsInput,
  ListResearch,
  PhraseInput,
  QuestionRows,
  ResearchDetail,
  ResearchItems,
  ResearchKeywordsInput,
  ResearchOrders,
  ResearchOrdersInput,
  ResearchRows,
  ResearchSummary,
  ResearchTopicRows,
  RunOnly,
  sample,
  SavedResearch,
  SaveResearch,
  StartResearch,
  TopicsInput,
  type ResearchFilter,
  type ResearchItem,
} from '@crawlfoundry/contracts/agent/research'
import type { Gap } from '@crawlfoundry/contracts/keyword-answer'
import {
  CandidateFilter,
  type RunListItem,
  type RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { metricDetails, needsPlace } from '@crawlfoundry/contracts/keywords'
import type { ResearchKeyword } from '@crawlfoundry/contracts/research'
import {
  addresses,
  compareRuns,
  Fault,
  foldPhrase,
  researchKeywords,
  researchOf,
  researchQuestions,
  researchSubqueries,
  researchTopics,
} from '../index.ts'
import { z } from 'zod'
import { fieldIssues } from './field-issues.ts'
import { wrong } from './execute.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { following, span } from './keyword-insights.ts'
import { pages } from './paging.ts'
import { capability } from './registry.ts'

// One research: what was found, how it groups and what of it the website keeps.
const list = addresses.sitePaths.research
const page = addresses.sitePaths.researchRun
const day = (at: number | null) => (at === null ? null : instant(at))

const inRows = new Set(['volume', 'difficulty', 'cpc', 'intent', 'position'])
// The services speak of rows, the answers here of items.
const missing = (gaps: readonly Gap[], row?: z.ZodObject) =>
  gaps.flatMap(({ fields, reason }): Missing[] => {
    const shown = fields
      .filter((name) => !row || !inRows.has(name) || Object.hasOwn(row.shape, name))
      .map((name) => (name === 'rows' ? 'items' : inRows.has(name) ? 'items.' + name : name))
    return shown.length ? [{ fields: shown, reason }] : []
  })

// The stored form of phrases. One of only signs has none.
export function keysOf(phrases: string[], field = 'phrases') {
  const keys = [...new Set(phrases.map(foldPhrase))]
  if (keys.includes('')) throw wrong(field, 'invalid_value')
  return keys
}
const Chosen = z.strictObject({ filter: CandidateFilter })
export function candidates(filter: ResearchFilter = {}) {
  const { volumeMin, volumeMax, difficultyMin, difficultyMax, cpcMin, cpcMax, wordsMin, wordsMax } =
    filter
  const range = (min: number | undefined, max: number | undefined) =>
    min === undefined && max === undefined
      ? undefined
      : { ...(min !== undefined && { min }), ...(max !== undefined && { max }) }
  const { include, exclude, sources, topics, starts, order, place } = filter
  const wanted = {
    tab: filter.tab,
    except: filter.except && keysOf(filter.except, 'filter.except'),
    volume: range(volumeMin, volumeMax),
    trend: range(filter.trendMin, filter.trendMax),
    difficulty: range(difficultyMin, difficultyMax),
    cpc: range(cpcMin, cpcMax),
    words: range(wordsMin, wordsMax),
    intent: filter.intents,
    onlyNew: filter.saved === false ? true : undefined,
    hidden: filter.hidden,
    groupedQuestions: filter.groupedQuestions,
    onlyQuestions: filter.question,
    questions: filter.questionWords,
    ...{ include, exclude, sources, topics, starts, order, place },
  }
  const given = Object.entries(wanted).filter(([, value]) => value !== undefined)
  const raw = { filter: Object.fromEntries(given) }
  const parsed = Chosen.safeParse(raw)
  if (parsed.success) return parsed.data.filter
  const fields = fieldIssues(Chosen, parsed.error, raw).map((field) => ({
    ...field,
    path: field.path
      .replace(
        /^filter\.(volume|trend|difficulty|cpc|words)(?:\.(min|max))?$/,
        (_, key: string, bound: string | undefined) =>
          'filter.' + key + (bound === 'max' ? 'Max' : 'Min'),
      )
      .replace(/^filter\.questions(?:\.\d+)?$/, 'filter.questionWords')
      .replace(/^filter\.intent\b/, 'filter.intents')
      .replace(/^filter\.onlyNew$/, 'filter.saved')
      .replace(/^filter\.onlyQuestions$/, 'filter.question'),
  }))
  throw new Fault('invalid_request', { fields })
}

function item(row: ResearchKeyword): ResearchItem {
  return {
    phrase: row.phrase,
    volume: row.volume,
    aiRequests: row.aiRequests ?? null,
    aiRequestsReason: row.aiRequestsReason ?? (row.aiRequests ? null : 'unknown'),
    citations: row.citations ?? [],
    change: row.change,
    difficulty: row.difficulty,
    cpc: row.cpc,
    intent: row.intent,
    ...metricDetails(row),
    opportunity: row.opportunity,
    position: row.position?.position ?? null,
    topic: row.topic?.name ?? null,
    question: row.question,
    sources: row.sources,
    models: row.models.map(({ model }) => model),
    saved: row.saved,
    competition: row.competition,
    url: row.position?.url ?? null,
    measuredAt: day(row.measuredAt),
    localVolume: row.local?.volume ?? null,
  }
}
const row = (run: RunListItem | RunSummary) => ({
  id: run.id,
  run: run.number,
  name: run.name,
  note: run.note,
  seeds: run.seeds,
  market: run.market,
  language: run.language,
  state: run.state,
  keep: run.pinned,
  keywords: run.candidates,
  hidden: run.hidden,
  withVolume: run.withVolume,
  createdAt: instant(run.createdAt),
  updatedAt: instant(run.updatedAt),
})
function described(run: RunSummary): { data: ResearchSummary; asOf: number; link: string } {
  const sources = run.sources.map(({ source, state, found, issue, omitted }) => ({
    source,
    state,
    found,
    issue,
    ...(omitted !== undefined && { omitted }),
  }))
  return {
    data: { ...row(run), sources, ...(run.rejected && { rejected: run.rejected }) },
    asOf: run.updatedAt,
    link: page(run.number),
  }
}

export const start = capability({
  id: 'research.start',
  right: 'run',
  additive: true,
  idempotent: true,
  title: { de: 'Keyword-Recherche starten', en: 'Start a keyword research' },
  text: {
    de: 'Sammelt zu bis zu 20 Begriffen Vorschläge, Fragen, eigene Suchanfragen und passende Seiten. Kostenlos. Die Vorschläge kommen in den nächsten Minuten dazu.',
    en: 'Collects suggestions, questions, own search queries and matching pages for up to 20 phrases. Free. The suggestions arrive within the next minutes.',
  },
  input: StartResearch,
  supplied: 'keywordDiscovery',
  output: ResearchSummary,
  rest: { method: 'POST', path: '/research-runs', status: 202 },
  untrusted: ['name', 'note', 'seeds'],
  example: { seeds: ['hochbeet bauen'], market: 'DE', language: 'de' },
  async run({ db, actor, site }, { name, ...request }) {
    const service = researchOf(db)
    const run = await service.create(actor, site.id, request)
    // An identical request a moment ago keeps the name it already has.
    if (name === undefined || run.name !== null) return described(run)
    return described(await service.update(actor, site.id, run.number, { name }))
  },
})
export const extend = capability({
  id: 'research.extend',
  right: 'run',
  additive: true,
  idempotent: true,
  title: { de: 'Recherche erweitern', en: 'Extend a research' },
  text: {
    de: 'Sucht in einer vorhandenen Recherche mit weiteren Begriffen. Kostenlos.',
    en: 'Searches with more phrases inside an existing research. Free.',
  },
  input: AddSeeds,
  output: ResearchSummary,
  rest: { method: 'POST', path: '/research-runs/{run}/seeds', status: 202 },
  untrusted: ['name', 'note', 'seeds'],
  example: { run: sample.run, seeds: ['gartenhaus streichen'] },
  run: async ({ db, actor, site }, { run, ...request }) =>
    described(await researchOf(db).extend(actor, site.id, run, request)),
})

export const runs = capability({
  id: 'research.list',
  right: 'read',
  paged: true,
  brief: ['run', 'name', 'seeds', 'market', 'language', 'state', 'keywords', 'createdAt'],
  title: { de: 'Recherchen auflisten', en: 'List researches' },
  text: {
    de: 'Die Recherchen der Website mit Nummer, Begriffen, Umfang und Kosten.',
    en: 'The researches of the website with number, seeds, size and cost.',
  },
  input: ListResearch,
  supplied: 'keywordDiscovery',
  output: ResearchRows,
  rest: { method: 'GET', path: '/research-runs' },
  untrusted: ['items.name', 'items.note', 'items.seeds'],
  example: {},
  async run({ db, actor, site, page: wanted, as }, { search }) {
    const payer = as('research', 'buy')
    const { items, total, next } = await pages(
      wanted,
      100,
      async (page, pageSize) => {
        const found = await researchOf(db).list(actor, site.id, {
          page,
          pageSize,
          ...(search && { text: search }),
        })
        return { items: found.runs, total: found.total }
      },
      5,
      1000,
    )
    return {
      data: {
        items: items.map((run) => ({ ...row(run), spentCents: payer ? run.spentCents : null })),
      },
      total,
      next,
      asOf: Math.max(0, ...items.map((run) => run.updatedAt)) || null,
      source: 'mixed',
      link: list,
    }
  },
})
export const summary = capability({
  id: 'research.get',
  right: 'read',
  title: { de: 'Recherche ansehen', en: 'Read a research' },
  text: {
    de: 'Stand, Umfang und Quellen einer Recherche. collecting heißt: Es kommen noch Vorschläge dazu.',
    en: 'State, size and sources of one research. collecting means that suggestions still come in.',
  },
  input: RunOnly,
  supplied: 'keywordDiscovery',
  output: ResearchSummary,
  rest: { method: 'GET', path: '/research-runs/{run}' },
  untrusted: ['name', 'note', 'seeds'],
  example: { run: sample.run },
  run: async ({ db, actor, site }, { run }) => described(await researchOf(db).get(actor, site.id, run)),
})
export const keywords = capability({
  id: 'research.keywords',
  right: 'read',
  paged: true,
  brief: [
    'phrase',
    'topic',
    'volume',
    'aiRequests',
    'difficulty',
    'intent',
    'opportunity',
    'position',
    'saved',
  ],
  title: { de: 'Keywords einer Recherche', en: 'Keywords of a research' },
  text: {
    de: 'Die gefundenen Keywords mit Kennzahlen, Thema, eigener Position und Chance, nach Filter und Sortierung.',
    en: 'The keywords found with figures, topic, own place and opportunity, by filter and order.',
  },
  input: ResearchKeywordsInput,
  supplied: 'keywordDiscovery',
  output: ResearchItems,
  rest: { method: 'GET', path: '/research-runs/{run}/keywords' },
  untrusted: ['items.phrase', 'items.topic', 'items.url', 'items.models', 'items.variants'],
  example: { run: sample.run, filter: { wordsMin: 1 }, sort: '-opportunity' },
  async run({ db, actor, site, page: wanted }, { run, filter, sort }) {
    if (sort && needsPlace(sorted(sort).by) && filter?.place === undefined)
      throw wrong('filter.place', 'required')
    const found = await researchKeywords(db, actor, site.id, {
      run,
      filter: candidates(filter),
      ...(sort && { sort }),
      ...span(wanted),
    })
    const { tabs, sources, intents } = found.counts
    const present = (counts: Record<string, number>) =>
      Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0))
    return {
      data: {
        counts: {
          excluded: found.counts.excluded,
          questions: tabs.questions,
          unsaved: tabs.new,
          sources: present(sources),
          intents: present(intents),
        },
        ...(found.groups && { groups: found.groups }),
        items: found.rows.map((row) => ({
          ...item(row),
          ...(row.variants && { group: row.group, variants: row.variants.map(item) }),
        })),
      },
      total: found.total,
      next: following(found.next),
      asOf: found.asOf,
      source: 'mixed',
      coverage: found.coverage,
      missing: missing(found.missing),
      link: page(run),
    }
  },
})
export const keyword = capability({
  id: 'research.keyword',
  right: 'read',
  title: { de: 'Ein Keyword der Recherche', en: 'One keyword of a research' },
  text: {
    de: 'Ein gefundenes Keyword mit Suchvolumen je Monat, Herkunft, eigenen Plätzen, verwandten Keywords und Fragen.',
    en: 'One keyword found with search volume per month, origin, own places, related keywords and questions.',
  },
  input: PhraseInput,
  supplied: 'keywordDiscovery',
  output: ResearchDetail,
  rest: { method: 'GET', path: '/research-runs/{run}/keywords/{phrase}' },
  untrusted: [
    'keyword.phrase',
    'keyword.topic',
    'keyword.url',
    'keyword.models',
    'origins',
    'related.phrase',
    'questions.phrase',
  ],
  example: { run: sample.run, phrase: sample.phrase },
  async run({ db, actor, site }, { run, phrase }) {
    const key = foldPhrase(phrase)
    const named = await researchKeywords(db, actor, site.id, {
      run,
      filter: { tab: 'all', exact: phrase },
      limit: 5,
    })
    const found = named.rows.find((entry) => entry.key === key)
    if (!found) throw new Fault('not_found')
    const { candidate, history, related, questions } = await researchOf(db).detail(actor, site.id, run, {
      key,
    })
    const near = (rows: typeof related) =>
      rows.map(({ phrase, volume, opportunity }) => ({ phrase, volume, opportunity }))
    const reasons = missing(named.missing).filter(
      ({ fields }) => !fields.includes('items.volume') || found.volume === null,
    )
    return {
      data: {
        keyword: { ...item(found), level: found.level, hidden: found.hidden === true },
        trend: candidate.metrics?.trend ?? [],
        origins: candidate.provenance.map(({ source, seed, prompt, domain, position, page }) => ({
          source,
          seed: seed ?? null,
          prompt: prompt ?? null,
          domain: domain ?? null,
          ...(source === 'competitor' && position != null && { position }),
          ...(source === 'competitor' && page && { page }),
        })),
        positions: history.map(({ at, position }) => ({ measuredAt: instant(at), position })),
        related: near(related),
        questions: near(questions),
      },
      asOf: found.measuredAt ?? named.asOf,
      source: 'mixed',
      missing: reasons.map(({ fields, reason }) => ({
        fields: fields.map((name) => name.replace(/^items\./, 'keyword.')),
        reason,
      })),
      link: page(run),
    }
  },
})
export const topics = capability({
  id: 'research.topics',
  right: 'read',
  paged: true,
  title: { de: 'Themen einer Recherche', en: 'Topics of a research' },
  text: {
    de: 'Fasst die Keywords zu Themen zusammen, mit Suchvolumen, Schwierigkeit, Chance, nächstem Schritt und Beispielen. Ein Thema passt meist auf eine Seite.',
    en: 'Groups the keywords into topics with search volume, difficulty, opportunity, next step and examples. One topic usually fits one page.',
  },
  input: TopicsInput,
  supplied: 'keywordDiscovery',
  output: ResearchTopicRows,
  rest: { method: 'GET', path: '/research-runs/{run}/topics' },
  untrusted: ['items.name', 'items.examples'],
  example: { run: sample.run },
  async run({ db, actor, site, page: wanted }, { run, sort }) {
    const found = await researchTopics(db, actor, site.id, {
      run,
      ...(sort && { sort }),
      ...span(wanted),
    })
    return {
      data: {
        unassigned: found.unassigned,
        items: found.rows.map(({ opportunity, own, ...topic }) => ({
          ...topic,
          own: own === true,
          opportunity: opportunity.score,
          next: opportunity.next,
        })),
      },
      total: found.total,
      next: following(found.next),
      asOf: found.asOf,
      source: 'mixed',
      coverage: found.coverage,
      missing: missing(found.missing, ResearchTopicRows.shape.items.element),
      link: page(run),
    }
  },
})
export const questions = capability({
  id: 'research.questions_by_word',
  right: 'read',
  paged: true,
  title: { de: 'Fragen einer Recherche', en: 'Questions of a research' },
  text: {
    de: 'Wie viele Fragen es je Fragewort gibt, mit Suchvolumen und Beispielen. Die Fragen selbst listet keywords mit filter.question.',
    en: 'How many questions there are per question word, with search volume and examples. keywords with filter.question lists the questions themselves.',
  },
  input: RunOnly,
  supplied: 'keywordDiscovery',
  output: QuestionRows,
  rest: { method: 'GET', path: '/research-runs/{run}/questions' },
  untrusted: ['items.examples'],
  example: { run: sample.run },
  async run({ db, actor, site, page: wanted }, { run }) {
    const found = await researchQuestions(db, actor, site.id, { run, ...span(wanted) })
    return {
      data: { items: found.rows },
      total: found.total,
      next: following(found.next),
      asOf: found.asOf,
      source: 'mixed',
      coverage: found.coverage,
      missing: missing(found.missing, QuestionRows.shape.items.element),
      link: page(run),
    }
  },
})
export const fanouts = capability({
  id: 'research.fanouts',
  right: 'read',
  paged: true,
  title: { de: 'Suchen der KI-Modelle', en: 'Searches of AI models' },
  text: {
    de: 'Welche Suchen KI-Modelle für ihre Antworten ausgeführt oder genannt haben, je Modell gezählt und mit den Fragen dahinter.',
    en: 'Which searches AI models ran or named for their answers, counted per model and with the questions behind them.',
  },
  input: FanoutsInput,
  output: FanoutRows,
  rest: { method: 'GET', path: '/research-runs/{run}/fanouts' },
  untrusted: ['models.model', 'items.phrase', 'items.models', 'items.prompts'],
  example: { run: sample.run },
  async run({ db, actor, site, page: wanted }, { run, origin, model }) {
    const found = await researchSubqueries(db, actor, site.id, {
      run,
      ...(origin && { origin }),
      ...(model && { model }),
      ...span(wanted),
    })
    return {
      data: {
        models: found.models,
        items: found.rows.map(({ query, origin, volume, models, seen, prompts }) => ({
          phrase: query,
          origin,
          volume,
          models,
          seen,
          prompts: prompts.slice(0, 3),
        })),
      },
      total: found.total,
      next: following(found.next),
      asOf: found.asOf,
      source: 'purchased',
      coverage: found.coverage,
      missing: missing(found.missing),
      link: page(run),
    }
  },
})
export const orders = capability({
  id: 'research.orders',
  right: 'read',
  title: { de: 'Käufe einer Recherche', en: 'Purchases of a research' },
  text: {
    de: 'Was für diese Recherche gekauft wurde, mit Stand, Ertrag und Kosten in Eurocent.',
    en: 'What was bought for this research, with state, yield and cost in euro cents.',
  },
  input: ResearchOrdersInput,
  output: ResearchOrders,
  untrusted: ['items.broaderSeed', 'receipt.lines.id'],
  rest: { method: 'GET', path: '/research-runs/{run}/orders' },
  example: { run: sample.run },
  async run({ db, actor, site, as }, { run, orderId }) {
    const payer = as('research', 'buy')
    if (orderId && !payer) throw new Fault('forbidden')
    const service = researchOf(db)
    const { orders } = await service.orders(actor, site.id, run)
    const selected = orderId && orders.find((order) => order.id === orderId)
    if (orderId && !selected) throw new Fault('not_found')
    const receipt = selected && payer && (await service.receipt(payer, site.id, run, selected.id))
    return {
      data: {
        ...(selected &&
          receipt && {
            receipt: {
              area: receipt.area,
              lines: receipt.items,
              acceptedAt: day(receipt.acceptedAt),
              heldUntil: day(selected.heldUntil),
            },
          }),
        items: (selected ? [selected] : orders).map(({ createdAt, finishedAt, ...order }) => ({
          id: order.id,
          kind: order.kind,
          ...(order.googleQuestions && { googleQuestions: true as const }),
          ...(order.broaderSeed && { broaderSeed: order.broaderSeed }),
          state: order.state,
          found: order.found,
          maximumCents: payer ? order.maximumCents : null,
          chargedCents: payer ? order.chargedCents : null,
          heldCents: payer ? order.heldCents : null,
          issue: order.issue,
          createdAt: instant(createdAt),
          finishedAt: day(finishedAt),
        })),
      },
      source: 'calculated',
      link: page(run),
    }
  },
})
export const compare = capability({
  id: 'research.compare',
  right: 'read',
  paged: true,
  title: { de: 'Zwei Recherchen vergleichen', en: 'Compare two researches' },
  text: {
    de: 'Welche Keywords neu, weggefallen oder in beiden Recherchen sind.',
    en: 'Which keywords are new, gone or in both researches.',
  },
  input: CompareInput,
  supplied: 'keywordDiscovery',
  output: ComparedRows,
  rest: { method: 'GET', path: '/research-runs/{run}/compare' },
  untrusted: ['items.phrase'],
  example: { run: sample.later, other: sample.run },
  async run({ db, actor, site, page: wanted }, { run, other, side }) {
    const found = await compareRuns(db, actor, site.id, {
      run,
      other,
      ...(side && { side }),
      ...span(wanted),
    })
    return {
      data: {
        ...found.sides,
        items: found.rows.map(({ phrase, volume, difficulty, opportunity, saved }) => ({
          phrase,
          volume,
          difficulty,
          opportunity,
          saved,
        })),
      },
      total: found.total,
      next: following(found.next),
      asOf: found.asOf,
      source: 'mixed',
      coverage: found.coverage,
      missing: missing(found.missing, ComparedRows.shape.items.element),
      link: page(run),
    }
  },
})

export const save = capability({
  id: 'research.save',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Keywords aus der Recherche speichern', en: 'Save keywords of a research' },
  text: {
    de: 'Übernimmt gefundene Keywords mit ihren Kennzahlen in die Keyword-Datenbank, auf Wunsch in eine Liste. Kostenlos. Braucht auch das Recht, Keywords zu ändern. Rankings danach mit rankings_track beobachten.',
    en: 'Takes keywords with their figures into the keyword database, if wanted into a list. Free. It also needs the right to change keywords. To watch their rankings use rankings_track afterwards.',
  },
  input: SaveResearch,
  output: SavedResearch,
  rest: { method: 'POST', path: '/research-runs/{run}/keywords/bulk' },
  example: { run: sample.run, phrases: [sample.phrase], list: 'Gartenhaus' },
  async run({ db, as, site }, { run, phrases, filter, list = null }) {
    if (!phrases === !filter) throw wrong(filter ? 'filter' : 'phrases', 'custom')
    // What is saved belongs to the keyword database, so its right decides too.
    const actor = as('keywords', 'write')
    if (!actor) throw new Fault('forbidden')
    const { added, existing, skipped, reason, measured } = await researchOf(db).save(
      actor,
      site.id,
      run,
      {
        ...(phrases ? { keys: keysOf(phrases) } : { filter: candidates(filter) }),
        list,
        // Watching is paid by schedules. Only rankings_track changes it.
        tracked: false,
      },
    )
    return {
      data: { added, existing, skipped, reason, measured },
      asOf: Date.now(),
      source: 'mixed',
      link: addresses.sitePaths.keywords,
    }
  },
})
export const edit = capability({
  id: 'research.edit',
  right: 'write',
  idempotent: true,
  title: { de: 'Recherche ändern', en: 'Change a research' },
  text: {
    de: 'Ändert Name und Notiz oder behält die Recherche dauerhaft. Ohne keep verschwindet die älteste, sobald eine Website mehr als 100 hat.',
    en: 'Changes name and note or keeps the research for good. Without keep the oldest goes once a website has more than 100.',
  },
  input: EditResearch,
  output: ResearchSummary,
  rest: { method: 'PATCH', path: '/research-runs/{run}' },
  untrusted: ['name', 'note', 'seeds'],
  example: { run: sample.run, name: 'Gartenhaus', keep: true, note: 'Grundlage für die Ratgeber' },
  run: async ({ db, actor, site }, { run, name, keep, note }) =>
    described(
      await researchOf(db).update(actor, site.id, run, {
        ...(name !== undefined && { name }),
        ...(keep !== undefined && { pinned: keep }),
        ...(note !== undefined && { note }),
      }),
    ),
})
const remove = capability({
  id: 'research.delete',
  right: 'delete',
  title: { de: 'Recherche löschen', en: 'Delete a research' },
  text: {
    de: 'Legt eine Recherche mit ihren Funden in den Papierkorb. 30 Tage lang lässt sie sich zurückholen. Gespeicherte Keywords bleiben.',
    en: 'Moves a research with what it found to the trash. It can be restored for 30 days. Saved keywords stay.',
  },
  input: RunOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/research-runs/{run}' },
  untrusted: ['label'],
  example: { run: sample.spare },
  async run(call, { run }) {
    const { id } = await researchOf(call.db).get(call.actor, call.site.id, run)
    return { data: await toTrash(call, 'research.run', id), link: list }
  },
})
const restore = capability({
  id: 'research.restore',
  right: 'write',
  title: { de: 'Recherche zurückholen', en: 'Restore a research' },
  text: {
    de: 'Holt eine Recherche über ihre Nummer aus dem Papierkorb.',
    en: 'Brings a research back from the trash by its number.',
  },
  input: RunOnly,
  output: Restored,
  rest: { method: 'POST', path: '/research-runs/{run}/restore' },
  untrusted: ['label'],
  example: { run: sample.deleted },
  async run(call, { run }) {
    const id = await researchOf(call.db).deletedRun(call.actor, call.site.id, run)
    return { data: await fromTrash(call, 'research.run', id), link: page(run) }
  },
})
const file = capability({
  id: 'research.export',
  right: 'read',
  title: { de: 'Recherche als Datei', en: 'Research as a file' },
  text: {
    de: 'Schreibt die Keywords einer Recherche in eine Datei (CSV, Excel oder JSON) und nennt ihren Link.',
    en: 'Writes the keywords of a research into a file (CSV, Excel or JSON) and names its link.',
  },
  input: ExportResearch,
  output: FileReady,
  rest: { method: 'GET', path: '/research-runs/{run}/export' },
  example: { run: sample.run, format: 'csv' },
  run: async (call, { run, format, filter }) => ({
    data: await asFile(call, 'research.keywords', format, { run, ...candidates(filter) }),
    link: page(run),
  }),
})
export const trashAndFiles = [file, restore, remove]
