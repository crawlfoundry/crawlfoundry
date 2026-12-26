import { setTimeout as delay } from 'node:timers/promises'
import type { z } from 'zod'
import {
  CancelRun,
  OrganizationRunList,
  OrganizationRunListInput,
  RunById,
  RunDetail,
  RunList,
  RunListInput,
  runSample as sample,
  type RunRow,
} from '@crawlfoundry/contracts/agent/runs'
import { instant } from '@crawlfoundry/contracts/agent/common'
import type { Run, RunQuery } from '@crawlfoundry/contracts/runs'
import { addresses, Fault, runService } from '@crawlfoundry/core'
import { area, capability, tool, type Answer, type Call, type Reach } from './registry.ts'

// Everything that takes a while, whatever area it belongs to. A connection sees the runs of the
// areas it may read and stops those of the areas it may run.
const link = addresses.sitePaths.runs
const goesOn = (state: Run['state'] | undefined) => state === 'queued' || state === 'running'
const isActive = ({ state, second }: Run) => goesOn(state) || goesOn(second?.state)
const pause = 2000
// Nobody outside the app sees a run without an area.
function areaOf({ area }: Run) {
  if (!area) throw new Fault('not_found')
  return area
}

// The first order says what it cost itself. Whoever reports the cost needs both.
function secondOf({ cost, second }: Run): Pick<RunRow, 'secondMeasurement'> {
  if (!second) return {}
  const { id: runId, state, maximumCents, chargedCents } = second
  const cents = goesOn(state) ? maximumCents : chargedCents
  const togetherCents = cost.chargedCents === null || cents === null ? null : cost.chargedCents + cents
  return { secondMeasurement: { runId, state, togetherCents } }
}
const runRow = (run: Run): RunRow => ({
  id: run.id,
  kind: run.kind,
  area: areaOf(run),
  state: run.state,
  subject: run.subject,
  parts: run.parts,
  chargedCents: run.cost.chargedCents,
  reason: run.reason,
  next: run.next,
  ...secondOf(run),
  createdAt: instant(run.createdAt),
  finishedAt: run.finishedAt === null ? null : instant(run.finishedAt),
})
const runDetail = (run: Run): RunDetail => ({
  ...runRow(run),
  siteId: run.workspaceId,
  number: run.number,
  origin: run.origin,
  scheduleId: run.scheduleId,
  startedBy: run.connection?.client ?? null,
  maximumCents: run.cost.maximumCents,
  reservedCents: run.cost.reservedCents,
  supplierUsd: run.cost.supplierUsd,
  cancellable: run.cancellable,
  stopping: run.stopping,
  result: run.result,
})
const answer = (run: Run): Answer<RunDetail> => ({
  data: runDetail(run),
  asOf: run.finishedAt,
  link,
})
// A short wait saves a program asking again and again.
async function settled(load: () => Promise<Run>, seconds = 0) {
  const until = Date.now() + seconds * 1000
  let run = await load()
  while (isActive(run) && Date.now() + pause <= until) {
    await delay(pause)
    run = await load()
  }
  return run
}
function query(
  { kinds, runStates, scheduleId, search, startedFrom, startedBefore }: z.output<typeof RunListInput>,
  { page }: Pick<Call<Reach>, 'page'>,
): RunQuery {
  return {
    limit: Math.min(page.limit, 200),
    ...(kinds && { kinds }),
    ...(runStates && { states: runStates }),
    ...(scheduleId && { scheduleId }),
    ...(search && { q: search }),
    ...(startedFrom && { from: Date.parse(startedFrom) }),
    ...(startedBefore && { to: Date.parse(startedBefore) }),
    ...(page.after && { cursor: page.after }),
  }
}
const organizationOf = ({ connection }: Pick<Call<Reach>, 'connection'>) => connection.organizationId

