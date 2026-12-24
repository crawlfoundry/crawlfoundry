import { createHash, randomBytes } from 'node:crypto'
import { ServiceMode } from '@crawlfoundry/contracts/provider-settings'
import { administer } from './admin.ts'
export { Maintenance, maintain, requireKeywordIdle } from './maintenance.ts'
export { importPaymentAccount } from './payment-import.ts'

// The installer stops admission and checks outstanding sales. The trigger
// repeats the checks under the schema lock.
async function changeMode(url: string, epoch: string, from: ServiceMode, to: ServiceMode) {
  return administer(url, async (db) => {
    const installed = await db.query<{ service_mode: string }>(
      `SELECT service_mode FROM app.installation WHERE epoch=$1 AND enabled AND NOT paused
         AND operator_id IS NOT NULL AND NOT billing.test_profile() FOR UPDATE`,
      [epoch],
    )
    const prior = installed.rows[0]?.service_mode
    if (prior === to) return
    if (prior !== from) throw new Error('Installation mode mismatch')
    await db.query('UPDATE app.installation SET paused=true WHERE epoch=$1', [epoch])
    // A former pairing buys nothing any more. Its receipts stay.
    if (to === 'selfhost')
      await db.query(
        `UPDATE billing.connect_grant SET revoked_at=billing.now_ms()
          WHERE term=1 AND price_version>1 AND revoked_at IS NULL`,
      )
    await db.query("SELECT set_config('cf.bind_service_mode',$1,true)", [to])
    await db.query('UPDATE app.installation SET service_mode=$1 WHERE epoch=$2', [to, epoch])
    await db.query('UPDATE app.installation SET paused=false WHERE epoch=$1', [epoch])
  })
}

export async function bindConnect(url: string, epoch: string, mode: 'connect-local' | 'connect-cloud') {
  if (mode !== 'connect-local' && mode !== 'connect-cloud') throw new Error('Invalid Connect side')
  return changeMode(url, epoch, 'selfhost', mode)
}
// The only way back: a buyer of the former profile becomes a normal self-host
// and connects again with a lasting link.
export const releaseConnect = (url: string, epoch: string) =>
  changeMode(url, epoch, 'connect-local', 'selfhost')

export async function issueCode(url: string, epoch: string) {
  const code = randomBytes(24).toString('base64url')
  const ticket = createHash('sha256').update(code).digest('hex')
  return administer(url, async (db) => {
    const granted = await db.query(
      `UPDATE app.installation SET setup_hash=$1,
      setup_until=floor(extract(epoch FROM clock_timestamp())*1000)+900000
      WHERE enabled AND NOT paused AND epoch=$2 AND operator_id IS NULL AND NOT EXISTS(SELECT FROM auth."user")`,
      [ticket, epoch],
    )
    if (granted.rowCount !== 1) throw new Error('Setup closed')
    await db.query(
      `INSERT INTO app.system_event(at,event) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'setup_issued')`,
    )
    return code
  })
}

export type ProviderImport = {
  kind: string
  version: number
  settings: Record<string, unknown>
  sealed: string
  hint: string | null
}
// Saves provider settings from the installation command line. The caller seals
// each secret with the installation key. Values never leave this transaction.
export async function importProviders(
  url: string,
  epoch: string,
  build: (current: ReadonlyMap<string, number>, mode: ServiceMode) => ProviderImport[],
) {
  return administer(url, async (db) => {
    const installed = await db.query<{ service_mode: string }>(
      'SELECT service_mode FROM app.installation WHERE epoch::text=$1 FOR SHARE',
      [epoch],
    )
    if (installed.rowCount !== 1) throw new Error('Unexpected installation')
    const mode = ServiceMode.parse(installed.rows[0]?.service_mode)
    const rows = await db.query<{ kind: string; version: number }>(
      'SELECT kind,version FROM app.provider_setting',
    )
    const current = new Map(rows.rows.map((row) => [row.kind, row.version]))
    const results: { kind: string; issue: string }[] = []
    for (const item of build(current, mode)) {
      if (mode !== 'selfhost' && item.kind === 'dataforseo')
        throw new Error('Direct provider unavailable')
      const r = await db.query<{ value: string }>(
        'SELECT app.import_provider_setting($1,$2,$3::jsonb,$4,$5) AS value',
        [item.kind, item.version, JSON.stringify(item.settings), item.sealed, item.hint],
      )
      results.push({ kind: item.kind, issue: r.rows[0]?.value ?? 'conflict' })
    }
    return results
  })
}
