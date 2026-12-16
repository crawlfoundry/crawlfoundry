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
