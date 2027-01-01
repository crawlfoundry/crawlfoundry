import {
  AiFile,
  AiRunResult,
  AiRuns,
  AiRun,
  RunOnly,
  RunsInput,
  sample,
} from '@crawlfoundry/contracts/agent/ai-visibility'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import type { Run } from '@crawlfoundry/contracts/runs'
import { Fault, readVisibilityRun, runService } from '../index.ts'
import type { z } from 'zod'
import { link } from './ai-query.ts'
import { wrong } from './execute.ts'
import { asFile } from './items.ts'
import { spanOf } from './measuring.ts'
import { reach } from './paging.ts'
import { time } from './ranking-query.ts'
import { capability, type Call } from './registry.ts'

// Runs that ask the assistants, and files. Tools reach both through runs_get, runs_cancel and
// exports_create. An answer whose receipt is missing is settled by the worker itself
// (core/visibility-batches.ts), so nobody has to ask for it.

function runRow(call: Call, run: Run): AiRun {
  const payer = call.as('ai_visibility', 'buy')
  return {
    ...{ id: run.id, source: run.origin === 'schedule' ? 'schedule' : 'manual', state: run.state },
    ...{ startedAt: instant(run.createdAt), finishedAt: time(run.finishedAt) },
    ...{ expected: run.parts?.total ?? null, delivered: run.parts?.done ?? null },
    maximumCents: payer ? run.cost.maximumCents : null,
    chargedCents: payer ? run.cost.chargedCents : null,
    ...{ reason: run.reason, cancellable: run.cancellable },
  }
}
async function runOf({ db, actor, site }: Call, id: string) {
  const run = await runService(db).get(actor, site.id, id)
  if (run.kind !== 'visibility') throw new Fault('not_found')
  return run
}
const list = capability({
  id: 'ai_visibility.runs',
  right: 'read',
  paged: true,
  title: { de: 'Läufe', en: 'Runs' },
  text: {
    de: 'Laufende und vergangene Läufe, in denen Assistenten gefragt wurden, neueste zuerst.',
    en: 'Running and finished runs that asked the assistants, newest first.',
  },
  input: RunsInput,
  output: AiRuns,
  rest: { method: 'GET', path: '/ai/runs' },
  example: { states: ['completed'] },
  async run(call, { source, states }) {
    const { db, actor, site, page } = call
    const found = await runService(db).list(actor, site.id, {
      ...{ kinds: ['visibility'], limit: Math.min(page.limit, 200) },
      ...{ ...(source && { origin: source }), ...(states && { states }) },
      ...(page.after && { cursor: page.after }),
    })
    const items = found.items.map((run) => runRow(call, run))
    return { data: { items }, next: found.nextCursor, link }
  },
})
const one = capability({
  id: 'ai_visibility.run',
  right: 'read',
  title: { de: 'Ein Lauf', en: 'One run' },
  text: {
    de: 'Fortschritt eines Laufs je Assistent und die Fragen ohne Antwort.',
    en: 'The progress of a run for each assistant and the questions without an answer.',
  },
  input: RunOnly,
  output: AiRunResult,
  rest: { method: 'GET', path: '/ai/runs/{runId}' },
  untrusted: ['assistants.model', 'missing.question'],
  example: { runId: sample.run },
  async run(call, { runId }) {
    const run = await runOf(call, runId)
    const { run: detail, missing } = await readVisibilityRun(call.db, call.actor, call.site.id, runId)
    return {
      data: {
        ...runRow(call, run),
        assistants: detail.lines.map((line) => ({
          ...{ provider: line.provider, model: line.model, asked: line.asked },
          ...{ delivered: line.delivered, missing: line.missing, unresolved: line.unresolved },
          ...{ waiting: line.waiting + line.ordered, reason: line.reason },
        })),
        missing: missing.map(({ prompt, text, provider, reason }) => ({
          ...{ promptId: prompt, question: text, provider, reason },
        })),
      },
      asOf: run.finishedAt,
      link,
    }
  },
})
const cancel = capability({
  id: 'ai_visibility.run_cancel',
  right: 'run',
  idempotent: true,
  title: { de: 'Lauf abbrechen', en: 'Cancel a run' },
  text: {
    de: 'Hält zurück, was noch nicht unterwegs ist. Schon gestellte Fragen werden beantwortet und berechnet.',
    en: 'Holds back what was not sent yet. Questions already sent are answered and charged.',
  },
  input: RunOnly,
  output: AiRun,
  rest: { method: 'POST', path: '/ai/runs/{runId}/cancel' },
  example: { runId: sample.openRun },
  async run(call, { runId }) {
    await runOf(call, runId)
    const run = await runService(call.db).cancel(call.actor, call.site.id, runId)
    return { data: runRow(call, run), link }
  },
})

type Wanted = z.infer<typeof AiFile>
type Asked = Extract<keyof Wanted, string>
// What each table can be narrowed down to.
const filters = {
  answers: ['promptIds', 'provider'],
  citations: ['period', 'from', 'to', 'origin', 'provider', 'kind', 'by'],
  results: ['period', 'from', 'to', 'origin', 'promptIds'],
} as const satisfies Record<Wanted['dataset'], readonly Asked[]>
const file = capability({
  id: 'ai_visibility.export',
  right: 'read',
  title: { de: 'Datei erstellen', en: 'Create a file' },
  text: {
    de: 'Schreibt alle Antworten, die zitierten Seiten oder Domains oder die Tabelle der Fragen gegen Assistenten in eine Datei. Sie bleibt 24 Stunden abrufbar.',
    en: 'Writes all answers, the cited pages or domains, or the table of questions against assistants into a file. It stays available for 24 hours.',
  },
  input: AiFile,
  output: FileReady,
  rest: { method: 'GET', path: '/ai/export' },
  example: { dataset: 'results' },
  async run(call, { dataset, format, ...wanted }) {
    const allowed: readonly Asked[] = filters[dataset]
    for (const name of Object.keys(wanted) as Asked[])
      if (!allowed.includes(name)) throw wrong(name, 'unrecognized_keys')
    const { origin, provider, promptIds: prompts, kind, by } = wanted
    const { period } = spanOf(call, wanted, '3m', reach.window)
    const filter = {
      ...(dataset !== 'answers' && { period }),
      ...{ ...(origin && { origin }), ...(provider && { source: provider }) },
      ...{ ...(prompts && { prompts }), ...(kind && { kind }), ...(by && { view: by }) },
    }
    return { data: await asFile(call, `ai_visibility.${dataset}`, format, filter), link }
  },
})
export const runRest = [list, one, cancel, file]
