// The invoice check of protected measurements, per account and depth.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import type { RankDepth } from '@crawlfoundry/contracts/keyword-orders'
import { maintain } from '@crawlfoundry/database/operator'
import { z } from 'zod'
import { exampleRates } from '../keyword-orders.ts'
import { doubtSuite } from '../rank-doubt.ts'

const Evidence = z.looseObject({
  orders: z.array(z.looseObject({ ref: z.string(), valid: z.boolean().nullable() })),
})
// Pages of the depth plus the one of the protection, in USD.
const highest: [RankDepth, string, string][] = [
  [10, '0.0119', '0.0120'],
  [30, '0.0238', '0.0239'],
  [100, '0.1', '0.1001'],
]

for (const channel of ['cloud', 'selfhost'] as const)
  await test(
    'the invoice check covers measurement and protection, never the second measurement · ' + channel,
    async () => {
      await using t = await doubtSuite(exampleRates({ channel }))
      const { org, a, owner } = t.site.fixture
      await t.db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
      const terms = (await t.add(['Iris', 'Malve', 'Aster'])).map((k) => k.id)
      await t.measure(terms, { position: 3 })
      for (const [index, [depth, most, above]] of highest.entries()) {
        const term = terms[index]
        assert.ok(term)
        const { quote } = await t.measure([term], { position: 5 }, depth)
        assert.equal(quote.recheck?.quantity, 1)
        // Simulated orders are on no invoice. Only the markers change here. A Cloud
        // quote hides what the supplier charges.
        await t.db.query(
          `UPDATE jobs.keyword_order SET plan=jsonb_set(CASE WHEN $2 THEN
             jsonb_set(plan,'{quote,externalUsd}','null') ELSE plan END,'{quote,simulated}','false')
           WHERE id=$1`,
          [quote.id, channel === 'cloud'],
        )
        const valid = async (usd: string) => {
          // One lookup, so ticket and receipt carry the same amount.
          await t.db.query(
            `UPDATE jobs.keyword_order SET receipt=jsonb_set(jsonb_set(jsonb_set(receipt,
               '{tickets,0,costUsd}',to_jsonb($2::text)),'{costUsd}',to_jsonb($2::text)),
               '{costCents}',to_jsonb(ceil($2::numeric*100)::integer)) WHERE id=$1`,
            [quote.id, usd],
          )
          const { orders } = Evidence.parse(
            await maintain(t.site.urls.migrate, t.site.epoch, {
              action: 'check-invoice',
              email: 'owner@demo.example',
              organization: org,
              workspace: a,
              fromMs: Date.now() - 600000,
              untilMs: Date.now() + 600000,
            }),
          )
          // The report names an order by its hash only.
          const ref = createHash('sha256').update(quote.id).digest('hex')
          return orders.find((o) => o.ref === ref)?.valid
        }
        assert.equal(await valid(above), false, 'depth ' + String(depth))
        assert.equal(await valid(most), true, 'depth ' + String(depth))
      }
    },
  )
