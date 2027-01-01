import { ruleText } from '@crawlfoundry/contracts/audit-export'
import { previewOf } from '../suggestion-words.ts'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { previewed } from './purchases.ts'
import { reconcile } from '../repository.ts'
import { RepositoryResult } from '@crawlfoundry/contracts/repository'
import { AgentId, AgentRunId, impactDays } from '@crawlfoundry/contracts/agents'
import {
  ChangeList,
  ChangeListInput,
  ChangeReportAnswer,
  ChangeReportInput,
  ClaimList,
  ImpactAnswer,
  ImpactExportInput,
  ImpactInput,
  Project,
  ResultList,
  RunDetails,
  RunList,
  RunListInput,
  RunOnly,
  RunStopped,
  sample,
  StepList,
  StepListInput,
  SuggestionInput,
  SuggestionList,
  TaskBrief,
  TaskChange,
  TaskExportInput,
  TaskImpactAnswer,
  TaskList,
  TaskListInput,
  TaskOnly,
} from '@crawlfoundry/contracts/agent/actions'
import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import type { UnreportedChange } from '@crawlfoundry/contracts/index-ping'
import type { RepositoryPublications } from '@crawlfoundry/contracts/repository'
import { TaskPageInput, TaskPageMatches, type ImpactSum } from '@crawlfoundry/contracts/task-work'
import {
  addresses,
  auditSuggestions,
  changeReports,
  Fault,
  runService,
  unreportedChanges,
} from '../index.ts'
import { taskImpact, workImpact } from '../agent-impact.ts'
import { repositoryPublications } from '../repository.ts'
import { siteProject } from '../repository-change.ts'
import { siteLocale } from '../market-access.ts'
import {
  findAgentRuns,
  findTaskPages,
  listTasks,
  myClaims,
  readAgentRun,
  readTask,
  suggestionTitle,
  taskSuggestions,
} from '../task-work.ts'
import { review, archive, count } from './actions-review.ts'
import { contents, files } from './actions-files.ts'
import { changing, working } from './actions-work.ts'
import { agentTools } from './agents.ts'
import { asFile } from './items.ts'
import { nextPage, offset, ordered, periodOf, searching, slice } from './paging.ts'
import { area, capability, tool, type Call } from './registry.ts'
import {
  afterLive,
  briefFor,
  euro,
  factsOf,
  findingRef,
  gapsOf,
  historyOf,
  owner,
  resultOf,
  rowOf,
  runOf,
  stepsOf,
  taskLink,
  taskOf,
  time,
} from './task-rows.ts'

// Reading the Action Center. Working on tasks is in actions-work.ts.

