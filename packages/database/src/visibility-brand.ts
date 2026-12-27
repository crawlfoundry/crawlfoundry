import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Revision } from '@crawlfoundry/contracts/access'
import { DocumentId, DocumentTitle, Prompt } from '@crawlfoundry/contracts/documents'
import { BrandSpelling, Topic } from '@crawlfoundry/contracts/visibility'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// The spellings of the own brand and the topics of the questions (visibility_brands.sql, topic_marks.sql).
// Row security repeats who may read and change them.

const n = z.coerce.number().int().nonnegative()
const Stored = z.object({
  names: BrandSpelling.shape.names,
  excludes: BrandSpelling.shape.excludes,
  version: Revision,
  updatedAt: z.coerce.number().int().positive(),
})
export async function read(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT b.names,b.excludes,b.version,b.updated_at AS "updatedAt"
    FROM data.visibility_brand b WHERE b.workspace_id=${s.site}`)
  return Stored.nullable().parse(rows[0] ?? null)
}
export async function spelling(tx: Tx, s: Scope): Promise<BrandSpelling | null> {
  const found = await read(tx, s)
  return found && { names: found.names, excludes: found.excludes }
}

const texts = (list: readonly string[]) =>
  sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))`
// False when somebody else changed them in the meantime.
export async function save(tx: Tx, s: Scope, version: number | null, value: BrandSpelling) {
  const { rowCount } =
    version === null
      ? await tx.execute(sql`INSERT INTO data.visibility_brand(workspace_id,names,excludes,updated_at)
          VALUES (${s.site},${texts(value.names)},${texts(value.excludes)},${Date.now()}) ON CONFLICT DO NOTHING`)
      : await tx.execute(sql`UPDATE data.visibility_brand SET names=${texts(value.names)},excludes=${texts(value.excludes)},
          version=version+1,updated_at=${Date.now()} WHERE workspace_id=${s.site} AND version=${version}`)
  return rowCount === 1
}

// Stored answers a change of the spellings still has to reach.
export async function waiting(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT count(*) AS waiting FROM data.visibility_answer a
    LEFT JOIN data.visibility_recount c ON c.workspace_id=a.workspace_id WHERE a.workspace_id=${s.site}
      AND (a.counted_at IS NULL OR (c.workspace_id IS NOT NULL AND (c.reached IS NULL OR a.answer>c.reached)))`)
  return z.object({ waiting: n }).parse(rows[0]).waiting
}

export async function questionBrands(tx: Tx, s: Scope) {
  const { rows } =
    await tx.execute(sql`SELECT (array_agg(d.body->>'brand' ORDER BY d.updated_at DESC))[1] AS brand,count(*) AS questions
    FROM data.document d WHERE d.workspace_id=${s.site} AND d.kind='prompt' GROUP BY lower(btrim(d.body->>'brand'))
    ORDER BY 2 DESC,1 LIMIT 100`)
  return z.array(z.object({ brand: Prompt.shape.brand, questions: n })).parse(rows)
}

const Question = z.object({
  id: DocumentId,
  version: Revision,
  title: DocumentTitle,
  body: Prompt,
})
export async function questions(tx: Tx, s: Scope, prompts?: readonly DocumentId[]) {
  const { rows } = await tx.execute(sql`SELECT d.id,d.version,d.title,d.body
    FROM data.document d WHERE d.workspace_id=${s.site} AND d.kind='prompt'
      ${prompts ? sql`AND d.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(prompts)}::jsonb))` : sql``}`)
  return z.array(Question).parse(rows)
}
export async function mayAddQuestions(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT app.channel()='app'
    OR app.grant_allows(${s.site},'ai_visibility','write') AS allowed`)
  return rows[0]?.allowed === true
}

