import { priceRefresh } from './agent-model-refresh.ts'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import type { PartReply } from '@crawlfoundry/contracts/connect-link'
import { Proposal, UnreadablePage, type AnalysisReason } from '@crawlfoundry/contracts/website-knowledge'
import { providerSettings, websiteKnowledge as records, type Database } from '@crawlfoundry/database'
import { digest } from './access.ts'
import { decimal, units } from './amount.ts'
import {
  changedQuotes,
  groupSize,
  knowledgeRequest,
  matchQuotes,
  safeText,
  verifiedStatements,
  visibleText,
  type Page,
} from './knowledge-text.ts'
import { withinPageBudget } from './page-parser.ts'
import { collectText } from './connect-texts.ts'
import { RelayUnavailable } from './connect-relay/client.ts'
import { textCharge, type TextDeps } from './model-texts.ts'
import { platformGateway, platformProvider, usageUsd } from './providers/agent-models.ts'

export { knowledgeRequest } from './knowledge-text.ts'

// The beginning of a page says what it is about. Only this part is sent and only this part counts
// for the question whether a page has changed.
const pageChars = 5500

const Delivery = z.union([z.strictObject({ path: z.string(), text: z.string() }), UnreadablePage])
type Delivery = z.infer<typeof Delivery>

// Only the fetch worker and the server holding this lease know the generation.
// NOTIFY has a payload limit of 8000 bytes and is visible to other listeners.
const key = (generation: string) => createHash('sha256').update(generation).digest()
function packets(generation: string, pages: Delivery[]) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(generation), nonce)
  const body = Buffer.concat([cipher.update(JSON.stringify(pages)), cipher.final()])
  const encoded = Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64')
  const parts = encoded.match(/.{1,7400}/g) ?? []
  return parts.map((part, index) => JSON.stringify([digest(generation), index, parts.length, part]))
}

// The server waits four minutes. Slow pages count as not reached after three.
export async function readKnowledgePages(
  db: Database,
  fetch: FetchPage,
  signal: AbortSignal,
  patience = 180_000,
) {
  const group = signal.aborted ? null : await records.fetchGroup(db)
  if (!group) return false
  const { id, site, org, origin, paths, generation } = group
  const pages: Delivery[] = []
  const until = Date.now() + patience
  for (const path of paths) {
    if (signal.aborted) return false
    const allowed = () => records.allowed(db, group, false)
    if (Date.now() > until || !(await allowed())) break
    const result = await fetch(
      {
        run: id,
        origin,
        path,
        binding: { kind: 'public', organizationId: org, workspaceId: site, approvalId: id },
      },
      AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      allowed,
    )
    if (result.ok && result.status === 200 && result.path === path) {
      const text = withinPageBudget(() => visibleText(result.html))
      pages.push(text === null ? { path, reason: 'oversize' } : { path, text })
    } else
      pages.push({
        path,
        reason: !result.ok ? result.reason : result.path !== path ? 'redirect' : 'unreachable',
      })
  }
  if (!signal.aborted) await records.deliver(db, packets(generation, pages))
  return true
}

const Packet = z.tuple([z.string(), z.int().min(0).max(299), z.int().positive().max(300), z.string()])
const Stop = z.tuple([z.string(), z.literal('stop')])
function receiver(generation: string, resolve: (pages: Delivery[] | null) => void) {
  const parts = new Map<number, string>()
  const name = digest(generation)
  return (payload: string) => {
    try {
      const raw: unknown = JSON.parse(payload)
      // Cancelled or no longer allowed (jobs.release_knowledge).
      if (Stop.safeParse(raw).data?.[0] === name) return resolve(null)
      const [tag, index, length, part] = Packet.parse(raw)
      if (tag !== name || index >= length) return
      parts.set(index, part)
      if (parts.size !== length) return
      const data = Buffer.from(Array.from({ length }, (_, i) => parts.get(i)).join(''), 'base64')
      const decipher = createDecipheriv('aes-256-gcm', key(generation), data.subarray(0, 12))
      decipher.setAuthTag(data.subarray(12, 28))
      const plain = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()])
      resolve(z.array(Delivery).max(10).parse(JSON.parse(plain.toString())))
    } catch {
      // Ignore unrelated or unauthenticated notifications.
    }
  }
}

