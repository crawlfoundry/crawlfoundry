import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Measure } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import type {
  ComparisonReading,
  ComparisonTask,
  OwnPages,
  ResultComparison,
  ResultSubject,
  StartComparison,
} from '@crawlfoundry/contracts/result-pages'
import type { CreateTask } from '@crawlfoundry/contracts/task-work'
import {
  serpBenchmarks as benchmarks,
  serpLookups as store,
  StorageError,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { contentPages } from './content.ts'
import { Fault } from './fault.ts'
import { moduleQuery } from './modules.ts'
import { newestPage, subjectOf, townOf } from './result-pages.ts'
import { compareResults, domainAuthorities, serpBenchmark, startBenchmark } from './serp-benchmarks.ts'
import { createTask } from './task-work.ts'

// The own page beside the first ten results, for a person in the app. Reading the pages and
// comparing them is the work of serp-benchmarks.ts, as for programs.

const own = <T>() => z.custom<T>()
// What another module knows helps, but nobody needs it to compare.
const without =
  <T>(nothing: T) =>
  (error: unknown) => {
    if ((error instanceof Fault || error instanceof StorageError) && error.code === 'forbidden')
      return nothing
    throw error
  }

type Compared = ReturnType<typeof compareResults>
const reading = ({
  own,
  others,
  compared,
  measures,
  topics,
  coverage,
}: Compared): ComparisonReading => ({
  ...{ compared, measures, topics, coverage },
  missing: [own, ...others].map((row) => row?.missingTopics ?? null),
})
const shown = ({ page, figures }: Compared['others'][number]) => {
  const { position, url, host, state, reason, facts } = page
  return {
    ...{ position, url, host, state, reason, title: facts?.title ?? null },
    ...{ kind: facts?.kind ?? null, sign: facts?.sign ?? null, ...figures },
    outline: facts?.outline ?? [],
  }
}
// What a person sees of the pages: every value, and what is usual with and without other kinds.
export function comparedPages(
  pages: Parameters<typeof compareResults>[0],
  authority: Map<string, number>,
) {
  const [usual, all] = [compareResults(pages, authority), compareResults(pages, authority, 'all')]
  // The app compares an own page only, and shows no comparison without one.
  if (!all.own) throw new Error('A comparison has no own page')
  return {
    ...{ own: shown(all.own), pages: all.others.map(shown), all: reading(all) },
    same: usual.basis === 'same_kind' ? reading(usual) : null,
    reason: usual.basisReason,
  }
}
async function compared(db: Database, actor: Principal, site: WorkspaceId, id: string) {
  const row = await serpBenchmark(db, actor, site, id)
  const { known } = await domainAuthorities(
    db,
    actor,
    site,
    row.pages.map(({ host }) => host),
  ).catch(without({ known: new Map<string, number>() }))
  return { row, view: comparedPages(row.pages, known) }
}

export async function resultComparison(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ResultSubject,
): Promise<ResultComparison> {
  const subject = subjectOf(input)
  type Found = Omit<ResultComparison, 'comparison'> & { id: string | undefined }
  const { id, ...found } = await moduleQuery(
    'keywords',
    db,
    actor,
    site,
    own<Found>(),
    async (tx, s) => {
      const keyword = await store.savedAs(tx, s, subject)
      const page = await newestPage(tx, s, subject, keyword)
      return {
        ...{ workspaceId: site, subject: input, town: await townOf(tx, input) },
        source:
          page && !page.expired
            ? {
                measuredAt: page.at,
                ...(!page.hits.length && { empty: true as const }),
                url: page.hits.find((hit) => hit.own)?.url ?? null,
                position: page.position,
              }
            : null,
        id: await benchmarks.newest(tx, s, subject, keyword ?? null),
      }
    },
  )
  if (!id) return { ...found, comparison: null }
  const { row, view } = await compared(db, actor, site, id)
  const { state, position, measuredAt, startedAt, finishedAt, done, total } = row
  return {
    ...found,
    comparison: {
      ...{ id, state, url: row.url!, position, measuredAt, startedAt, finishedAt, done, total },
      ...view,
    },
  }
}

// With the newest stored page of the phrase. Free, the own crawler reads the pages.
export async function startComparison(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { subject, url, fresh }: StartComparison,
) {
  const wanted = subjectOf(subject)
  type Source = { lookupId: string } | { keywordId: string } | null
  const source = await moduleQuery('keywords', db, actor, site, own<Source>(), async (tx, s) => {
    const keyword = await store.savedAs(tx, s, wanted)
    const page = await newestPage(tx, s, wanted, keyword)
    if (!page || page.expired) return null
    if (page.lookup) return { lookupId: page.lookup }
    return keyword ? { keywordId: keyword } : null
  })
  const started =
    source && (await startBenchmark(db, actor, site, { ...source, ...(url && { url }), fresh }))
  if (!started) throw new Fault('not_found')
  return resultComparison(db, actor, site, subject)
}

// Suggestions for the own page. An address nobody audited may still be typed.
export async function ownPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  search: string,
): Promise<OwnPages> {
  // Who may not read result pages gets no answer, not an empty one.
  await moduleQuery('keywords', db, actor, site, z.null(), () => Promise.resolve(null))
  const { items } = await contentPages(db, actor, site, {
    ...(search && { search }),
    ...{ sort: '-clicks', limit: 20 },
  }).catch(without({ items: [] }))
  return { workspaceId: site, pages: items.map(({ url, path, title }) => ({ url, path, title })) }
}

