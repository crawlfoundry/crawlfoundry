import assert from 'node:assert/strict'
import { z } from 'zod'
import type { Database } from '@crawlfoundry/database'
import type { TestSystem } from '../setup.ts'
import { value } from './connect-link-fixture.ts'

const Answer = z.object({ reply: z.object({ body: z.object({ state: z.literal('answered') }) }) })

// Hold two stored replies on the way back. A supplier call alone would not prove
// the relay had saved the answer, or that the other supplier was ever asked.
export async function crashAfterAnswers(
  own: TestSystem,
  run: (dying: Database, hold: (reply: Response) => Promise<void>) => Promise<void>,
) {
  let ended = false
  const dying = new Proxy(own.app, {
    get: (target, name) => {
      const found: unknown = Reflect.get(target, name)
      return typeof found !== 'function'
        ? found
        : (...values: unknown[]) =>
            ended
              ? Promise.reject(new Error('stopped'))
              : (Reflect.apply(found, target, values) as unknown)
    },
  })
  const both = Promise.withResolvers<boolean>()
  let answers = 0
  const hold = async (reply: Response) => {
    if (!reply.ok || !Answer.safeParse(await reply.clone().json()).success) return
    if (++answers === 2) both.resolve(true)
    await both.promise
    ended = true
  }
  // Only these two questions can be in flight when the process loses its database.
  const parallel = await value<number>(
    own.admin,
    "parallel FROM jobs.supplier_lane WHERE supplier='connect'",
  )
  const setParallel = (n: number) =>
    own.admin.query("UPDATE jobs.supplier_lane SET parallel=$1 WHERE supplier='connect'", [n])
  await setParallel(2)
  const timeout = setTimeout(() => both.resolve(false), 30_000)
  try {
    await run(dying, hold)
    assert.equal(answers, 2)
    assert.equal(await both.promise, true, 'both answers must arrive before either one returns')
  } finally {
    clearTimeout(timeout)
    both.resolve(false)
    await setParallel(parallel)
  }
  const { rows } = await own.admin.query<{ batch: string; id: string; seller: string }>(
    `SELECT q.run_id AS batch,q.answer_run_id AS id,v.seller FROM jobs.visibility_ask q
      LEFT JOIN billing.connect_answer a ON a.ref=q.answer_run_id
      LEFT JOIN billing.connect_visibility v ON v.order_id=a.order_id
      WHERE q.state='sending' ORDER BY v.seller`,
  )
  assert.deepEqual(
    rows.map((r) => r.seller),
    ['dataforseo', 'openrouter'],
  )
  assert.equal(rows[0]!.batch, rows[1]!.batch)
  const delivered = () =>
    value<number>(
      own.admin,
      `count(*)::int FROM jobs.visibility_ask q JOIN app.provider_usage u ON u.id=q.answer_run_id
        WHERE q.state='delivered' AND q.answer_run_id=ANY($1::uuid[]) AND u.cost_cents IS NOT NULL`,
      [rows.map((r) => r.id)],
    )
  return { batch: rows[0]!.batch, sending: rows.length, delivered }
}