// A paid answer must not get lost to a short failure of the database. Storing it twice is harmless.
async function finish(db: Database, group: records.Group, batch: records.Batch) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await records.finish(db, group, batch)
    } catch (error) {
      if (attempt === 4) throw error
      await delay(attempt * 500)
    }
  }
}

function receivedPages(paths: string[], pages: Delivery[]) {
  const reached: Page[] = []
  const unreadable: z.infer<typeof UnreadablePage>[] = []
  for (const path of paths) {
    const page = pages.find((item) => item.path === path)
    if (page && 'text' in page) reached.push(page)
    else unreadable.push({ path, reason: page ? page.reason : 'interrupted' })
  }
  return { reached, unreadable }
}

type Reason = z.infer<typeof AnalysisReason>
function fitPages(plan: records.Plan, changed: Page[]) {
  const request = () => knowledgeRequest(plan.price.model, changed, plan.language)
  while (Buffer.byteLength(JSON.stringify(request())) > groupSize.chars / 3) {
    const longest = changed.reduce((a, b) => (b.text.length > a.text.length ? b : a))
    longest.text = longest.text.slice(0, -500).toWellFormed()
  }
  return request()
}

// The relay verifies the quotes. Keep only page hashes and local comparisons across a restart.
async function connected(
  db: Database,
  deps: TextDeps,
  group: records.Group,
  pages: Page[],
  detail: records.Dispatch,
) {
  const { id: operation, plan, stop, dispatch } = group
  const link = plan.connect!
  const part = 1 + Math.floor(group.processed / 10)
  const done = async (reason: Reason | null, answer?: Proposal[]) => {
    const gone = group.quotes.filter(({ id }) => detail.gone.includes(id))
    const ended = await finish(db, group, {
      ...detail,
      reason,
      busy: false,
      ...(answer
        ? matchQuotes(gone, detail.found, answer)
        : { items: [], gone: [], found: [], fingerprints: {} }),
      usd: '0',
      total: { usd: '0', chargedCents: 0, supplierCents: 0 },
      spared: 0,
    })
    if (ended) {
      const client = await deps.connect?.textClient(link.grantId, true)
      if (client) await collectText(db, client, operation, 'saved')
    }
  }
  if (!dispatch && (stop || !pages.length)) return done(stop === 'cancelled' ? null : stop)
  const client = await deps.connect?.textClient(link.grantId, !!dispatch)
  if (!client) return dispatch ? undefined : done('no_access')
  let reply: PartReply = { state: 'pending' }
  if (!dispatch) {
    fitPages(plan, pages)
    if (!group.receipts.length) {
      const opened = await client.open({
        operation,
        product: 'text',
        supplier: 'openrouter',
        usd: link.usd,
        maximumCents: plan.maximumCents,
        priceVersion: link.priceVersion,
      })
      if (opened.state !== 'open') return done('no_access')
    }
    if (!(await records.dispatch(db, group, detail))) return done('no_access')
    reply = await client.sendText(
      operation,
      'text/knowledge',
      {
        language: plan.language,
        model: plan.price.model,
        priceHash: plan.binding,
        data: pages,
      },
      part,
    )
  }
  const allowed = () => records.mayCollect(db, group)
  for (let attempt = 0; reply.state === 'pending' && attempt < (dispatch ? 2 : 1); attempt++) {
    if (!(await allowed())) return done('no_access')
    reply = await client.part({ action: 'fetch', operation, part }, allowed)
  }
  if (reply.state === 'pending') return
  if (reply.state === 'lost') return done('unknown_receipt')
  if (reply.state === 'refused') return done(reply.reason === 'unknown' ? 'interrupted' : 'no_access')
  if (reply.state === 'failed' && reply.free && reply.reason) return done(reply.reason)
  if (reply.state !== 'answered') return done('invalid_response')
  let items: Proposal[]
  try {
    items = z.array(Proposal).max(50).parse(JSON.parse(reply.answer))
  } catch {
    return done('invalid_response')
  }
  if (items.some(({ page, quote }) => !page || !quote || !detail.fingerprints[page]))
    return done('invalid_response')
  return done(null, items)
}