const link = addresses.sitePaths.actions
const own = { taskId: sample.claimed }
const tasks = capability({
  id: 'actions.tasks',
  own: ['strategist'],
  right: 'read',
  paged: true,
  title: { de: 'Aufgaben auflisten', en: 'List tasks' },
  text: {
    de: 'Aufgaben der Website mit Stand, Priorität und Seiten.',
    en: 'Tasks of the website with status, priority and pages.',
  },
  input: TaskListInput,
  output: TaskList,
  rest: { method: 'GET', path: '/tasks' },
  untrusted: ['items.title', 'items.subject', 'items.pages'],
  example: { free: true, sort: '-priority' },
  async run({ db, actor, site, page }, { changedSince, agent, ...query }) {
    const { items, total } = await listTasks(db, actor, site.id, {
      ...searching(query, 'q'),
      ...(agent && { agent: AgentId.parse(agent) }),
      ...(changedSince && { updatedSince: Date.parse(changedSince) }),
      limit: page.limit,
      cursor: String(offset(page, 999_999)),
    })
    return {
      data: { items: items.map(rowOf) },
      total,
      next: nextPage(page, total),
      asOf: Math.max(0, ...items.map((item) => item.changedAt)),
      source: 'mixed',
      missing: gapsOf(items, ['title', 'pages']),
      link,
    }
  },
})
const pages = capability({
  id: 'actions.pages',
  right: 'read',
  title: { de: 'Passende Seiten finden', en: 'Find matching pages' },
  text: {
    de: 'Vergleicht die Wörter deiner Aufgabe mit den Seitenadressen der letzten Prüfung. Zeigt bis zu drei Treffer.',
    en: 'Matches words in your task against page paths from the latest audit. Returns up to three matches.',
  },
  input: TaskPageInput,
  output: TaskPageMatches,
  rest: { method: 'GET', path: '/tasks/page-suggestions' },
  untrusted: ['pages'],
  example: { text: 'Titel der Seite Schuhe verbessern' },
  async run({ db, actor, site }, input) {
    const found = await findTaskPages(db, actor, site.id, input)
    return {
      data: found === 'no_right' ? { pages: [] } : found,
      missing: found === 'no_right' ? [{ fields: ['pages'], reason: found }] : [],
      source: 'crawl',
      link,
    }
  },
})
const suggestions = capability({
  id: 'actions.suggestions',
  own: ['strategist'],
  right: 'read',
  paged: true,
  title: { de: 'Vorschläge auflisten', en: 'List suggestions' },
  text: {
    de: 'Funde aus gespeicherten Daten, aus denen noch keine Aufgabe wurde: aus dem neuesten Audit, was schlechter wurde und zuerst zu beheben ist, je Regel bis zu drei Seiten, dazu Rankings, Wettbewerber, Links und belegte Lücken aus dem Content-Vergleich.',
    en: 'Findings in stored data that are not a task yet: from the newest audit what got worse and what to fix first, up to three pages per rule, and from rankings, competitors, links and gaps from content comparisons.',
  },
  input: SuggestionInput,
  output: SuggestionList,
  rest: { method: 'GET', path: '/tasks/suggestions' },
  untrusted: ['items.title', 'items.facts', 'items.support', 'items.action', 'items.rationale'],
  example: {},
  async run({ db, actor, as, site, page }, { search }) {
    const words = search?.toLowerCase()
    const language = await siteLocale(db, actor, site.id)
    const audit = await auditSuggestions(db, actor, as('audit', 'read'), site.id)
    const found = [
      ...('items' in audit
        ? audit.items.map(({ title, finding, path, status, fresh }) => ({
            ...{ id: findingRef(finding), title, source: 'audit' as const },
            checkedAt: audit.checkedAt,
            facts: { rule: finding.rule, path, status, newlyWorse: fresh },
            action: ruleText(finding.rule, language).fix,
            rationale: title,
            benefit: 'medium' as const,
          }))
        : []),
      ...(await taskSuggestions(db, actor, site.id))
        .filter(({ finding }) => finding.source !== 'study' || !!as('competitors', 'read'))
        .map((item) => {
          const { ref, checkedAt, finding, action, rationale, benefit, support, loss } = previewOf(
            item,
            language,
          )
          const { source, ...facts } = finding
          return {
            ...{ id: ref, title: suggestionTitle(finding, language), source, checkedAt },
            facts: factsOf({
              ...facts,
              ...(item.targetPage && { targetPage: item.targetPage }),
              ...(loss && { search: loss }),
            }),
            action,
            rationale,
            benefit,
            ...(support && {
              support: support.map((row) => factsOf({ ...row.finding, checkedAt: row.checkedAt })),
            }),
          }
        }),
    ].filter(
      (entry) =>
        entry.source !== 'answer_lab' &&
        (entry.source !== 'comparison' || as('content', 'read')) &&
        (!words || JSON.stringify(entry).toLowerCase().includes(words)),
    )
    const { items, ...rest } = slice(page, found)
    return {
      ...rest,
      data: {
        items: items.map(({ checkedAt, ...entry }) => ({ ...entry, checkedAt: instant(checkedAt) })),
      },
      asOf: Math.max(0, ...items.map(({ checkedAt }) => checkedAt)),
      source: 'mixed',
      missing:
        'missing' in audit
          ? [
              {
                ...{ fields: ['items'], reason: audit.missing },
                next: 'The findings of the Site Audit are left out here. The other sources are complete.',
              },
            ]
          : [],
      link,
    }
  },
})
const claims = capability({
  id: 'actions.claims',
  right: 'read',
  paged: true,
  title: { de: 'Eigene Aufgaben', en: 'Own claims' },
  text: {
    de: 'Aufgaben, die diese Verbindung gerade angenommen hat.',
    en: 'Tasks this connection holds now.',
  },
  input: TaskListInput.pick({}),
  output: ClaimList,
  rest: { method: 'GET', path: '/tasks/claims' },
  untrusted: ['items.title', 'items.subject', 'items.pages'],
  example: {},
  async run({ db, actor, site, page }) {
    const held = await myClaims(db, actor, site.id)
    const known = held.length
      ? (await listTasks(db, actor, site.id, { limit: 500, deferred: true })).items
      : []
    const { items, ...rest } = slice(page, held)
    return {
      ...rest,
      data: {
        items: items.flatMap(({ packageId, runId, leaseUntil }) => {
          const item = known.find((entry) => entry.packageId === packageId)
          return item ? [{ ...rowOf(item), run: runId, until: instant(leaseUntil) }] : []
        }),
      },
      source: 'mixed',
      link,
    }
  },
})

