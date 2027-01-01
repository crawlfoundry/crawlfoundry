import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  labInput,
  labOutput,
  type LabInput,
  type LabOutput,
  type LabView,
} from '@crawlfoundry/contracts/answer-lab'
import {
  answerLab as records,
  evidence,
  modules,
  settings,
  taskWork,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { labPurchases } from './answer-lab-orders.ts'
import { labAddress, labPageText } from './page-reading.ts'
import { localeOf } from './market-access.ts'
import type { TextDeps } from './model-texts.ts'
import { moduleCommand, moduleQuery, purchaseCommand } from './modules.ts'
import { labWords } from './suggestion-words.ts'

export { processLab, runLabJob } from './answer-lab-jobs.ts'
export { labSource, labChannel } from './answer-lab-orders.ts'
export { labSentences, labRequest } from './answer-lab-answers.ts'
export { labAddress, labPageText } from './page-reading.ts'
export { labText } from './passages.ts'
export { foundOf, labSearches, prepareLab } from './answer-lab-sources.ts'
export { scoreLab } from './answer-lab-checks.ts'
export {
  embedded,
  reranked,
  labRanking,
  type Embeddings,
  type RankText,
  type Ranking,
  type Ranked,
  type Reranker,
} from './passage-rank.ts'

export type LabCall = <K extends keyof LabInput>(
  actor: Principal,
  site: WorkspaceId,
  op: K,
  input: LabInput[K],
) => Promise<LabOutput[K]>

type Handlers = {
  [K in keyof LabInput]: (
    actor: Principal,
    site: WorkspaceId,
    input: LabInput[K],
  ) => Promise<LabOutput[K]>
}

function labResult<T extends object>(result: T | 'lab_not_ready' | 'lab_text_missing'): T {
  if (typeof result === 'string') throw new Fault('conflict', { reason: result })
  return result
}

async function task(tx: Tx, s: Scope, input: LabInput['task']) {
  await modules.lock(tx, s, 'agents')
  const ref = await records.suggestion(tx, s, input)
  if (!ref) throw new Fault('conflict', { reason: 'lab_gap_missing' })
  // Somebody chose this gap. The rules for suggestions nobody asked for do not apply to it.
  const suggested = (await taskWork.suggestions(tx, s)).find((row) => row.ref === ref)
  if (suggested?.finding.source === 'answer_lab') {
    const words = labWords(suggested.finding, suggested.checkedAt, await localeOf(tx, s))
    if (await evidence.deriveData(tx, s, [ref])) await taskWork.describe(tx, s, { ref }, words)
  }
  const created = await taskWork.opened(tx, s, { ref }, 'normal')
  if (created.status === 'limit') throw new Fault('limit_reached')
  // Dismissed, or another open task already covers the same change of this page.
  if (!('packageId' in created) || created.status === 'dismissed')
    throw new Fault('conflict', { reason: 'lab_gap_missing' })
  return { packageId: created.packageId }
}

function allowed(actor: Principal, op: keyof LabInput) {
  if (actor.kind === 'session') return
  // A task and a draft belong to the area that keeps them. SQL also asks for the right to read the lab.
  const area = op === 'task' ? 'actions' : op === 'draft' ? 'content' : 'ai_visibility'
  const read = op === 'list' || op === 'read' || op === 'check'
  const right = op === 'remove' ? 'delete' : op === 'reconcile' ? 'buy' : read ? 'read' : 'write'
  if (actor.area !== area || actor.right !== right || op === 'preview' || op === 'confirm')
    throw new Fault('forbidden')
}

async function present(tx: Tx, s: Scope, actor: Principal, view: LabView) {
  const canBuy =
    actor.kind === 'session' ? (await settings.preferences(tx, s)).canBuy : actor.right === 'buy'
  return { ...view, chargedCents: canBuy ? view.chargedCents : null }
}

// Run history uses the purchase ID. The lab stop command is scoped to the run.
export async function stopLabOrder(db: Database, actor: Principal, site: WorkspaceId, orderId: string) {
  return moduleCommand('visibility', db, actor, site, async (tx, s) => {
    for (let page = 1; page <= 4; page++) {
      const list = await records.list(tx, s, { page })
      for (const row of list.rows) {
        if (row.state !== 'queued' && row.state !== 'running') continue
        const view = await records.read(tx, s, { id: row.id })
        if (view?.orderId === orderId) {
          await records.stop(tx, s, { id: row.id })
          return
        }
      }
      if (page * 25 >= list.total) break
    }
    throw new Fault('not_found')
  })
}

export function answerLab(db: Database, deps?: TextDeps): LabCall {
  const purchases = labPurchases(db, deps)
  const handlers: Handlers = {
    list: (actor, site, input) =>
      moduleQuery('visibility', db, actor, site, labOutput.list, (tx, s) => records.list(tx, s, input)),
    check: (actor, site, input) =>
      moduleQuery('visibility', db, actor, site, labOutput.check, (tx, s) =>
        records.check(tx, s, input),
      ),
    read: (actor, site, input) =>
      moduleQuery('visibility', db, actor, site, labOutput.read, async (tx, s) => {
        if (actor.kind !== 'session' && !('id' in input)) throw new Fault('invalid_request')
        const row = await records.read(tx, s, input)
        return row ? present(tx, s, actor, row) : undefined
      }),
    start: (actor, site, input) =>
      moduleCommand('visibility', db, actor, site, async (tx, s, queue) => {
        if (input.target && !labAddress(input.target)) throw new Fault('invalid_request')
        if (input.own?.kind === 'text' && /<\/?[a-z][^>]*>/i.test(input.own.text)) {
          const text = labPageText(input.own.text, '')
          if (!text) throw new Fault('invalid_request')
          input = { ...input, own: { ...input.own, text } }
        }
        return present(tx, s, actor, await records.start(tx, s, queue, input))
      }),
    pick: (actor, site, input) =>
      moduleCommand('visibility', db, actor, site, async (tx, s) =>
        present(tx, s, actor, labResult(await records.pick(tx, s, input))),
      ),
    stop: (actor, site, input) =>
      moduleCommand('visibility', db, actor, site, async (tx, s) =>
        present(tx, s, actor, await records.stop(tx, s, input)),
      ),
    remove: (actor, site, input) =>
      moduleCommand('visibility', db, actor, site, (tx, s) => records.remove(tx, s, input)),
    task: (actor, site, input) =>
      moduleCommand('visibility', db, actor, site, (tx, s) => task(tx, s, input)),
    draft: (actor, site, input) =>
      moduleCommand('visibility', db, actor, site, async (tx, s) => {
        await modules.lock(tx, s, 'content')
        return labResult(await records.draft(tx, s, input))
      }),
    preview: (actor, site, input) => purchases.preview(actor, site, input),
    confirm: (actor, site, input) => purchases.confirm(actor, site, input),
    reconcile: (actor, site, input) =>
      purchaseCommand('visibility', db, actor, site, async (tx, s, queue) => {
        if (actor.kind === 'session' && !(await settings.preferences(tx, s)).canBuy)
          throw new Fault('forbidden')
        return present(tx, s, actor, await records.recover(tx, s, queue, input.orderId))
      }),
  }
  return async <K extends keyof LabInput>(
    actor: Principal,
    site: WorkspaceId,
    op: K,
    raw: LabInput[K],
  ) => {
    allowed(actor, op)
    const input = labInput[op].safeParse(raw)
    if (!input.success) throw new Fault('invalid_request')
    const result = await handlers[op](actor, site, input.data as LabInput[K])
    return labOutput[op].parse(result) as LabOutput[K]
  }
}