async function evaluate(db: Database, deps: TextDeps, group: records.Group, pages: Delivery[]) {
  const { plan, receipts } = group
  const paths = plan.paths.slice(group.processed, group.processed + 10)
  const { reached, unreadable } = receivedPages(paths, pages)
  const fingerprints: Record<string, string> = {}
  const changed: Page[] = []
  let reused = 0
  let short = 0
  for (const { path, text } of reached) {
    const part = safeText(text).slice(0, pageChars).toWellFormed()
    if (part.length < 10) {
      unreadable.push({ path, reason: 'no_text' })
      short++
      continue
    }
    const hash = digest(part)
    if (hash === group.known[path]) reused++
    else {
      fingerprints[path] = hash
      changed.push({ path, text: part })
    }
  }
  if (plan.connect) {
    const { gone, found } = changedQuotes(group.quotes, reached, [])
    const detail = group.dispatch ?? {
      fingerprints,
      reused,
      short,
      unreadable,
      skipped: unreadable.length,
      gone,
      found,
    }
    try {
      return await connected(db, deps, group, changed, detail)
    } catch (error) {
      // The next lease can only fetch a sent part. Upkeep collects a missing final receipt.
      if (!(error instanceof RelayUnavailable)) throw error
      return
    }
  }
  const spent = receipts.reduce((sum, cost) => sum + units(cost), 0n)
  const charge = (usd: string) =>
    textCharge(plan.payer === 'wallet' ? 'cloud' : 'selfhost', plan.rate, usd, plan)
  const done = (reason: Reason | null, usd: string | null, answer?: Proposal[], busy = false) => {
    const total = usd === null ? null : charge(decimal(spent + units(usd)))
    // In the Cloud the balance pays only for a usable text.
    const spared = plan.payer === 'wallet' ? charge(decimal(spent)) : total
    return finish(db, group, {
      ...{ reason, usd, total, busy, reused },
      ...(answer ? changedQuotes(group.quotes, reached, answer) : { items: [], gone: [] }),
      fingerprints: answer ? fingerprints : {},
      short,
      unreadable,
      skipped: unreadable.length,
      spared: spared?.chargedCents ?? 0,
    })
  }
  if (group.stop === 'unknown_receipt') return done('unknown_receipt', null)
  if (group.stop === 'no_access' || group.stop === 'interrupted') return done(group.stop, '0')
  if (!changed.length) return done(null, '0')
  await deps.hub.refresh()
  const account = deps.hub.profile().ai.openrouter
  if (!account || digest(JSON.stringify(providerSettings.priceBinding(account))) !== plan.binding)
    return done('no_access', '0')
  const gateway = platformGateway(() => deps.hub.profile(), deps.send, priceRefresh(db.entry, deps.send))
  const { price } = plan
  const opened = gateway.open({ provider: platformProvider, model: price.model, price })
  if (!opened) return done('no_access', '0')
  const result = await opened.client
    .chat(fitPages(plan, changed), () => records.allowed(db, group, true))
    .catch(() => ({ ok: false as const, confirmedUnbilled: false, busy: false, reason: undefined }))
  if (!result.ok) {
    if (!result.confirmedUnbilled) return done('unknown_receipt', null)
    if (result.reason === 'model_price') return done(result.reason, '0')
    return result.busy ? done('interrupted', '0', undefined, true) : done('no_access', '0')
  }
  const usd = result.usage ? usageUsd(price, result.usage) : null
  const answer = result.toolCalls.length ? null : verifiedStatements(result.text, changed)
  return answer ? done(null, usd, answer) : done('invalid_response', usd)
}

// A lost lease before dispatch is retried. After dispatch a missing receipt is never retried.
export async function processKnowledge(db: Database, deps: TextDeps, signal: AbortSignal) {
  if (signal.aborted || !db.listenKnowledge) return
  const listen = db.listenKnowledge
  const waiting = Promise.withResolvers<Delivery[] | null>()
  let close: (() => Promise<void>) | undefined
  const interrupt = () => waiting.resolve(null)
  const timeout = setTimeout(interrupt, 240000)
  signal.addEventListener('abort', interrupt)
  try {
    const group = await records.next(db, async ({ generation }) => {
      close = await listen(receiver(generation, waiting.resolve))
    })
    if (!group) return
    const pages = group.stop ? [] : await waiting.promise
    if (pages && !signal.aborted) await evaluate(db, deps, group, pages)
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', interrupt)
    await close?.()
  }
}