type Publication = RepositoryPublications['publications'][number]
const progressOf = (row: Publication, open: readonly UnreportedChange[]) => ({
  stage: row.stage,
  reason: row.reason ?? null,
  waitsForPerson: row.waitsForPerson,
  pullRequest: row.pullUrl,
  mergedAt: time(row.mergedAt),
  liveAt: time(row.checkedAt),
  next: afterLive(open, row.packageId),
})
const publications = async ({ db, actor, site }: Call) =>
  (await repositoryPublications(db, actor, site.id)).publications
const changes = capability({
  id: 'actions.changes',
  right: 'read',
  paged: true,
  title: { de: 'Änderungen auf dem Weg zur Website', en: 'Changes on their way to the website' },
  text: {
    de: 'Änderungen über das verbundene Projekt von der Freigabe bis zur Live-Website.',
    en: 'Changes through the connected project, from the approval to the live website.',
  },
  input: ChangeListInput,
  output: ChangeList,
  rest: { method: 'GET', path: '/changes' },
  untrusted: ['items.summary', 'items.pullRequest', 'items.next.addresses'],
  example: {},
  async run(call, { stage }) {
    const payer = call.as('actions', 'buy')
    const rows = (await publications(call)).filter((row) => !stage || row.stage === stage)
    const { items, ...rest } = slice(call.page, rows)
    const open = await unreportedChanges(call.db, call.actor, call.site.id)
    return {
      ...rest,
      data: {
        items: items.map((row) => ({
          id: row.packageId,
          summary: row.summary ?? '',
          ...progressOf(row, open),
          cost: payer ? euro(row.spentCents) : null,
        })),
      },
      source: 'calculated',
      link,
    }
  },
})

const brief = capability({
  id: 'actions.task',
  own: ['strategist', 'content_maker', 'technical_maker', 'reviewer'],
  right: 'read',
  title: { de: 'Aufgabe öffnen', en: 'Open a task' },
  text: {
    de: 'Ziel, Grund, Belege, Anweisungen und Stand einer Aufgabe. Ist ihre Änderung live, nennt next die Seiten, von denen die Suchmaschinen noch nichts wissen.',
    en: 'Goal, reason, evidence, instructions and state of a task. Once its change is live, next names the pages the search engines have not heard of yet.',
  },
  input: TaskOnly,
  output: TaskBrief,
  rest: { method: 'GET', path: '/tasks/{taskId}' },
  untrusted: [
    'task.title',
    'task.subject',
    'task.pages',
    'rationale',
    'finding',
    'recheck',
    'evidence',
    'affected',
    'knowledge',
    'instructions.program',
    'writtenBy.program',
    'proposed',
    'company',
    'links',
    'questions',
    'result',
    'removed',
    'next.addresses',
  ],
  example: own,
  async run(call, { taskId }) {
    const { packageId } = await taskOf(call, taskId)
    const { brief: data, answer } = await briefFor(call, packageId)
    return { data, ...answer }
  },
})
const reading = async (call: Call, taskId: string, since?: number) =>
  readTask(call.db, call.actor, call.site.id, (await taskOf(call, taskId)).packageId, since)
