import type { Database, Principal } from '@crawlfoundry/database'
import {
  ActivityGroup,
  ActivityOverviewRequest,
  type ActivityDay,
  type Trigger,
} from '@crawlfoundry/contracts/activity'
import {
  SpendingJobsRequest,
  spendingExportSize,
  type SpendResult,
  type SpendTool,
  type SpendingJob,
} from '@crawlfoundry/contracts/spending-report'
import { columnOf, isoTime } from './action-exports.ts'
import { connectionWebsites } from './agent-context.ts'
import { cursorPages, exportSource, organizationOf, type ExportSource } from './exports.ts'
import { organizationReader } from './organizations.ts'

// Spending and activity of an organization as files, over the period asked for.

type Words = readonly [de: string, en: string]
const tools = {
  audit: ['Site Audit', 'Site audit'],
  metrics: ['Keyword-Kenndaten', 'Keyword metrics'],
  serp: ['Suchergebnisse', 'Search results'],
  tracking: ['Ranking-Messung', 'Ranking check'],
  domainSnapshot: ['Domain-Daten', 'Domain data'],
  marketLinks: ['Backlink-Daten', 'Backlink data'],
  visibility: ['KI-Abfrage', 'AI request'],
  discovery: ['Keyword-Ideen', 'Keyword ideas'],
  area: ['Lokale Rankings', 'Local rankings'],
  agent: ['Agenten', 'Agents'],
  chat: ['Website-Chat', 'Website chat'],
  companyBrief: ['Text über die Firma', 'Text about the company'],
  reviewAnswer: ['Antwort auf eine Rezension', 'Answer to a review'],
  websiteAnalysis: ['Auswertung der Website', 'Website analysis'],
  answerLab: ['KI-Such-Labor', 'AI search lab'],
  contentComparison: ['Content-Vergleich', 'Content comparison'],
  studyWording: ['Texte der Tiefenanalyse', 'Texts of the deep analysis'],
  localVolume: ['Suchvolumen je Ort', 'Search volume by place'],
  connect: ['Connect', 'Connect'],
} as const satisfies Record<SpendTool, Words>
const results = {
  running: ['Läuft', 'Running'],
  delivered: ['Geliefert', 'Delivered'],
  partial: ['Teilweise geliefert', 'Partly delivered'],
  none: ['Ohne Ergebnis', 'No result'],
  cancelled: ['Abgebrochen', 'Cancelled'],
  unclear: ['Unklar', 'Unclear'],
} as const satisfies Record<SpendResult, Words>
const starters = {
  person: ['Person', 'Person'],
  agent: ['Agent', 'Agent'],
  connection: ['Verbindung', 'Connection'],
  schedule: ['Zeitplan', 'Schedule'],
} as const satisfies Record<Trigger['by'], Words>

const job = columnOf<SpendingJob>()
const spendingColumns = [
  job('date', ['Datum', 'Date'], 'date', 14, (r) => r.date),
  job('tool', ['Werkzeug', 'Tool'], 'text', 24, (r) => r.tool, tools),
  job('website', ['Website', 'Website'], 'text', 30, (r) => r.domain),
  job('result', ['Ergebnis', 'Result'], 'text', 20, (r) => r.result, results),
  job('started_by', ['Auslöser', 'Started by'], 'text', 14, (r) => r.trigger?.by ?? null, starters),
  job('name', ['Name', 'Name'], 'text', 24, (r) => nameOf(r.trigger)),
  job('started_at', ['Beginn', 'Start'], 'date', 14, (r) => isoTime(r.startedAt)),
  job('ended_at', ['Ende', 'End'], 'date', 14, (r) => isoTime(r.endedAt)),
  job('cents', ['Guthaben in Cent', 'Balance in cents'], 'number', 18, (r) => r.cents),
  job('usd', ['Anbieter in USD', 'Provider in USD'], 'number', 18, (r) =>
    r.usd === null ? null : Number(r.usd),
  ),
]

type Entry = {
  at: number
  group: 'changes' | 'tasks' | 'jobs'
  event: string
  workspaceId: string | null
  website: string | null
  target: string | null
  before: string | null
  after: string | null
  trigger: Trigger
}
const groups = {
  changes: ['Änderung', 'Change'],
  tasks: ['Aufgabe', 'Task'],
  jobs: ['Auftrag', 'Job'],
} as const satisfies Record<Entry['group'], Words>
// A program learns no e-mail address that somebody entered as a name.
const named = <T extends { trigger: Trigger | null }>(actor: Principal, row: T): T =>
  actor.kind !== 'session' && row.trigger?.name?.includes('@')
    ? { ...row, trigger: { ...row.trigger, name: null } }
    : row
