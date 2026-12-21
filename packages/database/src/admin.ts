import { Client } from 'pg'
export async function administer<T>(url: string, run: (db: Client) => Promise<T>, mode?: 'read-only') {
  const db = new Client({ connectionString: url })
  await db.connect()
  try {
    await db.query(mode === 'read-only' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN')
    if ((await db.query("SELECT 1 WHERE current_user='cf_migrate'")).rowCount !== 1)
      throw new Error('Use the separate migration role')
    await db.query("SELECT pg_advisory_xact_lock(hashtext('cf.schema'))")
    const result = await run(db)
    await db.query('COMMIT')
    return result
  } finally {
    await db.end()
  }
}
