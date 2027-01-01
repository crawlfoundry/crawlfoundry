import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { listScopes, taskWork, type Database } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { connectionDirectory } from './agent-context.ts'
import { moduleQuery } from './modules.ts'
import {
  ImpactQuery,
  ReviewEntry,
  TaskQuery,
  type TaskItem,
  type WorkImpact,
} from '@crawlfoundry/contracts/task-work'
import { workImpact } from './agent-impact.ts'
import {
  cursorPages,
  exportSource,
  siteOf,
  organizationOf,
  type ExportColumn,
  type ExportSource,
} from './exports.ts'
import { listTasks } from './task-work.ts'

// Tasks and what they brought as files. Every page checks the access itself.

type Words = readonly [de: string, en: string]
type Column<R> = ExportColumn<R>
// names holds what a person reads in Excel instead of a code.
export const columnOf =
  <R>() =>
  (
    key: string,
    [de, en]: Words,
    kind: Column<R>['kind'],
    width: number,
    value: Column<R>['value'],
    names?: Record<string, Words>,
  ): Column<R> => ({
    ...{ key, label: { de, en }, kind, width, value },
    ...(names && {
      shown: (row, locale) => {
        const code = value(row)
        return names[String(code)]?.[locale === 'de' ? 0 : 1] ?? code
      },
    }),
  })
export const isoTime = (at: number | null) => (at === null ? null : new Date(at).toISOString())
export const yesNo = { yes: ['Ja', 'Yes'], no: ['Nein', 'No'] } as const
export const flag = (value: boolean) => (value ? 'yes' : 'no')

const lanes = {
  review: ['Zu prüfen', 'For review'],
  planned: ['Geplant', 'Planned'],
  working: ['In Arbeit', 'In progress'],
  live: ['Auf dem Weg zur Website', 'On its way to the website'],
  done: ['Erledigt', 'Done'],
} as const satisfies Record<TaskItem['lane'], Words>
const priorities = {
  high: ['Hoch', 'High'],
  normal: ['Normal', 'Normal'],
  low: ['Niedrig', 'Low'],
} as const satisfies Record<TaskItem['priority'], Words>
const states = {
  measuring: ['Messung läuft', 'Measuring'],
  done: ['Gemessen', 'Measured'],
  not_measurable: ['Nicht messbar', 'Not measurable'],
  ended: ['Beendet', 'Ended'],
} as const satisfies Record<WorkImpact['items'][number]['state'], Words>

const task = columnOf<TaskItem>()
const taskColumns = [
  task('number', ['Nummer', 'Number'], 'number', 10, (r) => r.number),
  task('title', ['Aufgabe', 'Task'], 'text', 50, (r) => r.title),
  task('subject', ['Thema', 'Subject'], 'text', 40, (r) => r.subject),
  task('goal', ['Ziel', 'Goal'], 'text', 60, (r) => r.goal),
  task('pages', ['Seiten', 'Pages'], 'text', 50, (r) => r.pages.join(' ')),
  task('priority', ['Priorität', 'Priority'], 'text', 12, (r) => r.priority, priorities),
  task('lane', ['Spalte', 'Column'], 'text', 24, (r) => r.lane, lanes),
  task(
    'result_waiting',
    ['Ergebnis wartet', 'Result waiting'],
    'text',
    16,
    (r) => flag(r.resultWaiting),
    yesNo,
  ),
  task(
    'question_open',
    ['Frage offen', 'Question open'],
    'text',
    14,
    (r) => flag(r.questionOpen),
    yesNo,
  ),
  task('created_at', ['Angelegt', 'Created'], 'date', 14, (r) => isoTime(r.createdAt)),
  task('changed_at', ['Zuletzt geändert', 'Last changed'], 'date', 16, (r) => isoTime(r.changedAt)),
]
type Change = WorkImpact['items'][number]
const change = columnOf<Change>()
const impactColumns = [
  change('live_at', ['Live seit', 'Live since'], 'date', 14, (r) => isoTime(r.liveAt)),
  change('pages', ['Seiten', 'Pages'], 'text', 50, (r) => r.pages.join(' ')),
  change('state', ['Messung', 'Measurement'], 'text', 18, (r) => r.state, states),
  change(
    'clicks_before',
    ['Klicks vorher', 'Clicks before'],
    'number',
    14,
    (r) => r.before?.clicks ?? null,
  ),
  change(
    'clicks_after',
    ['Klicks nachher', 'Clicks after'],
    'number',
    14,
    (r) => r.after?.clicks ?? null,
  ),
  change(
    'impressions_before',
    ['Impressionen vorher', 'Impressions before'],
    'number',
    20,
    (r) => r.before?.impressions ?? null,
  ),
  change(
    'impressions_after',
    ['Impressionen nachher', 'Impressions after'],
    'number',
    20,
    (r) => r.after?.impressions ?? null,
  ),
  change(
    'position_before',
    ['Position vorher', 'Position before'],
    'number',
    16,
    (r) => r.before?.position ?? null,
  ),
  change(
    'position_after',
    ['Position nachher', 'Position after'],
    'number',
    16,
    (r) => r.after?.position ?? null,
  ),
  change('cost_cents', ['Kosten in Cent', 'Cost in cents'], 'number', 14, (r) => r.chargedCents),
]