const one = capability({
  id: 'runs.get',
  right: 'read',
  title: { de: 'Stand eines Laufs', en: 'State of a run' },
  text: {
    de: 'Stand, Fortschritt, Kosten und Ergebnis eines Laufs und wann sich die nächste Frage lohnt. Mit waitSeconds wartet die Antwort bis zu 25 Sekunden auf das Ende.',
    en: 'state, progress, cost and result of one run and when asking again is worth it.',
  },
  input: RunById,
  output: RunDetail,
  rest: { method: 'GET', path: '/runs/{runId}' },
  untrusted: ['subject', 'startedBy'],
  example: { runId: sample },
  run: async ({ db, actor, site }, { runId, waitSeconds }) =>
    answer(await settled(() => runService(db).get(actor, site.id, runId), waitSeconds)),
})
const list = capability({
  id: 'runs.list',
  right: 'read',
  paged: true,
  title: { de: 'Läufe auflisten', en: 'List runs' },
  text: {
    de: 'Crawls, Bestellungen, Messungen, Fragen an KI-Systeme und Agenten der Website, neueste zuerst. Nur aus Bereichen, die diese Verbindung lesen darf.',
    en: 'crawls, orders, measurements, questions to AI systems and agents of the website, newest first, from the areas this connection may read.',
  },
  input: RunListInput,
  output: RunList,
  rest: { method: 'GET', path: '/runs' },
  untrusted: ['items.subject'],
  example: { kinds: ['audit'] },
  async run(call, input) {
    const page = await runService(call.db).list(call.actor, call.site.id, query(input, call))
    return { data: { items: page.items.map(runRow) }, next: page.nextCursor, link }
  },
})
const cancelText = {
  de: 'Hält auf, was noch nicht gesendet ist. Was schon gesendet wurde, wird noch geliefert und wie vereinbart berechnet. chargedCents nennt das Berechnete, reservedCents das noch Zurückgehaltene. Der Rest ist wieder frei.',
  en: 'Stops what was not sent yet. What was already sent is still collected and charged as agreed: chargedCents says how much, reservedCents what is still held back, the rest of maximumCents is free again. A crawl keeps the pages it has. A run that ended before answers as it is, so repeating is harmless. already_sent means it can no longer be stopped.',
}
const cancel = capability({
  id: 'runs.cancel',
  right: 'run',
  idempotent: true,
  title: { de: 'Lauf abbrechen', en: 'Cancel a run' },
  text: cancelText,
  input: CancelRun,
  output: RunDetail,
  rest: { method: 'POST', path: '/runs/{runId}/cancel' },
  untrusted: ['subject', 'startedBy'],
  example: { runId: sample },
  async run({ db, site, reader, within }, { runId }) {
    const service = runService(db)
    const run = await service.get(reader, site.id, runId)
    return answer(await service.cancel(within(areaOf(run)), site.id, runId))
  },
})

const organizationOne = capability({
  id: 'runs.organization.get',
  right: 'read',
  reach: 'organization',
  title: { de: 'Stand eines Laufs der Organisation', en: 'State of a run of the organization' },
  text: {
    de: 'Ein Lauf irgendeiner Website dieser Verbindung, ohne die Website zu kennen.',
    en: 'A run of any website of this connection, without knowing which.',
  },
  input: RunById,
  output: RunDetail,
  rest: { method: 'GET', path: '/runs/{runId}' },
  untrusted: ['subject', 'startedBy'],
  example: { runId: sample },
  async run(call, { runId, waitSeconds }) {
    const { organization } = runService(call.db)
    const load = () => organization.get(call.actor, organizationOf(call), runId)
    return { ...answer(await settled(load, waitSeconds)), link: undefined }
  },
})
const organizationList = capability({
  id: 'runs.organization.list',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Läufe aller Websites', en: 'Runs of all websites' },
  text: {
    de: 'Die Läufe aller Websites dieser Verbindung, neueste zuerst.',
    en: 'The runs of every website of this connection, newest first.',
  },
  input: OrganizationRunListInput,
  output: OrganizationRunList,
  rest: { method: 'GET', path: '/runs' },
  untrusted: ['items.subject'],
  example: { runStates: ['running'] },
  async run(call, { siteIds, ...input }) {
    const page = await runService(call.db).organization.list(call.actor, organizationOf(call), {
      ...query(input, call),
      ...(siteIds && { sites: siteIds }),
    })
    const items = page.items.map((run) => ({ siteId: run.workspaceId, ...runRow(run) }))
    return { data: { items }, next: page.nextCursor }
  },
})
const organizationCancel = capability({
  id: 'runs.organization.cancel',
  right: 'run',
  reach: 'organization',
  idempotent: true,
  title: { de: 'Lauf der Organisation abbrechen', en: 'Cancel a run of the organization' },
  text: cancelText,
  input: CancelRun,
  output: RunDetail,
  rest: { method: 'POST', path: '/runs/{runId}/cancel' },
  untrusted: ['subject', 'startedBy'],
  example: { runId: sample },
  async run(call, { runId }) {
    const { organization } = runService(call.db)
    const org = organizationOf(call)
    const run = await organization.get(call.reader, org, runId)
    return {
      ...answer(await organization.cancel(call.within(areaOf(run)), org, runId)),
      link: undefined,
    }
  },
})

export const runs = area(
  'runs',
  { de: 'Läufe', en: 'Runs' },
  {
    tools: [
      tool(
        {
          name: 'runs_get',
          title: one.title,
          text: {
            de: 'Der Stand von allem, was länger dauert: ein Lauf mit runId oder die Liste der Läufe.',
            en: 'The state of anything that takes a while: crawls, orders, measurements, AI questions, agents. With runId one run, with view list the latest ones. Free. Do not ask in a loop: next.afterSeconds says when it is worth it, or set waitSeconds. When state is completed, read the result with the tools of its area.',
          },
          core: true,
        },
        { view: { one, list } },
      ),
      tool({ name: 'runs_cancel', title: cancel.title, text: cancel.text }, cancel),
    ],
    rest: [organizationOne, organizationList, organizationCancel],
  },
)
