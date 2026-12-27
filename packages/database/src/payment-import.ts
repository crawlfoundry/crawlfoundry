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
// Check the selected product outside the write transaction.
export async function importPaymentAccount(
  url: string,
  epoch: string,
  account: PaymentAccountImport,
  replace: boolean,
  checkProduct: (product: string) => Promise<boolean>,
) {
  const { provider, mode, reference, sealed, hint, hookSealed } = account
  const product = replace
    ? await administer(
        url,
        async (db) => {
          const { rows } = await db.query<{ product: string | null }>(
            `SELECT product FROM billing.payment_account WHERE provider=$1 AND mode=$2 AND reference=$3`,
            [provider, mode, reference],
          )
          return rows[0]?.product ?? null
        },
        'read-only',
      )
    : null
  if (product && !(await checkProduct(product))) return 'failed' as const
  return administer(
    url,
    async (db): Promise<'ok' | 'active' | 'failed' | 'exists' | 'other_account'> => {
      const installed = await db.query('SELECT FROM app.installation WHERE epoch::text=$1 FOR SHARE', [
        epoch,
      ])
      if (installed.rowCount !== 1) throw new Error('Unexpected installation')
      await db.query("SELECT pg_advisory_xact_lock(hashtext('cf.payment.account'),hashtext($1))", [
        provider + mode,
      ])
      const { rows } = await db.query<{
        id: string
        reference: string
        product: string | null
        active: boolean
      }>(
        `SELECT id,reference,product,enabled AND epoch=$3 AS active FROM billing.payment_account
       WHERE provider=$1 AND mode=$2 AND (retired_at IS NULL OR reference=$4)
       ORDER BY retired_at NULLS FIRST LIMIT 1 FOR UPDATE`,
        [provider, mode, epoch, reference],
      )
      // Purchases of another merchant account keep needing its key.
      if (rows[0] && rows[0].reference !== reference) return 'other_account'
      if (rows[0] && !replace) return 'exists'
      if (rows[0] && rows[0].product !== product) return 'failed'
      const id = rows[0]?.id ?? randomUUID()
      const now = Date.now()
      await db.query(
        rows[0]
          ? `UPDATE billing.payment_account SET sealed=$3,hint=$4,
             hook_sealed=coalesce($5,CASE WHEN epoch=$2 THEN hook_sealed END),epoch=$2,
             enabled=enabled AND epoch=$2,retired_at=NULL,hook_verified_at=NULL,hook_origin=NULL,write_proven=false,
             tested_at=CASE WHEN product IS NOT NULL THEN $6::bigint END,
             test_outcome=CASE WHEN product IS NOT NULL THEN 'ok' END,test_reason=NULL,version=version+1,updated_at=$6 WHERE id=$1`
          : `INSERT INTO billing.payment_account(id,epoch,sealed,hint,hook_sealed,created_at,updated_at,
             provider,mode,reference,seller,hook,version)
           VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$7,gen_random_uuid(),1)`,
        [id, epoch, sealed, hint, hookSealed, now, ...(rows[0] ? [] : [provider, mode, reference])],
      )
      await db.query(
        "INSERT INTO app.system_event(at,event,target) VALUES($1,'payment_account_saved',$2)",
        [now, id],
      )
      return rows[0]?.active ? 'active' : 'ok'
    },
  )
}