// A connection with the person whose access it uses.
const nameOf = (trigger: Trigger | null) =>
  trigger?.by === 'connection'
    ? [trigger.client, trigger.name].filter(Boolean).join(' · ')
    : (trigger?.name ?? null)
// Every entry of a day, the newest first. What a setting was before can name another
// client, so only people read it.
function entriesOf(actor: Principal, day: ActivityDay, domains: ReadonlyMap<string, string>): Entry[] {
  const place = (workspaceId: string | null) => ({
    workspaceId,
    website: workspaceId && (domains.get(workspaceId) ?? null),
  })
  const plain = { target: null, before: null, after: null }
  return [
    ...day.changes.map(({ at, action, target, before, after, trigger, workspaceId }) => ({
      ...{ at, group: 'changes' as const, trigger },
      // What a connection did is the name of the change, not whom it concerns.
      event: action === 'program' ? (target ?? action) : action,
      ...(actor.kind === 'session' && action !== 'program' ? { target, before, after } : plain),
      ...place(workspaceId),
    })),
    ...day.tasks.map(({ at, event, trigger, workspaceId }) => ({
      ...{ ...plain, at, group: 'tasks' as const, event, trigger },
      ...place(workspaceId),
    })),
    ...day.jobs.flatMap(({ kind, rows }) =>
      rows.map(({ at, status, trigger, workspaceId }) => ({
        ...{ ...plain, at, group: 'jobs' as const, event: kind, after: status, trigger },
        ...place(workspaceId),
      })),
    ),
  ]
    .map((row) => named(actor, row))
    .sort((a, b) => b.at - a.at)
}
const entry = columnOf<Entry>()
const activityColumns = [
  entry('at', ['Zeitpunkt', 'Time'], 'date', 14, (r) => isoTime(r.at)),
  entry('group', ['Art', 'Kind'], 'text', 14, (r) => r.group, groups),
  entry('event', ['Vorgang', 'Event'], 'text', 22, (r) => r.event),
  entry('website', ['Website', 'Website'], 'text', 30, (r) => r.website),
  entry('target', ['Betrifft', 'Concerns'], 'text', 30, (r) => r.target),
  entry('before', ['Vorher', 'Before'], 'text', 24, (r) => r.before),
  entry('after', ['Nachher', 'After'], 'text', 24, (r) => r.after),
  entry('started_by', ['Auslöser', 'Started by'], 'text', 14, (r) => r.trigger.by, starters),
  entry('name', ['Name', 'Name'], 'text', 24, (r) => nameOf(r.trigger)),
]

export function teamExports(db: Database): ExportSource[] {
  const organization = organizationReader(db)
  return [
    exportSource({
      kind: 'team.spending',
      level: 'organization',
      filter: SpendingJobsRequest.pick({
        zone: true,
        period: true,
        tool: true,
        site: true,
        result: true,
      }),
      open({ actor, owner, filter }) {
        // One moment for all pages, so that no row moves between them.
        const fixed = { ...filter, asOf: Date.now(), sort: 'time' as const, descending: true }
        return {
          file: 'spending',
          columns: spendingColumns,
          pages: cursorPages(async (cursor = '1') => {
            const page = Number(cursor)
            const { rows } = await organization.spendingJobs(actor, organizationOf(owner), {
              ...{ ...fixed, page, size: spendingExportSize },
            })
            return {
              items: rows.map((row) => named(actor, row)),
              nextCursor: rows.length < spendingExportSize ? null : String(page + 1),
            }
          }),
          json: (row: SpendingJob) => row,
        }
      },
    }),
    exportSource({
      kind: 'team.activity',
      level: 'organization',
      filter: ActivityOverviewRequest.extend({ group: ActivityGroup.optional() }),
      async open({ actor, owner, filter }) {
        const id = organizationOf(owner)
        const domains = new Map<string, string>(
          actor.kind === 'session'
            ? (await organization.view(actor, id)).sites.map((site) => [site.workspaceId, site.domain])
            : (await connectionWebsites(db, actor)).sites.map((site) => [site.id, site.domain]),
        )
        return {
          file: 'activity',
          columns: activityColumns,
          pages: cursorPages(async (before) => {
            const { days, remaining } = await organization.activityDays(actor, id, {
              ...{ ...filter, before, full: true },
            })
            return {
              items: days.flatMap((day) => entriesOf(actor, day, domains)),
              nextCursor: remaining ? (days.at(-1)?.date ?? null) : null,
            }
          }),
          json: (row: Entry) => row,
        }
      },
    }),
  ]
}