const events = capability({
  id: 'actions.events',
  own: ['strategist', 'reviewer'],
  right: 'read',
  paged: true,
  title: { de: 'Verlauf einer Aufgabe', en: 'History of a task' },
  text: {
    de: 'Schritte, Fragen, Antworten und Anweisungen, der älteste zuerst.',
    en: 'Steps, questions, answers and instructions, the oldest first.',
  },
  input: StepListInput,
  output: StepList,
  rest: { method: 'GET', path: '/tasks/{taskId}/events' },
  untrusted: ['items.program', 'items.text', 'items.result', 'items.options'],
  example: { ...own, since: 0 },
  async run(call, { taskId, since }) {
    const { detail, item, lastStep } = await reading(call, taskId, since)
    const { items, ...rest } = slice(call.page, historyOf(detail, owner(call)))
    return {
      ...rest,
      data: { items, lastStep },
      asOf: detail.steps.at(-1)?.at,
      source: 'entered',
      link: taskLink(item.number),
    }
  },
})
const results = capability({
  id: 'actions.results',
  own: ['reviewer'],
  right: 'read',
  paged: true,
  title: { de: 'Ergebnisse einer Aufgabe', en: 'Results of a task' },
  text: {
    de: 'Alle abgegebenen Ergebnisse mit Entscheidung, das neueste zuerst.',
    en: 'Every submitted result with its decision, the newest first.',
  },
  input: TaskOnly,
  output: ResultList,
  rest: { method: 'GET', path: '/tasks/{taskId}/results' },
  untrusted: ['items.summary'],
  example: own,
  async run(call, { taskId }) {
    const { detail, item } = await reading(call, taskId)
    const { items, ...rest } = slice(call.page, detail.results)
    return {
      ...rest,
      data: { items: items.map((result) => resultOf(result, owner(call))) },
      source: 'entered',
      link: taskLink(item.number),
    }
  },
})
const start = capability({
  id: 'actions.start_preview',
  right: 'buy',
  title: { de: 'Agentenlauf vorbereiten', en: 'Preview an agent run' },
  text: {
    de: 'Prüft Aufgabe und Höchstpreis. Zum Start brauchst du ein Mandat und das Recht zum Ausführen. In der Cloud starten nur angemeldete Personen Läufe aus dem Guthaben.',
    en: 'Check the task and maximum price. Confirmation requires a mandate and run permission. Only signed-in people can start runs from the Cloud balance.',
  },
  input: TaskOnly,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/tasks/{taskId}/start/preview' },
  example: { taskId: sample.task },
  async run(call, { taskId }) {
    if (!call.as('actions', 'run')) throw new Fault('forbidden')
    const { packageId } = await taskOf(call, taskId)
    return previewed(call, 'actions.start', { packageId })
  },
})
const refresh = capability({
  id: 'actions.reconcile',
  right: 'run',
  outward: true,
  idempotent: true,
  title: { de: 'Veröffentlichung abgleichen', en: 'Reconcile publication' },
  text: {
    de: 'Prüft den Stand der Änderung. Freigabe und Zusammenführen bleiben bei dir.',
    en: 'Check receipts and deployment without approving or merging a change.',
  },
  input: TaskOnly,
  output: RepositoryResult.pick({ state: true, stage: true }),
  rest: { method: 'POST', path: '/changes/{taskId}/reconcile' },
  example: { taskId: sample.live },
  async run(call, { taskId }) {
    const { packageId } = await taskOf(call, taskId)
    const { state, stage } = await reconcile(call.db, call.actor, call.site.id, packageId)
    return { data: { state, stage } }
  },
})
const change = capability({
  id: 'actions.change',
  right: 'read',
  title: { de: 'Stand einer Änderung', en: 'State of a change' },
  text: {
    de: 'Wo die Änderung einer Aufgabe auf dem Weg zur Live-Website steht.',
    en: 'Where the change of a task stands on its way to the live website.',
  },
  input: TaskOnly,
  output: TaskChange,
  rest: { method: 'GET', path: '/changes/{taskId}' },
  untrusted: ['summary', 'pullRequest', 'next.addresses'],
  example: { taskId: sample.live },
  async run(call, { taskId }) {
    const { packageId, number } = await taskOf(call, taskId)
    const row = (await publications(call)).find((entry) => entry.packageId === packageId)
    if (!row) throw new Fault('not_found')
    const open = await unreportedChanges(call.db, call.actor, call.site.id, packageId)
    return {
      data: { task: packageId, summary: row.summary ?? '', ...progressOf(row, open) },
      source: 'calculated',
      link: taskLink(number),
    }
  },
})
const project = capability({
  id: 'actions.repository',
  right: 'read',
  title: { de: 'Verbundenes Projekt', en: 'Connected project' },
  text: {
    de: 'Das GitHub-Projekt der Website und was Crawl Foundry darin darf.',
    en: 'The GitHub project of the website and what Crawl Foundry may do in it.',
  },
  input: TaskListInput.pick({}),
  output: Project,
  rest: { method: 'GET', path: '/repository' },
  untrusted: ['repository.root'],
  example: {},
  async run({ db, actor, site }) {
    const found = await siteProject(db, actor, site.id)
    return {
      data: {
        repository: found && {
          name: `${found.owner}/${found.repo}`,
          branch: found.baseBranch,
          root: found.root,
          access: found.access,
          ...(found.projectHint && { projectHint: found.projectHint }),
        },
      },
      source: 'entered',
      link,
    }
  },
})

