import { z } from 'zod'
import { ResultSubject } from '@crawlfoundry/contracts/result-pages'
import { lookupSample } from '@crawlfoundry/contracts/agent/serp-lookups'
import { courseCsv } from '../result-pages.ts'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { sample as saved } from '@crawlfoundry/contracts/agent/keywords'
import {
  SerpChangesInput,
  SerpChangesView,
  SerpCourseInput,
  SerpCourseView,
  SerpHistoryInput,
  SerpHistoryView,
  SerpInput,
  SerpListInput,
  SerpRivals,
  SerpRivalsInput,
  SerpRows,
  SerpView,
} from '@crawlfoundry/contracts/agent/research'
import type { SerpType } from '@crawlfoundry/contracts/keywords'
import {
  addresses,
  agentContext,
  dataDays,
  Fault,
  findKeyword,
  serpChanges,
  serpCourse,
  serpHistory,
  serpPages,
  serpRivals,
  storedPage,
} from '../index.ts'
import { wrong } from './execute.ts'
import { chosen } from './keyword-filter.ts'
import { reasons, span, usualInterval } from './keyword-insights.ts'
import { nextPage, periodOf, reach, slice } from './paging.ts'
import { capability, type Call } from './registry.ts'

// Stored result pages of saved keywords. Nothing here asks a search engine.
const link = addresses.sitePaths.keywords
const time = (at: number | null) => (at === null ? null : instant(at))

// Nothing to show: the pages exist but stay in the app, are deleted by now or were never measured.
async function without({ db, actor, site }: Call, fields: string[], expired = false) {
  const withheld = await agentContext.withheldKeywordData(db, actor, site.id)
  if (withheld.includes('serp')) throw new Fault('not_shared')
  return [{ fields, reason: expired ? ('expired' as const) : ('not_measured' as const) }]
}

export const page = capability({
  id: 'research.serp',
  right: 'read',
  title: { de: 'Ergebnisseite eines Keywords', en: 'Result page of a keyword' },
  text: {
    de: 'Die gespeicherte Ergebnisseite eines Tages mit eigener Position, Bestandteilen, häufigen Fragen und verwandten Suchen.',
    en: 'The stored result page of one day with the own place, its parts, common questions and related searches.',
  },
  input: SerpInput,
  output: SerpView,
  rest: { method: 'GET', path: '/serps/{keywordId}' },
  untrusted: ['phrase', 'url', 'results.url', 'results.title', 'questions', 'related'],
  example: { keywordId: saved.measured },
  async run(call, { keywordId, day, results = 10 }) {
    const { db, actor, site } = call
    const id = await findKeyword(db, actor, site.id, keywordId)
    const found = await storedPage(db, actor, site.id, { id, ...(day && { day }) })
    const { phrase, position, url, depth, days } = found
    const organic = found.results.filter((entry) => entry.position !== null)
    return {
      data: {
        keywordId: id,
        phrase,
        measuredAt: time(found.asOf),
        position,
        url,
        depth,
        ...(found.unknown && { unknown: found.unknown }),
        types: found.types ?? [],
        results: organic.flatMap(({ position, url, host, title, own, cut }) =>
          position === null || position > results
            ? []
            : [{ position, url: cut ? null : url, host, title, own }],
        ),
        questions: found.questions,
        related: found.related,
        days: days.flatMap((entry) => (entry.page ? [entry.day] : [])).slice(0, 20),
      },
      asOf: found.asOf,
      source: found.source,
      missing:
        organic.length || found.unknown
          ? []
          : await without(call, ['results'], position !== null || depth !== null),
      link: addresses.sitePaths.keyword(phrase),
    }
  },
})
// A saved keyword, or any phrase with its place.
async function subjectOf(
  { db, actor, site }: Call,
  query: Pick<
    z.infer<typeof SerpCourseInput>,
    'keywordId' | 'phrase' | 'market' | 'language' | 'device' | 'location'
  >,
) {
  const { keywordId, phrase, market, language, device = 'desktop', location = '' } = query
  if (keywordId && phrase) throw wrong('phrase', 'unrecognized_keys')
  if (keywordId) return { id: await findKeyword(db, actor, site.id, keywordId) }
  if (!phrase || !market || !language)
    throw wrong(!phrase ? 'keywordId' : market ? 'language' : 'market', 'required')
  return { phrase, place: { market, language, device, location } }
}
export const exportCourse = capability({
  id: 'research.serp_course_export',
  right: 'read',
  paged: true,
  usual: 10,
  title: { de: 'Monatliche Positionen als CSV', en: 'Monthly positions as CSV' },
  text: {
    de: 'Lies den Verlauf als CSV. Die erste Zeile enthält die Monate.',
    en: 'Read the monthly positions as CSV. Join lines in order. The first line holds the months.',
  },
  input: z.strictObject({ subject: ResultSubject }),
  output: z.strictObject({ items: z.array(z.strictObject({ line: z.string() })) }),
  rest: { method: 'POST', path: '/serp-course/export' },
  untrusted: ['items.line'],
  example: {
    subject: {
      phrase: lookupSample.phrase,
      market: 'DE',
      language: 'de',
      device: 'desktop',
      location: null,
    },
  },
  async run({ db, actor, site, page }, { subject }) {
    const lines = await courseCsv(db, actor, site.id, subject)
    const { items, ...rest } = slice(
      page,
      lines.map((line) => ({ line })),
    )
    return { data: { items }, ...rest, source: 'mixed', link }
  },
})

