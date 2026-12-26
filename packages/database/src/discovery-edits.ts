import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// What people and programs change about the keywords of a research (research_edits.sql).
const OwnTopic = z.object({ id: z.string(), name: z.string() })

export async function editCandidates(
  tx: Tx,
  site: string,
  run: string,
  keys: readonly string[],
  { hidden, topic }: { hidden?: boolean | undefined; topic?: string | null | undefined },
) {
  if (!keys.length) return 0
  const next = sql`${hidden === undefined ? sql`c.hidden` : sql`${hidden}::boolean`},
    ${topic === undefined ? sql`c.own_topic` : sql`${topic}::text`}`
  const { rows } =
    await tx.execute(sql`UPDATE data.discovery_candidate c SET (hidden,own_topic)=ROW(${next})
    WHERE c.workspace_id=${site} AND c.run_id=${run} AND c.key=ANY(${sql.param([...keys])}::text[])
      AND (c.hidden,c.own_topic) IS DISTINCT FROM (${next}) RETURNING c.key`)
  return rows.length
}
export async function ownTopics(tx: Tx, site: string, run: string) {
  const { rows } = await tx.execute(sql`SELECT id,name FROM data.discovery_own_topic
    WHERE workspace_id=${site} AND run_id=${run} ORDER BY created_at,id`)
  return z.array(OwnTopic).parse(rows)
}
export async function addOwnTopic(
  tx: Tx,
  s: Scope,
  run: string,
  topic: { id: string; name: string },
  now: number,
) {
  await tx.execute(sql`INSERT INTO data.discovery_own_topic(run_id,workspace_id,id,name,created_at)
    VALUES(${run},${s.site},${topic.id},${topic.name},${now})`)
}
export async function renameOwnTopic(tx: Tx, site: string, run: string, id: string, name: string) {
  await tx.execute(sql`UPDATE data.discovery_own_topic SET name=${name}
    WHERE workspace_id=${site} AND run_id=${run} AND id=${id}`)
}
export async function deletedTopic(tx: Tx, run: string, id: string) {
  const { rows } = await tx.execute(sql`SELECT data.deleted_run_topic(${run},${id}) AS known`)
  return rows[0]?.known === true
}