const sumOf = (sum: ImpactSum, payer: boolean) => ({
  live: sum.live,
  measuring: sum.measuring,
  measured: sum.measured,
  counted: sum.counted,
  clicksBefore: sum.clicksBefore,
  clicksAfter: sum.clicksAfter,
  cost: payer ? euro(sum.cents) : null,
})
const impact = capability({
  id: 'actions.impact',
  own: ['strategist', 'reviewer'],
  right: 'read',
  paged: true,
  title: { de: 'Wirkung der Arbeit', en: 'Impact of the work' },
  text: {
    de: 'Was die Änderungen eines Zeitraums in der Google-Suche gebracht haben.',
    en: 'What the changes of a period brought in Google Search.',
  },
  input: ImpactInput,
  output: ImpactAnswer,
  rest: { method: 'GET', path: '/impact' },
  untrusted: ['items.pages'],
  example: { period: '3m', compare: 'previous', interval: 'month' },
  async run(call, input) {
    const { db, actor, site, page } = call
    const chosen = periodOf(call, input, '3m')
    const payer = !!call.as('actions', 'buy')
    const found = await workImpact(db, actor, site.id, {
      ...chosen,
      ...(input.agent && { agent: AgentId.parse(input.agent) }),
      limit: Math.min(page.limit, 200),
      cursor: String(offset(page)),
    })
    return {
      data: {
        searchConsole: found.connection,
        current: sumOf(found.current, payer),
        compare: found.compare && sumOf(found.compare, payer),
        series: (found.series ?? []).map(({ from, to, sum }) => ({
          from,
          to,
          live: sum.live,
          counted: sum.counted,
          clicksBefore: sum.clicksBefore,
          clicksAfter: sum.clicksAfter,
        })),
        items: found.items.map((entry) => ({
          id: entry.packageId,
          liveAt: instant(entry.liveAt),
          state: entry.state,
          pages: entry.pages.slice(0, 3),
          days: entry.days,
          clicksBefore: entry.before?.clicks ?? null,
          clicksAfter: entry.after?.clicks ?? null,
          positionBefore: entry.before?.position ?? null,
          positionAfter: entry.after?.position ?? null,
          cost: payer ? euro(entry.chargedCents) : null,
        })),
      },
      period: chosen,
      total: found.total,
      next: found.nextCursor,
      source: 'search_console',
      missing:
        found.connection === 'ready'
          ? []
          : [{ fields: ['clicksBefore', 'clicksAfter'], reason: 'not_connected' }],
      link: addresses.sitePaths.impact,
    }
  },
})
const reports = capability({
  id: 'actions.reports',
  right: 'read',
  paged: true,
  title: { de: 'Meldungen und Google', en: 'Reports and Google' },
  text: {
    de: 'Jede Änderung der letzten sechs Wochen auf ihrem Weg: live, an Suchmaschinen gemeldet, von Google abgerufen und im Index, gemessen.',
    en: 'Every change of the last six weeks on its way: live, reported to search engines, fetched by Google and in the index, measured.',
  },
  input: ChangeReportInput,
  output: ChangeReportAnswer,
  rest: { method: 'GET', path: '/impact/reports' },
  untrusted: ['items.pages.path'],
  example: { open: 'google' },
  async run({ db, actor, site, page }, { open }) {
    const found = await changeReports(db, actor, site.id)
    const { google, summary } = found
    const { items, ...rest } = slice(
      page,
      found.changes.filter((change) =>
        open === 'report' ? change.counts.open : open !== 'google' || change.google !== 'indexed',
      ),
    )
    return {
      data: {
        ...{ changes: summary.changes, pages: summary.pages, openPages: summary.open },
        reporting: found.proven ? ('ready' as const) : ('proof_missing' as const),
        searchConsole: google ? ('ready' as const) : ('missing' as const),
        checksToday: google && { used: google.used, limit: google.limit },
        items: items.map(({ id, liveAt, report, google, impact, pages }) => ({
          ...{ id, liveAt: instant(liveAt), report, google },
          impact: {
            ...{ state: impact.state, days: impact.days },
            ...{ clicksPerDayBefore: impact.before, clicksPerDayAfter: impact.after },
            change: impact.change,
          },
          pages: pages.map(({ path, report, google }) => ({
            path,
            report: report && { ...report, at: instant(report.at) },
            google: google && {
              ...{ ...google, checkedAt: instant(google.checkedAt) },
              crawledAt: google.crawledAt === null ? null : instant(google.crawledAt),
            },
          })),
        })),
      },
      ...rest,
      asOf: found.at,
      source: 'search_console',
      missing: google ? [] : [{ fields: ['items.google'], reason: 'not_connected' }],
      link: addresses.sitePaths.changeReports,
    }
  },
})