type ReviewRow = z.infer<typeof ReviewEntry> & { website: string }
const decision = columnOf<ReviewRow>()
const reviewColumns = [
  decision('website', ['Website', 'Website'], 'text', 32, (r) => r.website),
  decision('ref', ['Vorschlag', 'Suggestion'], 'text', 64, (r) => r.ref ?? null),
  decision('number', ['Aufgabe', 'Task'], 'number', 12, (r) => r.number ?? null),
  decision('action', ['Schritt', 'Action'], 'text', 20, (r) => r.action ?? null),
  decision('reason', ['Grund', 'Reason'], 'text', 20, (r) => r.reason),
  decision('actor', ['Entschieden von', 'Decided by'], 'text', 36, (r) => r.actor ?? null),
  decision('at', ['Zeitpunkt', 'Time'], 'text', 25, (r) => isoTime(r.at)),
  decision('until', ['Bis', 'Until'], 'text', 25, (r) => isoTime(r.until ?? null)),
]
const paging = { limit: true, cursor: true } as const
export const actionExports = (db: Database): ExportSource[] => [
  exportSource({
    kind: 'actions.suggestions',
    level: 'organization',
    filter: z.strictObject({ sites: z.array(WorkspaceId).min(1).max(500).optional() }),
    async open({ owner, actor, filter }) {
      const org = organizationOf(owner)
      const sites =
        actor.kind === 'session'
          ? await db.read(actor, async (tx) =>
              (await listScopes(tx)).filter((s) => s.org === org).map((s) => s.site),
            )
          : (await connectionDirectory(db, actor)).sites.map((s) => WorkspaceId.parse(s.id))
      const wanted = new Set(filter.sites ?? sites)
      if ([...wanted].some((id) => !sites.includes(id))) throw new Fault('not_found')
      async function* pages() {
        for (const id of wanted) {
          for (let start = 0; ; start += 500) {
            const rows = await moduleQuery(
              'agents',
              db,
              actor,
              id,
              z.array(ReviewEntry.extend({ website: z.string() })),
              async (tx, s) => {
                if (s.org !== org) throw new Fault('not_found')
                return (await taskWork.reviewExport(tx, s, start)).map((r) => ({
                  ...r,
                  website: s.domain,
                }))
              },
            )
            yield rows
            if (rows.length < 500) break
          }
        }
      }
      return { file: 'suggestions', columns: reviewColumns, pages: pages() }
    },
  }),
  exportSource({
    kind: 'actions.tasks',
    filter: TaskQuery.omit(paging),
    open: ({ actor, owner, filter }) => ({
      file: 'tasks',
      columns: taskColumns,
      pages: cursorPages((cursor) =>
        listTasks(db, actor, siteOf(owner), { ...filter, cursor, limit: 500 }),
      ),
      json: (row: TaskItem) => row,
    }),
  }),
  exportSource({
    kind: 'actions.impact',
    filter: ImpactQuery.omit(paging),
    open: ({ actor, owner, filter }) => ({
      file: 'impact',
      columns: impactColumns,
      pages: cursorPages((cursor) =>
        workImpact(db, actor, siteOf(owner), { ...filter, cursor, limit: 200 }),
      ),
      json: (row: Change) => row,
    }),
  }),
]
