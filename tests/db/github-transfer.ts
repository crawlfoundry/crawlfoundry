import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { Principal } from '@crawlfoundry/database'
import type { TestSystem } from '../setup.ts'

// The real way of a website to another organization: code, offer, acceptance.
// Returns what blocks it, or null after the transfer.
export async function transfer(
  t: TestSystem,
  from: [Principal, string],
  to: [Principal, string],
  workspaceId: string,
) {
  type Detail = { blockers: string[]; inventory: Record<string, number> } & Record<string, unknown>
  const token = createHash('sha256').update(randomUUID()).digest('hex')
  const call = (who: Principal, team: string, command: object, hash: string | null) =>
    t.app.write(who, async (tx) => {
      const info = (await tx.execute(sql`SELECT app.org_info(${team}) AS v`)).rows[0]?.v as {
        accessRevision: string
        revision: number
      }
      const r = await tx.execute(
        sql`SELECT app.site_transfer_change(${team},${info.accessRevision},${info.revision},${JSON.stringify(command)}::jsonb,${hash}) AS v`,
      )
      return r.rows[0]?.v as { action?: string; error?: string; transfer?: Detail }
    })
  // A code of a blocked attempt is still open and gets replaced.
  const previous = (
    await t.admin.query('SELECT id FROM app.site_transfer WHERE target=$1 AND token_hash IS NOT NULL', [
      to[1],
    ])
  ).rows as { id: string }[]
  assert.equal(
    (await call(...to, { action: 'issue', replace: previous[0]?.id ?? null }, token)).action,
    'issue',
  )
  const preview = await call(...from, { action: 'preview', workspaceId }, token)
  assert.ok(preview.transfer, JSON.stringify(preview))
  const { blockers, ...detail } = preview.transfer
  if (blockers.length > 0) return blockers
  const approved = ['keywords', 'metrics', 'rankings', 'audits'].filter(
    (k) => (detail.inventory[k] ?? 0) > 0,
  )
  assert.equal(
    (await call(...from, { ...detail, approved, action: 'offer', confirmed: true }, token)).action,
    'offer',
  )
  const open = (
    await t.admin.query(
      'SELECT app.transfer_detail(x,s) AS v FROM app.site_transfer x JOIN app.workspace s ON s.id=x.workspace_id WHERE s.id=$1',
      [workspaceId],
    )
  ).rows as { v: object }[]
  assert.equal(
    (await call(...to, { ...open[0]?.v, approved, action: 'accept', confirmed: true }, null)).action,
    'accept',
  )
  return null
}