export const course = capability({
  id: 'research.serp_course',
  right: 'read',
  title: { de: 'Platz jeder Website je Monat', en: 'Place of each website by month' },
  text: {
    de: 'Auf welchem Platz jede Website in den letzten Monaten unter den ersten zehn stand, die eigene zuerst. Für ein gespeichertes Keyword oder einen beliebigen Begriff mit Land und Sprache.',
    en: 'The place of each website among the first ten in the last months, the own one first. For a saved keyword or any phrase with market and language.',
  },
  input: SerpCourseInput,
  output: SerpCourseView,
  rest: { method: 'GET', path: '/serp-course' },
  untrusted: ['phrase'],
  example: { keywordId: saved.measured, months: 6 },
  async run(call, { months = 12, ...query }) {
    const { db, actor, site } = call
    const subject = await subjectOf(call, query)
    const found = await serpCourse(db, actor, site.id, { ...subject, months })
    const known = found.months.flatMap(({ at }) => at ?? [])
    return {
      data: {
        ...{ keywordId: found.id, phrase: found.phrase },
        months: found.months.map(({ month, at, archive, unknown }) => ({
          ...(unknown && { unknown }),
          ...{ month, measuredAt: time(at) },
          from: at === null ? null : archive ? ('archive' as const) : ('measured' as const),
        })),
        sites: found.sites,
      },
      asOf: known.length ? Math.max(...known) : null,
      source: 'mixed',
      coverage: { known: known.length, total: months },
      missing: known.length ? [] : await without(call, ['sites']),
      link: addresses.sitePaths.keyword(found.phrase),
    }
  },
})
export const history = capability({
  id: 'research.serp_history',
  right: 'read',
  paged: true,
  title: { de: 'Verlauf der Ergebnisseite', en: 'Course of the result page' },
  text: {
    de: 'Wie stabil die ersten zehn Domains im Zeitraum sind und welche je Tag, Woche oder Monat dazukamen oder verschwanden. Für ein gespeichertes Keyword oder einen beliebigen Begriff mit Land und Sprache.',
    en: 'How stable the first ten domains are in the period and which of them came or went per day, week or month. For a saved keyword or any phrase with market and language.',
  },
  input: SerpHistoryInput,
  output: SerpHistoryView,
  rest: { method: 'GET', path: '/serp-history' },
  untrusted: ['phrase'],
  example: { keywordId: saved.measured, period: '3m' },
  through: ({ db, actor, site }) => dataDays.lastMeasured(db, actor, site.id, 'positions'),
  async run(call, { keywordId, phrase, market, language, device, location, ...input }) {
    const { db, actor, site } = call
    const subject = await subjectOf(call, { keywordId, phrase, market, language, device, location })
    const chosenPeriod = periodOf(call, input, '6m', reach.open)
    const interval = chosenPeriod.interval ?? usualInterval(chosenPeriod.period)
    const found = await serpHistory(db, actor, site.id, {
      ...{ ...subject, ...chosenPeriod.period, interval },
    })
    const { offset, limit } = span(call.page)
    return {
      data: {
        keywordId: found.id,
        phrase: found.phrase,
        stability: found.stability,
        hosts: found.hosts.slice(0, 10),
        items: found.pages
          .slice(offset, offset + limit)
          .map(({ at, position, depth, archive, entered, left, unknown }) => ({
            ...(unknown && { unknown }),
            measuredAt: instant(at),
            from: archive ? ('archive' as const) : ('measured' as const),
            position,
            depth,
            entered,
            left,
          })),
      },
      total: found.pages.length,
      next: nextPage(call.page, found.pages.length),
      period: { ...chosenPeriod, interval },
      asOf: found.pages[0]?.at ?? null,
      source: 'mixed',
      missing: found.hosts.length ? [] : await without(call, ['hosts', 'items'], found.pages.length > 0),
      link: addresses.sitePaths.keyword(found.phrase),
    }
  },
})
export const changes = capability({
  id: 'research.serp_changes',
  right: 'read',
  paged: true,
  title: { de: 'Zwei Ergebnisseiten vergleichen', en: 'Compare two result pages' },
  text: {
    de: 'Welche Treffer zwischen zwei Messungen gestiegen, gefallen, neu oder verschwunden sind. Ohne Tage die letzten beiden.',
    en: 'Which results rose, fell, came or went between two measurements. Without days the last two.',
  },
  input: SerpChangesInput,
  output: SerpChangesView,
  rest: { method: 'GET', path: '/serps/changes' },
  untrusted: ['phrase', 'items.url'],
  example: { keywordId: saved.measured },
  async run(call, { keywordId, from, to }) {
    const { db, actor, site } = call
    const id = await findKeyword(db, actor, site.id, keywordId)
    const found = await serpChanges(db, actor, site.id, { id, from, to })
    const { offset, limit } = span(call.page)
    return {
      data: {
        keywordId: id,
        phrase: found.phrase,
        measuredAt: time(found.at),
        previousAt: time(found.previousAt),
        depth: found.depth,
        note: found.still
          ? 'No result changed its place between these two pages.' +
            (found.moved
              ? ` The last change before was between ${found.moved.from} and ${found.moved.to}, ask with these as from and to.`
              : '')
          : null,
        items: found.rows.slice(offset, offset + limit),
      },
      total: found.rows.length,
      next: nextPage(call.page, found.rows.length),
      asOf: found.at,
      source: 'mixed',
      missing: found.previousAt === null ? await without(call, ['items'], found.expired) : [],
      link: addresses.sitePaths.keyword(found.phrase),
    }
  },
})
export const competitors = capability({
  id: 'research.serp_competitors',
  right: 'read',
  paged: true,
  title: { de: 'Domains in den Ergebnissen', en: 'Domains in the results' },
  text: {
    de: 'Welche Domains bei einer Auswahl gespeicherter Keywords am häufigsten in den ersten zehn stehen.',
    en: 'Which domains stand most often among the first ten for a selection of saved keywords.',
  },
  input: SerpRivalsInput,
  output: SerpRivals,
  rest: { method: 'GET', path: '/serp-competitors' },
  untrusted: ['items.host'],
  example: { filter: { language: 'de' } },
  async run(call, { filter }) {
    const { db, actor, site } = call
    const found = await serpRivals(db, actor, site.id, { filter: chosen(filter), ...span(call.page) })
    return {
      data: {
        keywords: found.keywords,
        withPage: found.pages,
        items: found.rows.map(({ average, clicks, ...host }) => ({
          ...{ ...host, averagePosition: average, estimatedVisits: clicks },
        })),
      },
      total: found.total,
      next: nextPage(call.page, found.total),
      asOf: found.at,
      source: 'mixed',
      coverage: { known: found.pages, total: found.keywords },
      missing: found.pages
        ? await reasons(call, [], { metrics: ['items.estimatedVisits'] })
        : await without(call, ['items']),
      link,
    }
  },
})
export const pages = capability({
  id: 'research.serps',
  right: 'read',
  paged: true,
  title: { de: 'Gespeicherte Ergebnisseiten', en: 'Stored result pages' },
  text: {
    de: 'Die neueste gespeicherte Seite je Keyword mit eigenem Platz und Bestandteilen, zum Beispiel nur Seiten mit KI-Übersicht.',
    en: 'The newest stored page per keyword with the own place and its parts, for example only pages with an AI overview.',
  },
  input: SerpListInput,
  output: SerpRows,
  rest: { method: 'GET', path: '/serps' },
  untrusted: ['items.phrase', 'items.url'],
  example: { filter: { language: 'de' } },
  async run(call, { filter, type }) {
    const { db, actor, site } = call
    const found = await serpPages(db, actor, site.id, {
      filter: chosen(filter),
      type,
      ...span(call.page),
    })
    return {
      data: {
        items: found.rows.map(({ id, at, types, ...row }) => ({
          keywordId: id,
          measuredAt: instant(at),
          types: types as SerpType[],
          ...row,
        })),
      },
      total: found.total,
      next: nextPage(call.page, found.total),
      asOf: Math.max(0, ...found.rows.map(({ at }) => at)) || null,
      source: 'mixed',
      missing: found.total || type ? [] : await without(call, ['items']),
      link,
    }
  },
})
