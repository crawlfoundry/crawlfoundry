import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { StatedEvidence } from '@crawlfoundry/contracts/agents'
import { AuditId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  speedBatch,
  speedChange,
  speedCourse,
  speedDays,
  SpeedPage,
  SpeedPageFilter,
  speedSpan,
  speedState,
  SpeedTasksInput,
  speedValue,
  type SpeedDevice,
  type SpeedPages,
  type SpeedPageShow,
  type SpeedPageSort,
  type SpeedTasks,
} from '@crawlfoundry/contracts/chrome-speed'
import type { CreateTask } from '@crawlfoundry/contracts/task-work'
import { coreMetrics } from '@crawlfoundry/contracts/vitals'
import {
  auditPerformance,
  auditQueries,
  chromeSpeed as stored,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { workspaceQuery } from './access.ts'
import { performanceRows } from './audit-performance.ts'
import { trafficOf } from './audit-traffic.ts'
import { siteMarket } from './market-access.ts'
import { moduleCommand } from './modules.ts'
import { ownAddress } from './own-address.ts'
import { pathKey } from './search-reader.ts'
import { openTask } from './task-work.ts'

// The pages of a website beside what Chrome users wait on them, what the lab measured and how
// often people come from Google. The clicks belong to another area, so `reader` names who may
// read them.
const Known = z.strictObject({
  domain: z.string(),
  mayRun: z.boolean(),
  audit: z.strictObject({ auditId: AuditId, checkedAt: z.int().positive() }).nullable(),
  pages: z.array(SpeedPage),
})
const core = (page: Pick<SpeedPage, 'metrics'>) => coreMetrics.map((metric) => speedValue(page, metric))
const isSlow = (page: SpeedPage) =>
  page.state === 'measured' && core(page).some((value) => value && value.rating !== 'good')
const shows = {
  slow: isSlow,
  few: (page: SpeedPage) => page.state === 'too_few_visits',
  unread: (page: SpeedPage) => page.state !== 'measured' && page.state !== 'too_few_visits',
}

export async function knownPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  device: SpeedDevice,
  { ready, reader }: { ready: boolean; reader: Principal | undefined },
) {
  const traffic = await trafficOf(db, reader, site)
  const found = await workspaceQuery(db, actor, site, Known, async (tx, s) => {
    const { mayRun, rows } = await stored.pages(tx, s, device, speedSpan)
    const [run] = await auditQueries.runIndex(tx, s)
    const loaded = run?.available ? await auditPerformance.rows(tx, s, run.summary.auditId) : undefined
    const pages = new Map<string, SpeedPage>()
    function add(path: string, more: Partial<SpeedPage> = {}) {
      const key = pathKey(path)
      const known = pages.get(key) ?? {
        ...{ path, urlId: null, state: speedState(ready, undefined), checkedAt: null },
        ...{ from: null, to: null, metrics: {}, course: [], change: null, clicks: null, lab: null },
      }
      pages.set(key, { ...known, ...more })
    }
    // An address that only redirects or fails has no visitors who wait for it.
    for (const row of loaded ? performanceRows(loaded, device === 'desktop') : []) {
      const { path, urlId, status, lab } = row
      if (status !== 200) continue
      const values = lab?.state === 'measured' ? lab : null
      add(path, { urlId, lab: values && { score: values.score, lcp: values.lcp, cls: values.cls } })
    }
    for (const { path } of traffic.pages) add(path)
    for (const { path, checkedAt, reason, newest, course } of rows) {
      const weeks = newest ? [newest] : []
      const state = speedState(ready, { device, origin: null, checkedAt, reason, weeks })
      if (state !== 'measured' || !newest) {
        add(path, { state, checkedAt })
        continue
      }
      const values = course.map(({ to, lcp }): [string, number | null] => [to, lcp])
      const line = speedCourse(speedDays(values.map(([to]) => to)), values)
      const { from, to, metrics } = newest
      add(path, { state, checkedAt, from, to, metrics, course: line, change: speedChange(line) })
    }
    return {
      domain: s.domain,
      mayRun,
      audit: loaded && run ? { auditId: run.summary.auditId, checkedAt: run.summary.checkedAt } : null,
      pages: [...pages.values()].map((page) => ({ ...page, clicks: traffic.of(page.path).clicks })),
    }
  })
  return { ...found, clicks: 'period' in traffic.basis ? traffic.basis.period : null }
}