// Why nothing stands beside the clicks of the pages. search: the connection may read
// Search Console itself.
export function impactGaps(
  { connection, measurement: m }: Awaited<ReturnType<typeof taskImpact>>,
  search: boolean,
): Missing[] {
  if (connection !== 'ready') return [{ fields: ['measurement'], reason: 'not_connected' }]
  if (!m) return []
  const whole = m.days.before >= impactDays && m.days.after >= impactDays
  const gaps: Missing[] = []
  if (!m.context.site)
    gaps.push(
      whole
        ? {
            ...{ fields: ['measurement.site'], reason: 'not_measured' },
            next:
              'The clicks of the whole website were not stored with this measurement. They are unknown, not zero.' +
              (search
                ? ` Read them with search_performance from ${m.windows.before.from} to ${m.windows.before.to} and from ${m.windows.after.from} to ${m.windows.after.to}.`
                : ''),
          }
        : {
            ...{ fields: ['measurement.site'], reason: 'not_measured' },
            next: `Needs all ${impactDays} days before and after the change. Known so far: ${m.days.before} and ${m.days.after}. Ask again after dueAt.`,
          },
    )
  if (!m.context.lastYear)
    gaps.push({
      ...{ fields: ['measurement.lastYear'], reason: 'no_comparison' },
      next: 'No complete values of these pages for the same weeks a year ago are stored. They are unknown, not zero.',
    })
  return gaps
}
const oneImpact = capability({
  id: 'actions.task_impact',
  own: ['strategist', 'reviewer'],
  right: 'read',
  title: { de: 'Wirkung einer Aufgabe', en: 'Impact of a task' },
  text: {
    de: 'Klicks, Impressionen und Position 28 Tage vor und nach der Änderung, dazu die ganze Website und das Vorjahr.',
    en: 'Clicks, impressions and position 28 days before and after the change, beside the whole website and last year.',
  },
  input: TaskOnly,
  output: TaskImpactAnswer,
  rest: { method: 'GET', path: '/tasks/{taskId}/impact' },
  untrusted: ['measurement.pages', 'suggestedPages', 'terms.term'],
  example: { taskId: sample.live },
  async run(call, { taskId }) {
    const { packageId, number } = await taskOf(call, taskId)
    const found = await taskImpact(call.db, call.actor, call.site.id, packageId)
    const { measurement: m } = found
    return {
      data: {
        task: packageId,
        number,
        searchConsole: found.connection,
        measurement: m && {
          state: m.state,
          reason: m.reason,
          pages: m.pages,
          liveAt: instant(m.liveAt),
          dueAt: instant(m.dueAt),
          before: m.windows.before,
          after: m.windows.after,
          values: { before: m.before, after: m.after },
          site: m.context.site,
          lastYear: m.context.lastYear,
        },
        suggestedPages: m ? [] : found.suggested,
        terms: (m?.terms ?? []).toSorted((a, b) => b.clicks - a.clicks).slice(0, 20),
      },
      asOf: m?.readAt,
      source: 'search_console',
      missing: impactGaps(found, !!call.as('search_console', 'read')),
      link: taskLink(number),
    }
  },
})

