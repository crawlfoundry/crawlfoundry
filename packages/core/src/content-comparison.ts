import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  comparisonInput,
  comparisonOutput,
  type ComparisonInput,
  type ComparisonOutput,
  type ComparisonView,
} from '@crawlfoundry/contracts/content-comparison'
import {
  admissions,
  content,
  contentComparison as records,
  evidence,
  modules,
  taskWork,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { honest } from './comparison-honest.ts'
import { closestPages } from './closest-pages.ts'
import { inventory } from './content.ts'
import { logged } from './log.ts'
import { noCrawler } from './fault.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { labAddress } from './page-reading.ts'

export { comparisonOrders } from './comparison-orders.ts'
export { processComparisonText } from './comparison-text.ts'
export {
  runComparisonJob,
  maintainComparisons,
  type ComparisonOrders,
  type ComparisonText,
} from './content-comparison-jobs.ts'

type Operation = keyof ComparisonInput
export type ComparisonCall = <K extends Operation>(
  actor: Principal,
  site: WorkspaceId,
  operation: K,
  input: ComparisonInput[K],
) => Promise<ComparisonOutput[K]>
type Handlers = {
  [K in Operation]: (
    actor: Principal,
    site: WorkspaceId,
    input: ComparisonInput[K],
  ) => Promise<ComparisonOutput[K]>
}

// T4 owns price, acceptance and order cancellation. Cancel only unsent operations,
// under the same locks as dispatch. Sent operations still need a receipt.
export type ComparisonPurchases = Pick<Handlers, 'preview' | 'start' | 'retry' | 'own'> & {
  resume?(actor: Principal, site: WorkspaceId, view: ComparisonView): Promise<void>
  cancel(tx: Tx, scope: Scope, id: string): Promise<void>
}

// Called inside the purchase transaction. Never give the worker ambient access to Search Console.
export async function admitComparison(
  tx: Tx,
  s: Scope,
  queue: Database['queue'],
  admission: records.Admission,
) {
  const { action } = admission
  const previous =
    action.action === 'start' ? action : await records.read(tx, s, 'read', { id: action.id })
  const chosen = action.action === 'own' ? action.url : previous.ownChoice
  if (chosen && !labAddress(chosen)) throw new Fault('invalid_request')
  const site = chosen ? null : await inventory(tx, s)
  const selection = site
    ? {
        hasInventory: !!(site.basis.audit || site.basis.search),
        candidates: closestPages(site, previous.phrase),
      }
    : undefined
  const accepted = await records.admit(tx, s, queue, admission, selection)
  if (accepted.created) {
    const refusal = await admissions.siteCrawlRefusal(tx, s, 'content')
    if (refusal) throw refusal === 'not_configured' ? noCrawler() : new Fault(refusal)
  }
  return accepted
}

function draft(stored: ComparisonView, topics: string[]) {
  const view = honest(stored)
  const { result } = view
  if (!result || !view.finishedAt) throw new Fault('conflict')
  const missing = new Set<string>()
  const blocks = topics.map((id) => {
    const topic = result.topics.find((item) => item.id === id)
    const draft = result.drafts.find((item) => item.topic === id)
    if (!topic || !draft) throw new Fault('not_found')
    const body = draft.parts
      .map((part) => {
        if ('text' in part) return part.text
        if ('fact' in part) return part.value
        const value = view.entries[part.gap]
        if (typeof value === 'string' && value.trim()) return value
        missing.add(part.gap)
        return '[' + part.label + ']'
      })
      .join('')
    return topic.question + '\n\n' + body
  })
  const text = blocks.join('\n\n')
  if (text.length > 150_000) throw new Fault('limit_reached')
  const target = 'url' in result.own ? result.own.url : null
  return { title: view.phrase, text, target, missing: [...missing] }
}

// The question belongs to content and its task to the Action Center. A connection needs both rights,
// and each step runs under the one it belongs to.
async function task(tx: Tx, s: Scope, { id, topic }: ComparisonInput['task']) {
  const center = async <T>(work: (part: Tx) => Promise<T>) => {
    const done = await content.inArea(tx, s, 'actions', work, 'write')
    if (!done) throw new Fault('forbidden')
    return done.value
  }
  await center((part) => modules.lock(part, s, 'agents'))
  const view = await records.read(tx, s, 'read', { id })
  const { missing } = draft(view, [topic])
  if (missing.length)
    throw new Fault('invalid_request', {
      fields: missing.map((key) => ({ path: 'entries.' + key, issue: 'required' })),
    })
  const ref = await records.taskRef(tx, s, id, topic)
  // Somebody chose this question. The rules for suggestions nobody asked for do not apply to it.
  await evidence.deriveData(tx, s, [ref])
  const created = await center((part) => taskWork.opened(part, s, { ref }, 'normal'))
  if (created.status === 'limit') throw new Fault('limit_reached')
  // Somebody declined this question or put it off.
  if (!('packageId' in created) || created.status === 'dismissed') throw new Fault('conflict')
  return { packageId: created.packageId }
}

function authorize(actor: Principal, op: Operation) {
  if (actor.kind === 'session') return
  const read = op === 'list' || op === 'read'
  const buy = op === 'preview' || op === 'start' || op === 'retry' || op === 'own'
  const right = buy ? 'buy' : read ? 'read' : op === 'remove' ? 'delete' : 'write'
  if (actor.area !== 'content' || actor.right !== right) throw new Fault('forbidden')
}

export function contentComparison(db: Database, purchases?: ComparisonPurchases): ComparisonCall {
  function orders() {
    if (!purchases) throw new Fault('not_configured')
    return purchases
  }
  const handlers: Handlers = {
    list: (actor, site, input) =>
      moduleQuery('content', db, actor, site, comparisonOutput.list, (tx, s) =>
        records.read(tx, s, 'list', input),
      ),
    read: (actor, site, input) => {
      if (actor.kind !== 'session' && !('id' in input)) throw new Fault('invalid_request')
      return moduleQuery('content', db, actor, site, comparisonOutput.read, (tx, s) =>
        records.read(tx, s, 'read', input),
      )
    },
    preview: (actor, site, input) => orders().preview(actor, site, input),
    start: (actor, site, input) => orders().start(actor, site, input),
    retry: (actor, site, input) => orders().retry(actor, site, input),
    own: (actor, site, input) => orders().own(actor, site, input),
    stop: (actor, site, input) =>
      moduleCommand('content', db, actor, site, async (tx, s) => {
        const current = await records.read(tx, s, 'read', input)
        if (current.finishedAt !== null) return current
        const view = await records.change(tx, s, 'stop', input)
        if (!purchases || view.state !== 'stopped') return view
        await purchases.cancel(tx, s, input.id)
        return records.read(tx, s, 'read', input)
      }),
    remove: (actor, site, input) =>
      moduleCommand('content', db, actor, site, async (tx, s) => {
        const result = await records.change(tx, s, 'remove', input)
        if (result.removed) await purchases?.cancel(tx, s, input.id)
        return result
      }),
    fill: (actor, site, input) =>
      moduleCommand('content', db, actor, site, (tx, s) => records.change(tx, s, 'fill', input)),
    draft: (actor, site, { id, topics }) =>
      moduleQuery('content', db, actor, site, comparisonOutput.draft, async (tx, s) =>
        draft(await records.read(tx, s, 'read', { id }), topics),
      ),
    task: (actor, site, input) =>
      moduleCommand('content', db, actor, site, (tx, s) => task(tx, s, input)),
  }
  return async <K extends Operation>(
    actor: Principal,
    site: WorkspaceId,
    op: K,
    raw: ComparisonInput[K],
  ) => {
    authorize(actor, op)
    const input = comparisonInput[op].safeParse(raw)
    if (!input.success) throw new Fault('invalid_request')
    const result = await handlers[op](actor, site, input.data as ComparisonInput[K])
    if (op === 'read' || op === 'start' || op === 'own' || op === 'retry') {
      const view = comparisonOutput.read.parse(result)
      if (actor.kind === 'session' || actor.right === 'buy')
        await purchases?.resume?.(actor, site, view).catch(logged('comparison.interrupted'))
    }
    const output = comparisonOutput[op].parse(result)
    return ('parts' in output ? honest(output) : output) as ComparisonOutput[K]
  }
}