const readable = (path: string) => {
  try {
    return decodeURIComponent(path).toLowerCase()
  } catch {
    return path.toLowerCase()
  }
}
const sorters: Record<SpeedPageSort, (page: SpeedPage) => string | number | null> = {
  path: ({ path }) => path,
  lcp: ({ metrics }) => metrics.lcp?.[0] ?? null,
  inp: ({ metrics }) => metrics.inp?.[0] ?? null,
  cls: ({ metrics }) => metrics.cls?.[0] ?? null,
  change: ({ change }) => change,
  clicks: ({ clicks }) => clicks,
}
// The rows of the table. A page without a value comes last, whichever way it is sorted.
export function chosenPages(all: SpeedPage[], raw: SpeedPageFilter) {
  const { find, show, sort, dir } = SpeedPageFilter.parse(raw)
  const text = find ? readable(find) : ''
  const within = text ? all.filter(({ path }) => readable(path).includes(text)) : all
  const count = (wanted: SpeedPageShow) => within.filter(shows[wanted]).length
  const counts: SpeedPages['counts'] = {
    ...{ all: within.length, slow: count('slow'), few: count('few'), unread: count('unread') },
  }
  const value = sorters[sort]
  const sign = dir === 'desc' ? -1 : 1
  const rows = (show ? within.filter(shows[show]) : within).toSorted((a, b) => {
    const [x, y] = [value(a), value(b)]
    if (x === y) return a.path < b.path ? -1 : 1
    if (x === null || y === null) return x === null ? 1 : -1
    return x < y ? -sign : sign
  })
  return { rows, counts }
}
// What to read next: the pages most people come to from Google.
export const nextPages = (all: SpeedPage[]) =>
  chosenPages(all, { show: 'unread', sort: 'clicks' })
    .rows.slice(0, speedBatch)
    .map(({ path }) => path)

const names = {
  lcp: ['Hauptinhalt sichtbar nach (LCP)', 'Main content visible after (LCP)'],
  inp: ['Reaktion auf Eingaben (INP)', 'Reaction to input (INP)'],
  cls: ['Verschiebung des Layouts (CLS)', 'Shift of the layout (CLS)'],
} as const
const short = (path: string) => (path.length > 200 ? path.slice(0, 199) + '…' : path)
// reader reads loading times, writer opens tasks. For a person in the app both are the same.
export async function speedTasks(
  db: Database,
  { reader, writer }: { reader: Principal; writer: Principal },
  site: WorkspaceId,
  raw: SpeedTasksInput,
): Promise<Omit<SpeedTasks, 'workspaceId'>> {
  const { device, pages: wanted } = SpeedTasksInput.parse(raw)
  const language = (await siteMarket(db, reader, site)).language === 'de' ? 'de' : 'en'
  const say = (de: string, en: string) => (language === 'de' ? de : en)
  const figure = (value: number, digits: number) =>
    value.toLocaleString(language, { maximumFractionDigits: digits })
  const shown = {
    lcp: (value: number) => figure(value / 1000, 1) + ' s',
    inp: (value: number) => figure(value, 0) + ' ms',
    cls: (value: number) => figure(value, 2),
  }
  const found = await knownPages(db, reader, site, device, { ready: true, reader })
  const chosen = new Set(wanted.map((page) => pathKey(ownAddress(found.domain, page, 'pages').path)))
  const slow = found.pages.filter((page) => chosen.has(pathKey(page.path)) && isSlow(page))
  const planned = slow.map((page): CreateTask => {
    const { path, clicks, lab, from, to } = page
    const key = pathKey(path) || '/'
    const stated: StatedEvidence[] = coreMetrics.flatMap((metric) => {
      const value = speedValue(page, metric)
      const label = names[metric][language === 'de' ? 0 : 1]
      return value ? [{ label, value: shown[metric](value.p75) }] : []
    })
    return {
      from: 'free',
      priority: core(page).some((value) => value?.rating === 'poor') ? 'high' : 'normal',
      task: {
        // One page is one task, whatever its values are today.
        subject: 'speed:' + (key.length > 180 ? createHash('sha256').update(key).digest('hex') : key),
        goal: say('Seite schneller machen: ', 'Make the page faster: ') + short(path),
        rationale: say(
          'Mindestens jeder vierte Besuch mit Chrome wartet hier länger, als Google empfiehlt. Schnelle Seiten verlieren weniger Besucher, und Google berücksichtigt die Ladezeit.',
          'At least one in four visits with Chrome waits longer here than Google recommends. Fast pages lose fewer visitors, and Google takes loading times into account.',
        ),
        pages: ['https://' + found.domain + path],
        measuredAt: to ? Date.parse(to) : undefined,
        evidence: [
          ...stated,
          ...(lab?.lcp == null
            ? []
            : [{ label: say('LCP im Labor', 'LCP in the lab'), value: shown.lcp(lab.lcp) }]),
          ...(clicks === null
            ? []
            : [{ label: say('Klicks von Google', 'Clicks from Google'), value: clicks }]),
          { label: say('Zeitraum', 'Period'), value: `${from} – ${to}` },
        ],
      },
    }
  })
  const opened = await moduleCommand('agents', db, writer, site, async (tx, s) => {
    let created = 0
    for (const task of planned) if ((await openTask(tx, s, task)).status === 'created') created++
    return created
  })
  return { created: opened, known: planned.length - opened, skipped: chosen.size - planned.length }
}
