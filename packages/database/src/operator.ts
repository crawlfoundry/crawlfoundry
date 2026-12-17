import { createHash, randomBytes } from 'node:crypto'
import { administer } from './admin.ts'
export { Maintenance, maintain, requireKeywordIdle } from './maintenance.ts'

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
  build: (current: ReadonlyMap<string, number>) => ProviderImport[],
) {
  return administer(url, async (db) => {
    const installed = await db.query('SELECT 1 FROM app.installation WHERE epoch::text=$1', [epoch])
    if (installed.rowCount !== 1) throw new Error('Unexpected installation')
    const rows = await db.query<{ kind: string; version: number }>(
      'SELECT kind,version FROM app.provider_setting',
    )
    const current = new Map(rows.rows.map((row) => [row.kind, row.version]))
    const results: { kind: string; issue: string }[] = []
    for (const item of build(current)) {
      const r = await db.query<{ value: string }>(
        'SELECT app.import_provider_setting($1,$2,$3::jsonb,$4,$5) AS value',
        [item.kind, item.version, JSON.stringify(item.settings), item.sealed, item.hint],
      )
      results.push({ kind: item.kind, issue: r.rows[0]?.value ?? 'conflict' })
    }
    return results
  })
}
