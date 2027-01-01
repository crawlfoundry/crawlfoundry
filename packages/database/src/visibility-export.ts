import { and, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { DocumentId, Prompt, RecordedAnswer, visibleAnswer } from '@crawlfoundry/contracts/documents'
import { answerExportPage, AnswerExportRow } from '@crawlfoundry/contracts/visibility-export'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { documents as d } from './schema.ts'

const Outcome = AnswerExportRow.pick({
  id: true,
  prompt: true,
  question: true,
  provider: true,
  model: true,
  origin: true,
  state: true,
  reason: true,
  mentioned: true,
})
  .extend({ at: z.coerce.number().int().positive() })
  // The same rows carry their total.
  .strip()
const Total = z.object({ total: z.coerce.number().int().nonnegative() }).optional()

export async function outcomes(
  tx: Tx,
  s: Scope,
  q: {
    prompts?: DocumentId[] | undefined
    source?: VisibilityProvider | undefined
    upto: number
    page: number
  },
) {
  const { rows } = await tx.execute(sql`SELECT * FROM data.visibility_outcomes(${s.site},
    ${q.prompts ? sql`ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(q.prompts)}::jsonb))` : sql`NULL::uuid[]`},
    ${q.source ?? null}::text,${q.upto}::bigint,${answerExportPage}::integer,${(q.page - 1) * answerExportPage}::integer)`)
  return { total: Total.parse(rows[0])?.total ?? 0, rows: z.array(Outcome).parse(rows) }
}

export async function texts(tx: Tx, s: Scope, ids: DocumentId[]) {
  if (!ids.length) return new Map<DocumentId, string>()
  const rows = await tx
    .select({ id: d.id, body: d.body })
    .from(d)
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, 'answer'), inArray(d.id, ids)))
  const texts = new Map<DocumentId, string>()
  for (const row of rows) {
    const { response } = RecordedAnswer.parse(row.body)
    if (visibleAnswer(response)) texts.set(DocumentId.parse(row.id), response)
  }
  return texts
}

const Evidence = z.object({
  answer: DocumentId,
  cited: z.array(z.string()),
  read: z.array(z.string()),
  // Domains of the named brands, the own one first.
  brands: z.array(z.string()),
})
export async function evidence(tx: Tx, s: Scope, ids: DocumentId[]) {
  if (!ids.length) return new Map<DocumentId, z.infer<typeof Evidence>>()
  const { rows } = await tx.execute(sql`SELECT a.answer,
      ARRAY(SELECT c.url FROM data.visibility_citation c WHERE c.workspace_id=a.workspace_id AND c.answer=a.answer
        AND c.kind='cited' ORDER BY c.place) AS cited,
      ARRAY(SELECT c.url FROM data.visibility_citation c WHERE c.workspace_id=a.workspace_id AND c.answer=a.answer
        AND c.kind='read' ORDER BY c.place) AS read,
      ARRAY(SELECT m.domain FROM data.visibility_mention m WHERE m.workspace_id=a.workspace_id AND m.answer=a.answer
        AND m.named ORDER BY m.own DESC,m.domain) AS brands
    FROM data.visibility_answer a WHERE a.workspace_id=${s.site} AND a.counted_at IS NOT NULL AND a.mentioned IS NOT NULL
      AND a.answer IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`)
  return new Map(
    z
      .array(Evidence)
      .parse(rows)
      .map((row) => [row.answer, row]),
  )
}

// The own brand belongs to the question.
export async function brands(tx: Tx, s: Scope, prompts: DocumentId[]) {
  if (!prompts.length) return []
  const rows = await tx
    .select({ id: d.id, body: d.body })
    .from(d)
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, 'prompt'), inArray(d.id, prompts)))
  return rows.map((row) => ({ id: DocumentId.parse(row.id), brand: Prompt.parse(row.body).brand }))
}
