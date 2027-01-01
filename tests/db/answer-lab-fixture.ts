// The search lab with a played gateway and a played model supplier. Nothing leaves the test.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import type { LabBuy, LabStart, LabView } from '@crawlfoundry/contracts/answer-lab'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { answerLab, processLab, runLabJob } from '@crawlfoundry/core/answer-lab'
import type { Database, LabDelivery, Principal } from '@crawlfoundry/database'
import { answerLab as records } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { briefSystem } from './company-brief-fixture.ts'

export const question = 'Was kostet die Lieferung der Gartenbank?'
export const ownText = 'Die Lieferung der Gartenbank kostet 12 Euro.'
export const labPrice = (model: string): AgentModelPrice => ({
  version: 1,
  model,
  release: model,
  route: null,
  steps: [],
  inputUsdPer1M: '1',
  outputUsdPer1M: '2',
  cacheReadUsdPer1M: '1',
  cacheWriteUsdPer1M: '1',
})

const signal = new AbortController().signal
const noPage: FetchPage = () => assert.fail('Unexpected page read')
export const deliveries = async (admin: TestSystem['admin'], run: string) =>
  (
    await admin.query<{ job: LabDelivery; state: string }>(
      `SELECT jobs.answer_lab_delivery(j) job,state FROM jobs.answer_lab j
       WHERE run_id=$1 ORDER BY created_at DESC,id`,
      [run],
    )
  ).rows
// What the worker does with the newest job of a version.
export async function deliver(
  { admin, worker }: { admin: TestSystem['admin']; worker: Database },
  run: string,
  fetch = noPage,
) {
  const [row] = await deliveries(admin, run)
  assert.ok(row)
  await runLabJob(worker, row.job, fetch, signal, false)
  return row.job
}

type Source = { id: string; quote: string }
export type Asked = {
  model: string
  tools?: unknown
  messages: { role: string; content: string }[]
  provider: { max_price: { prompt: number; completion: number } }
}
export const sourcesOf = (request: Asked) =>
  (JSON.parse(request.messages.at(-1)!.content) as { sources: Source[] }).sources
export const said = (request: Asked, content: string, cost: number | undefined = 0.001) =>
  JSON.stringify({
    id: randomUUID(),
    model: request.model,
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 40, completion_tokens: 25, cost },
  })
export const quoting = (rows: Source[]) =>
  JSON.stringify({
    sentences: rows.map(({ id, quote }) => ({ text: quote, proof: [{ passage: id, quote }] })),
  })

// A direct installation with its own model account.
export async function labSystem(resources: AsyncDisposableStack) {
  const t = resources.use(await setup())
  const { app, admin } = t
  const { owner, a } = t.fixture
  const worker = resources.adopt(await t.worker(), (db) => db.close())
  const brief = await briefSystem({ app, admin, worker, owner })
  const { play, sent, options } = brief
  const lab = answerLab(app, options)
  const asked = () => JSON.parse(sent.at(-1)!) as Asked
  play.reply = () => Promise.resolve(said(asked(), quoting(sourcesOf(asked()).slice(0, 1))))
  const step = async (times = 1) => {
    for (let i = 0; i < times; i++) await processLab(app, options, signal)
  }
  const run = (id: string, fetch?: FetchPage) => deliver({ admin, worker }, id, fetch)
  const read = (id: string, who: Principal = owner) => lab(who, a, 'read', { id })
  async function ready(change: Partial<LabStart> = {}, fetch?: FetchPage): Promise<LabView> {
    const { id } = await lab(owner, a, 'start', {
      request: randomUUID(),
      question: { text: question },
      own: { kind: 'text', text: ownText },
      ...change,
    })
    await run(id, fetch)
    return read(id)
  }
  const wish = ({ id, revision }: LabView, purpose: LabBuy['purpose'], count: number): LabBuy => ({
    ...{ id, revision, purpose, count },
  })
  const offer = async (view: LabView, purpose: LabBuy['purpose'] = 'answers', count = 3) => {
    const found = await lab(owner, a, 'preview', wish(view, purpose, count))
    assert.ok(found.previewId, JSON.stringify(found))
    return { previewId: found.previewId, maximumCents: found.maximumCents, found }
  }
  // Confirmed and handed to the server, but nothing sent.
  async function order(view: LabView, purpose: LabBuy['purpose'] = 'answers', count = 3) {
    const { previewId, maximumCents } = await offer(view, purpose, count)
    await lab(owner, a, 'confirm', { previewId, maximumCents })
    await run(view.id)
    return { orderId: previewId, maximumCents }
  }
  const held = async () =>
    (
      await admin.query<{ reserved: number }>(
        'SELECT coalesce(sum(reserved),0)::int reserved FROM billing.counter',
      )
    ).rows[0]!.reserved
  const bill = async (orderId: string) =>
    (
      await admin.query<{ maximum: number; charged: number | null; result: string | null }>(
        `SELECT maximum_cents maximum,charged_cents charged,result FROM jobs.company_brief WHERE id=$1`,
        [orderId],
      )
    ).rows[0]
  const parts = async (orderId: string) =>
    (
      await admin.query<{ part: number; state: string; reason: string | null }>(
        'SELECT part,state,reason FROM jobs.answer_lab_part WHERE job_id=$1 ORDER BY part',
        [orderId],
      )
    ).rows
  // As if the time of a lease or a page had passed.
  const lapse = (orderId: string) =>
    admin.query('UPDATE jobs.answer_lab SET lease_until=created_at WHERE id=$1', [orderId])
  const sweep = () => records.sweep(app)
  return {
    ...t,
    ...{ brief, lab, play, sent, options, worker, asked, step, run, read, ready, wish, offer, order },
    ...{ held, bill, parts, lapse, sweep, site: a },
  }
}
export type LabSystem = Awaited<ReturnType<typeof labSystem>>