const names: Record<Measure, [string, string]> = {
  words: ['Wörter', 'Words'],
  headings: ['Überschriften', 'Headings'],
  internalLinks: ['Interne Links', 'Internal links'],
  externalLinks: ['Externe Links', 'External links'],
  authority: ['Autorität', 'Authority'],
}
// What the own page lacks, as a task. The same phrase and page are the same task.
export async function comparisonTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { subject, basis, locale }: ComparisonTask,
) {
  const { comparison } = await resultComparison(db, actor, site, subject)
  if (!comparison?.finishedAt) throw new Fault('not_found')
  const { same, all, url, position, finishedAt } = comparison
  const { measures, topics, compared } = (basis === 'same_kind' && same) || all
  const de = locale === 'de'
  const say = (german: string, english: string) => (de ? german : english)
  const number = (value: number) => Math.round(value).toLocaleString(locale)
  // Nobody writes authority into a page.
  const gaps = measures.filter(({ measure, gap }) => measure !== 'authority' && gap)
  const task: Extract<CreateTask, { from: 'free' }>['task'] = {
    goal: say(
      `Seite für „${subject.phrase}“ an die besten Treffer heranführen`,
      `Bring the page for “${subject.phrase}” up to the best results`,
    ),
    rationale: [
      position === null
        ? say('Die Seite steht nicht unter den Treffern.', 'The page is not among the results.')
        : say(`Die Seite steht auf Platz ${position}.`, `The page ranks ${position}.`),
      say(
        `Verglichen mit ${compared} Seiten der ersten zehn Treffer.`,
        `Compared with ${compared} pages of the first ten results.`,
      ),
    ].join(' '),
    pages: [url],
    evidence: [
      ...gaps.map(({ measure, own, median }) => ({
        label: names[measure][de ? 0 : 1],
        value: say(
          `${number(own ?? 0)}, üblich sind ${number(median ?? 0)}`,
          `${number(own ?? 0)}, usual are ${number(median ?? 0)}`,
        ),
      })),
      ...(topics.length
        ? [
            {
              label: say('Fehlende Wörter', 'Missing words'),
              value: listed(topics.map(({ word }) => word)),
            },
          ]
        : []),
    ],
    acceptance: [
      ...(topics.length
        ? [
            say(
              'Die fehlenden Wörter kommen dort vor, wo sie zum Thema der Seite passen.',
              'The missing words appear where they fit the topic of the page.',
            ),
          ]
        : []),
      say(
        'Ein neuer Vergleich zeigt weniger Lücken als dieser.',
        'A new comparison shows fewer gaps than this one.',
      ),
    ],
    measuredAt: finishedAt,
  }
  const created = await createTask(db, actor, site, { from: 'free', task })
  return { workspaceId: site, ...created }
}
// As many words as evidence holds, none cut.
function listed(words: string[]) {
  let text = ''
  for (const word of words) {
    const next = text ? text + ', ' + word : word
    if (next.length > 300) break
    text = next
  }
  return text
}
