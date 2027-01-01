import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { workspaceQuery } from '../../packages/core/src/access.ts'
import { wallet } from '../../packages/database/src/visibility-runs.ts'
import { agreedCloud } from '../cloud-purchase.ts'

const Limit = z.object({ limitRemainingCents: z.number().nullable() })

await test('the preview counts a payment at once and keeps every limit', async () => {
  await using resources = new AsyncDisposableStack()
  const { app, cash, owner, org, a, gift } = await agreedCloud(resources)
  const preview = async (late: number) => {
    const { rows } = await cash.query<{ info: Record<string, number | null> }>(
      'SELECT billing.visibility_wallet_info($1,$2,$3) AS info',
      [a, owner.subject, Date.now() - late],
    )
    return rows[0]!.info
  }
  const before = await preview(0)
  assert.deepEqual(Object.keys(before).sort(), ['availableCents', 'limitRemainingCents', 'priceVersion'])
  await gift(300)
  // The callers round down, here by half a second.
  assert.deepEqual(await preview(500), { ...before, availableCents: before.availableCents! + 300 })
  // The monthly limit of one person counts, not only the daily one of the organization.
  await cash.query('SELECT billing.member_limit($1,$2,70)', [org, owner.subject])
  const shown = await workspaceQuery(app, owner, a, Limit.nullable(), wallet)
  assert.equal(shown?.limitRemainingCents, 70)
})