const taskFile = capability({
  id: 'actions.tasks_export',
  right: 'read',
  title: { de: 'Aufgaben als Datei', en: 'Tasks as a file' },
  text: {
    de: 'Schreibt die Aufgaben in eine Datei und nennt ihren Link.',
    en: 'Writes the tasks into a file and names its link.',
  },
  input: TaskExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/tasks/export' },
  example: { format: 'csv' },
  run: async (call, { format, ...filter }) => ({
    data: await asFile(call, 'actions.tasks', format, filter),
    link,
  }),
})
const impactFile = capability({
  id: 'actions.impact_export',
  right: 'read',
  title: { de: 'Wirkung als Datei', en: 'Impact as a file' },
  text: {
    de: 'Schreibt die gemessenen Änderungen eines Zeitraums in eine Datei und nennt ihren Link.',
    en: 'Writes the measured changes of a period into a file and names its link.',
  },
  input: ImpactExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/impact/export' },
  example: { period: '3m', format: 'csv' },
  async run(call, { format, ...input }) {
    const { period } = periodOf(call, input, '3m')
    return {
      data: await asFile(call, 'actions.impact', format, { period }),
      period: { period },
      link: addresses.sitePaths.impact,
    }
  },
})

const day = 86_400_000
const runs = capability({
  id: 'actions.runs',
  right: 'read',
  paged: true,
  title: { de: 'Agentenläufe', en: 'Agent runs' },
  text: {
    de: 'Läufe von Agenten und Verbindungen mit Ergebnis und Kosten, der neueste zuerst.',
    en: 'Runs of agents and connections with outcome and cost, the newest first.',
  },
  input: RunListInput,
  output: RunList,
  rest: { method: 'GET', path: '/agent-runs' },
  untrusted: ['items.connection', 'items.model', 'items.failure'],
  example: { state: 'claimed' },
  async run(call, { state, agent, taskId, from, to }) {
    ordered(from, to)
    const { db, actor, site, page } = call
    const found = await findAgentRuns(db, actor, site.id, {
      ...(state && { states: [state] }),
      ...(agent && { agent: AgentId.parse(agent) }),
      ...(taskId && { packageId: (await taskOf(call, taskId)).packageId }),
      ...(from && { from: Date.parse(from) }),
      ...(to && { to: Date.parse(to) + day - 1 }),
      limit: Math.min(page.limit, 200),
      ...(page.after && { cursor: page.after }),
    })
    const payer = found.costs && !!call.as('actions', 'buy')
    return {
      data: { items: found.items.map((run) => runOf(run, payer)) },
      next: found.nextCursor,
      source: 'calculated',
      missing: payer ? [] : [{ fields: ['maximum', 'charged'], reason: 'no_right' }],
      link: addresses.sitePaths.agentRuns,
    }
  },
})
const run = capability({
  id: 'actions.run',
  right: 'read',
  title: { de: 'Ein Agentenlauf', en: 'One agent run' },
  text: {
    de: 'Ein Lauf mit seinen Schritten und Ergebnissen.',
    en: 'One run with its steps and results.',
  },
  input: RunOnly,
  output: RunDetails,
  rest: { method: 'GET', path: '/agent-runs/{runId}' },
  untrusted: [
    'run.connection',
    'run.model',
    'run.failure',
    'steps.program',
    'steps.text',
    'steps.result',
    'steps.options',
    'results.summary',
  ],
  example: { runId: sample.run },
  async run(call, { runId }) {
    const { db, actor, site } = call
    const found = await readAgentRun(db, actor, site.id, AgentRunId.parse(runId))
    return {
      data: {
        run: runOf(found.run, !!call.as('actions', 'buy')),
        steps: stepsOf(found.steps, owner(call)),
        results: found.results.map((result) => resultOf(result, owner(call))),
      },
      source: 'calculated',
      link: addresses.sitePaths.agentRuns,
    }
  },
})
// The tool for it is runs_cancel, which stops every kind of run.
const stop = capability({
  id: 'actions.run_cancel',
  right: 'run',
  title: { de: 'Agentenlauf stoppen', en: 'Stop an agent run' },
  text: {
    de: 'Stoppt einen Lauf vor seinem nächsten Schritt. Was bis dahin verbraucht wurde, wird berechnet.',
    en: 'Stops a run before its next step. What it used until then is charged.',
  },
  input: RunOnly,
  output: RunStopped,
  rest: { method: 'POST', path: '/agent-runs/{runId}/cancel' },
  idempotent: true,
  example: { runId: sample.run },
  async run({ db, actor, site }, { runId }) {
    const { id, kind, state, stopping } = await runService(db).get(actor, site.id, runId)
    if (kind !== 'agent') throw new Fault('not_found')
    if (state !== 'queued' && state !== 'running') return { data: { id, state, stopping } }
    const done = await runService(db).cancel(actor, site.id, runId)
    return {
      data: { id, state: done.state, stopping: done.stopping },
      link: addresses.sitePaths.agentRuns,
    }
  },
})