export async function watched(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT count(*) AS watched FROM data.document d
    WHERE d.workspace_id=${s.site} AND d.kind='prompt' AND d.body->>'tracked'='true'`)
  return z.object({ watched: n }).parse(rows[0]).watched
}

// The stored spelling of a topic, whatever case it is asked in.
export async function topic(tx: Tx, s: Scope, name: string) {
  const { rows } = await tx.execute(sql`SELECT t.topic FROM data.visibility_topic t
    WHERE t.workspace_id=${s.site} AND lower(t.topic)=lower(${name}) LIMIT 1`)
  return z.string().optional().parse(rows[0]?.topic)
}
export async function assign(tx: Tx, s: Scope, prompts: readonly DocumentId[], topic: string | null) {
  const list = sql`(SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(prompts)}::jsonb))`
  if (topic === null)
    await tx.execute(
      sql`DELETE FROM data.visibility_topic WHERE workspace_id=${s.site} AND prompt IN ${list}`,
    )
  else
    await tx.execute(sql`INSERT INTO data.visibility_topic(workspace_id,prompt,topic)
      SELECT ${s.site},x.value,${topic} FROM ${list} x ON CONFLICT (workspace_id,prompt) DO UPDATE SET topic=excluded.topic`)
}
const Moved = z.array(z.object({ prompt: DocumentId }))
const moved = (rows: unknown) => Moved.parse(rows).map(({ prompt }) => prompt)
// The questions that moved. With an existing name both topics become one.
export async function rename(tx: Tx, s: Scope, from: string, to: string) {
  const { rows } = await tx.execute(sql`UPDATE data.visibility_topic SET topic=${to}
    WHERE workspace_id=${s.site} AND lower(topic)=lower(${from}) RETURNING prompt`)
  return moved(rows)
}
export async function clear(tx: Tx, s: Scope, topic: string) {
  const { rows } = await tx.execute(sql`DELETE FROM data.visibility_topic
    WHERE workspace_id=${s.site} AND lower(topic)=lower(${topic}) RETURNING prompt`)
  return moved(rows)
}
// The topics these questions have now. One without a topic is missing.
export async function assigned(tx: Tx, s: Scope, prompts: readonly DocumentId[]) {
  const { rows } = await tx.execute(sql`SELECT t.prompt,t.topic FROM data.visibility_topic t
    WHERE t.workspace_id=${s.site} AND t.prompt IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(prompts)}::jsonb))`)
  return new Map(
    z
      .array(z.object({ prompt: DocumentId, topic: z.string() }))
      .parse(rows)
      .map((row) => [row.prompt, row.topic]),
  )
}
// Which of these topics somebody marked as important.
export async function marked(tx: Tx, s: Scope, topics: readonly string[]) {
  const { rows } =
    await tx.execute(sql`SELECT x.value AS topic FROM jsonb_array_elements_text(${JSON.stringify(topics)}::jsonb) x
    JOIN data.visibility_topic_mark m ON m.workspace_id=${s.site} AND m.name=lower(x.value)`)
  return z
    .array(z.object({ topic: z.string() }))
    .parse(rows)
    .map(({ topic }) => topic)
}
// Marks them or takes the mark off. The topics for which that changed something.
export async function mark(tx: Tx, s: Scope, topics: readonly string[], important: boolean) {
  const change = important
    ? sql`INSERT INTO data.visibility_topic_mark(workspace_id,name) SELECT ${s.site},g.name FROM given g
        ON CONFLICT DO NOTHING RETURNING name`
    : sql`DELETE FROM data.visibility_topic_mark
        WHERE workspace_id=${s.site} AND name IN (SELECT g.name FROM given g) RETURNING name`
  const { rows } =
    await tx.execute(sql`WITH given AS (SELECT DISTINCT ON (lower(value)) value AS topic,lower(value) AS name
      FROM jsonb_array_elements_text(${JSON.stringify(topics)}::jsonb)),changed AS (${change})
    SELECT g.topic FROM given g JOIN changed c ON c.name=g.name ORDER BY g.name`)
  return z
    .array(z.object({ topic: Topic }))
    .parse(rows)
    .map(({ topic }) => topic)
}
// Every topic with all its questions, watched or not.
export async function topicNames(tx: Tx, s: Scope) {
  const { rows } =
    await tx.execute(sql`SELECT t.topic,count(*) AS questions,EXISTS(SELECT FROM data.visibility_topic_mark m
      WHERE m.workspace_id=${s.site} AND m.name=lower(t.topic)) AS important
    FROM data.visibility_topic t JOIN data.document d
      ON d.workspace_id=t.workspace_id AND d.id=t.prompt AND d.kind='prompt'
    WHERE t.workspace_id=${s.site} GROUP BY t.topic ORDER BY lower(t.topic)`)
  return z.array(z.object({ topic: Topic, questions: n, important: z.boolean() })).parse(rows)
}
