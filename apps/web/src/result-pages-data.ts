import { useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import { z } from 'zod'
import type { Site } from '@crawlfoundry/contracts/access'
import { normalize } from '@crawlfoundry/contracts/keywords'
import {
  ComparisonTaskCreated,
  OwnPages,
  ResultComparison,
  ResultCourse,
  ResultOrder,
  ResultPage,
  ResultPages,
  ResultQuote,
  ResultsRemoved,
  ResultSubject,
  type ComparisonTask,
  type ConfirmResults,
  type ResultPagesQuery,
  type ResultWish,
} from '@crawlfoundry/contracts/result-pages'
import type { ResultPagesApi } from '@crawlfoundry/server/result-pages'
import { budgets, read } from './api-response.ts'
import { usePage, type Search } from './context.ts'
import type { Locale, Translate } from './messages.ts'
import { placeName } from './place-names.ts'

// Result pages of any phrase, also without a saved keyword (docs/public/mcp-serps.md).
// town: its German name, where the server knows one.
export type Subject = Omit<ResultSubject, 'phrase'> & { phrase: string; town?: string | null }

export function resultPagesApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { ...budgets, 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<ResultPagesApi>('/', { headers }).api.v1.workspaces[':workspaceId']['result-pages']
  const param = { workspaceId }
  const subjects = (list: Subject[]) => ({ subjects: list.map(plain) })
  return {
    list: (json: ResultPagesQuery, signal: AbortSignal) =>
      read(route.list.$post({ param, json }, { init: { signal } }), ResultPages),
    page: (subject: Subject, signal: AbortSignal) =>
      read(route.page.$post({ param, json: plain(subject) }, { init: { signal } }), ResultPage),
    course: (subject: Subject, signal: AbortSignal) =>
      read(route.course.$post({ param, json: plain(subject) }, { init: { signal } }), ResultCourse),
    comparison: (subject: Subject, signal: AbortSignal) =>
      read(
        route.comparison.$post({ param, json: plain(subject) }, { init: { signal } }),
        ResultComparison,
      ),
    compare: (subject: Subject, url: string | undefined, fresh: boolean) =>
      read(
        route.comparison.start.$post({
          param,
          json: { subject: plain(subject), ...(url && { url }), fresh },
        }),
        ResultComparison,
      ),
    comparisonTask: (subject: Subject, choice: Omit<ComparisonTask, 'subject'>) =>
      read(
        route.comparison.task.$post({ param, json: { subject: plain(subject), ...choice } }),
        ComparisonTaskCreated,
      ),
    ownPages: (search: string, signal: AbortSignal) =>
      read(route['own-pages'].$post({ param, json: { search } }, { init: { signal } }), OwnPages),
    file: (list: Subject[]) => blobOf(route.export.$post({ param, json: subjects(list) })),
    courseFile: (subject: Subject) => blobOf(route.course.export.$post({ param, json: plain(subject) })),
    remove: (list: Subject[]) =>
      read(route.remove.$post({ param, json: subjects(list) }), ResultsRemoved),
    restore: (entries: string[]) =>
      read(route.restore.$post({ param, json: { entries } }), ResultsRemoved),
    quote: (json: ResultWish, signal: AbortSignal) =>
      read(route.quotes.$post({ param, json }, { init: { signal } }), ResultQuote),
    // The offer is its own key: a repeated answer never buys twice.
    confirm: (json: ConfirmResults) =>
      read(
        route.orders.$post({ param, json }, { headers: { 'Idempotency-Key': json.id } }),
        ResultOrder,
      ),
    order: (orderId: string, signal: AbortSignal) =>
      read(
        route.orders[':orderId'].$get({ param: { ...param, orderId } }, { init: { signal } }),
        ResultOrder,
      ),
  }
}
const plain = ({ phrase, market, language, device, location }: Subject) =>
  ResultSubject.parse({ phrase, market, language, device, location })

// Every other answer than a file is a refusal, which read() turns into its error.
async function blobOf(pending: Promise<Response>) {
  const answer = await pending.catch(() => undefined)
  return answer?.ok ? await answer.blob() : read(pending, z.never())
}

export function useResultPages() {
  const { data, site } = usePage()
  const session = data.identity.session
  const { workspaceId, accessRevision } = site
  return useMemo(() => resultPagesApi(session, site), [session, workspaceId, accessRevision])
}
// Keys of the stored pages, so a purchase or a removal loads them again.
export const stored = 'result-pages'
export function useStoredChanged() {
  const queries = useQueryClient()
  return () => queries.invalidateQueries({ predicate: ({ queryKey }) => queryKey.includes(stored) })
}

export const sameSubject = (a: Subject, b: Subject) => subjectKey(a) === subjectKey(b)
export const subjectKey = ({ phrase, market, language, device, location }: Subject) =>
  JSON.stringify([normalize(phrase), market, language, device, location])
export const subjectSearch = (subject: Subject, view?: Search['rsView']): Search => ({
  term: subject.phrase,
  kwMarket: subject.market,
  kwLanguage: subject.language,
  kwDevice: subject.device,
  ...(subject.location && { kwLocation: subject.location }),
  ...(view && { rsView: view }),
})

// Phrases whose courses were opened together. They stay in this tab only, because a selection
// is never part of an address. asked: their price was already shown.
const opened = new Map<string, { subjects: Subject[]; asked: boolean }>()
export function useCourses() {
  const { data, site, go } = usePage()
  const key = data.identity.session + ' ' + site.workspaceId
  const { subjects = [], asked = true } = opened.get(key) ?? {}
  return {
    subjects,
    asked,
    ask: () => opened.set(key, { subjects, asked: true }),
    open: (chosen: Subject[]) => {
      const [first] = chosen
      if (!first) return
      opened.set(key, { subjects: chosen, asked: chosen.length < 2 })
      go('/ergebnisse', { site: site.workspaceId, ...subjectSearch(first, 'history') })
    },
  }
}

type Home = Pick<Subject, 'market' | 'language'>
// The page an address names. A phrase without a place means the newest one that is stored.
export function namedSubject(search: Search, rows: Subject[], home?: Home): Subject | undefined {
  const { term, kwMarket: market, kwLanguage: language, kwDevice: device, kwLocation } = search
  if (!term) return undefined
  const phrase = normalize(term)
  const known = rows.find(
    (row) =>
      normalize(row.phrase) === phrase &&
      (!market || row.market === market) &&
      (!language || row.language === language) &&
      (!device || row.device === device) &&
      (kwLocation ? row.location === kwLocation : !market || !row.location),
  )
  if (known) return known
  const place = { market: market ?? home?.market, language: language ?? home?.language }
  return place.market && place.language
    ? {
        ...{ phrase: term, market: place.market, language: place.language },
        ...{ device: device ?? 'desktop', location: kwLocation ?? null },
      }
    : undefined
}

// "Munich,Bavaria,Germany" is the name of the supplier. A person reads the town.
export const townOf = (location: string, labelDe: string | null, locale: Locale) =>
  placeName({ town: location.split(',')[0] ?? location, labelDe }, locale)
export const countryText = (market: Subject['market'], locale: Locale) =>
  new Intl.DisplayNames(locale, { type: 'region' }).of(market) ?? market
export function placeText(subject: Omit<Subject, 'phrase'>, locale: Locale, t: Translate) {
  const { market, location, device, town = null } = subject
  const place = location ? townOf(location, town, locale) : countryText(market, locale)
  return place + ', ' + t(device === 'mobile' ? 'kwMobile' : 'kwDesktop')
}

// The last twelve calendar months, the current one last.
export function lastMonths(count: number, now = Date.now()) {
  const today = new Date(now)
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - (count - 1 - i), 1))
      .toISOString()
      .slice(0, 7),
  )
}
export const monthText = (month: string, locale: Locale) =>
  new Date(month + '-01T00:00:00Z').toLocaleDateString(locale, {
    ...{ month: 'short', year: '2-digit', timeZone: 'UTC' },
  })