export const actions = area(
  'actions',
  { de: 'Action Center', en: 'Action Center' },
  {
    tools: [
      tool(
        {
          name: 'actions_list',
          title: { de: 'Aufgaben finden', en: 'Find tasks' },
          text: {
            de: 'Zeigt Aufgaben, Vorschläge, passende Seiten mit view pages, eigene Annahmen und Änderungen auf dem Weg zur Website. Kostenlos. Zum Arbeiten: free true, sort -priority, danach actions_work mit action claim. Wie man Aufgaben ganz abarbeitet, steht in seo_knowledge, skill crawlfoundry-tasks.',
            en: 'Shows the tasks of the Action Center, suggestions for new ones, matching pages with view pages, your own claims and changes on their way to the website. Free of charge. To work: free true, sort -priority, then actions_work with action claim. When asked to work through tasks, read seo_knowledge view skill, skill crawlfoundry-tasks first.',
          },
        },
        { view: { tasks, suggestions, review, archive, count, pages, mine: claims, changes } },
      ),
      tool(
        {
          name: 'actions_get',
          title: { de: 'Aufgabe und Wirkung lesen', en: 'Read a task and its impact' },
          text: {
            de: 'Öffnet eine Aufgabe mit allem, was man zum Arbeiten braucht. Kostenlos. Mit view events und since liest man Antworten und neue Anweisungen. Ist die Änderung live, schlägt next vor, ihre Seiten mit index_now_submit zu melden. Von selbst geschieht das nie. impact zeigt, was sie in der Google-Suche gebracht hat, 28 Tage vorher gegen 28 Tage nachher, impact_website dasselbe für alle Änderungen eines Zeitraums, reports ihren Weg von der Meldung bis in den Index, beide ohne taskId.',
            en: 'Opens a task with everything needed to work on it. Free of charge. view events with since reads answers and new instructions. Once the change is live, next suggests reporting its pages with index_now_submit. That never happens by itself. impact shows what it brought in Google Search, 28 days before against 28 days after, impact_website the same for all finished changes of a period, reports their way from the report to the index, both without a taskId.',
          },
        },
        {
          view: {
            ...{ brief, events, results, change, project, files, contents },
            ...{ impact: oneImpact, impact_website: impact, reports },
          },
        },
      ),
      tool({ name: 'actions_reconcile', title: refresh.title, text: refresh.text }, refresh),
      working,
      ...changing.tools,
      ...agentTools.tools,
    ],
    rest: [taskFile, impactFile, runs, run, stop, ...changing.rest, ...agentTools.rest, start],
  },
)
