import type { Client } from 'pg'
import type { Command } from './maintenance-command.ts'
import { requireKeywordIdle } from './maintenance-status.ts'

type Book = { organization: string; digest: string }
type Resume = Extract<Command, { action: 'resume' }>

// A source can predate the handoff migration. Its balances remain locked.
// Never infer entitlement from a local budget, a cached balance or a test credit.
async function supportsBooks(db: Client) {
  return !!(
    await db.query("SELECT 1 WHERE to_regprocedure('billing.connect_book_hash(uuid)') IS NOT NULL")
  ).rowCount
}

export async function connectBooks(db: Client): Promise<Book[]> {
  if (!(await supportsBooks(db))) return []
  const result = await db.query<Book>(`
    WITH books AS MATERIALIZED (
      SELECT organization_id AS organization, billing.connect_book_hash(organization_id) AS digest
      FROM billing.connect_payment GROUP BY organization_id
    ) SELECT * FROM books WHERE digest IS NOT NULL ORDER BY organization`)
  return result.rows
}

// Run under the installation lock in the transaction disabling the source.
// A retry can recover the same reference only for the original destination.
export async function retireConnect(db: Client, target: string, enabled: boolean) {
  if (!(await supportsBooks(db))) return
  const source = await db.query<{ epoch: string }>(`
    SELECT epoch FROM app.installation WHERE NOT billing.test_profile()
    AND EXISTS (SELECT FROM billing.connect_payment)`)
  if (!source.rowCount) return
  await requireKeywordIdle(db)
  const receipt = await db.query<{ id: string }>(
    enabled
      ? `INSERT INTO app.system_event(at,event,target)
         VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'connect_retired',$1) RETURNING id`
      : "SELECT id FROM app.system_event WHERE event='connect_retired' AND target=$1",
    [target],
  )
  if (receipt.rowCount !== 1) throw new Error('Connect source already retired for another recovery')
  return { sourceEpoch: source.rows[0]!.epoch, targetEpoch: target, id: receipt.rows[0]!.id }
}

// The controller holds the source lock until this transaction commits. Recording
// the handoff neither credits the wallet nor enables a pairing or a purchase.
export async function acceptBooks(db: Client, cmd: Resume, epoch: string, books: Book[]) {
  const receipt = cmd.retiredConnect
  if (!books.length) {
    if (receipt) throw new Error('Unexpected Connect retirement')
    return
  }
  if (!receipt || epoch !== receipt.targetEpoch || epoch === receipt.sourceEpoch)
    throw new Error('Connect retirement required')
  await db.query(
    `INSERT INTO billing.connect_handoff(organization_id,source_epoch,target_epoch,retirement_id,book_hash)
     SELECT organization,$1,$2,$3,digest FROM jsonb_to_recordset($4::jsonb) AS b(organization uuid,digest text)`,
    [receipt.sourceEpoch, epoch, receipt.id, JSON.stringify(books)],
  )
}
