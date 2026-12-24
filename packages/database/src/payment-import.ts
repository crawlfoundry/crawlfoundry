import { randomUUID } from 'node:crypto'
import { administer } from './admin.ts'

export type PaymentAccountImport = {
  provider: 'polar'
  mode: 'test' | 'live'
  reference: string
  sealed: string
  hint: string
  hookSealed: string | null
}
// Stores a merchant account from the installation command line. It stays switched off
// until the operator checks it in the admin area. The caller seals both secrets.
export async function importPaymentAccount(
  url: string,
  epoch: string,
  account: PaymentAccountImport,
  replace: boolean,
) {
  const { provider, mode, reference, sealed, hint, hookSealed } = account
  return administer(url, async (db): Promise<'ok' | 'exists' | 'other_account'> => {
    const installed = await db.query('SELECT FROM app.installation WHERE epoch::text=$1 FOR SHARE', [
      epoch,
    ])
    if (installed.rowCount !== 1) throw new Error('Unexpected installation')
    const { rows } = await db.query<{ id: string; reference: string }>(
      `SELECT id,reference FROM billing.payment_account
       WHERE provider=$1 AND mode=$2 AND retired_at IS NULL FOR UPDATE`,
      [provider, mode],
    )
    // Purchases of another merchant account keep needing its key.
    if (rows[0] && rows[0].reference !== reference) return 'other_account'
    if (rows[0] && !replace) return 'exists'
    const id = rows[0]?.id ?? randomUUID()
    const now = Date.now()
    await db.query(
      rows[0]
        ? `UPDATE billing.payment_account SET sealed=$3,hint=$4,hook_sealed=coalesce($5,hook_sealed),epoch=$2,
             enabled=false,tested_at=NULL,test_outcome=NULL,version=version+1,updated_at=$6 WHERE id=$1`
        : `INSERT INTO billing.payment_account(id,epoch,sealed,hint,hook_sealed,created_at,updated_at,
             provider,mode,reference,seller,hook,version)
           VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$7,gen_random_uuid(),1)`,
      [id, epoch, sealed, hint, hookSealed, now, ...(rows[0] ? [] : [provider, mode, reference])],
    )
    await db.query(
      "INSERT INTO app.system_event(at,event,target) VALUES($1,'payment_account_saved',$2)",
      [now, id],
    )
    return 'ok'
  })
}
