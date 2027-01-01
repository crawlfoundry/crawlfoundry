import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { LinkPart } from '@crawlfoundry/contracts/data-suppliers'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import type { Claimed } from './discovery-tasks.ts'

export async function saveSupplierLinks(
  tx: Tx,
  task: Claimed,
  lease: string,
  step: number,
  offset: number,
  rows: readonly object[],
  skipped: number,
) {
  const page = rows.slice(offset, offset + 250)
  await tx.execute(sql`SELECT data.save_supplier_links(
    ${task.id},${lease},${task.organizationId},${task.workspaceId},${step},
    ${offset},${rows.length},${skipped},${JSON.stringify(page)}::jsonb)`)
}

// Only the self-hosted session can use the operator's own supply directly.
export async function directLinkExport(tx: Tx) {
  const { rows } = await tx.execute(
    sql`SELECT app.service_mode()='selfhost' AND app.channel()='app' AS allowed`,
  )
  return rows[0]?.allowed === true
}

const Page = z.object({
  list_id: z.hash('sha256'),
  observed_at: z.coerce.number(),
  total: z.int(),
  skipped: z.int(),
  first_row: z.int(),
  items: z.array(z.unknown()),
})
export async function supplierPage<T extends z.ZodType>(
  tx: Tx,
  s: Scope,
  domain: string,
  part: LinkPart,
  row: T,
  skip: number,
  limit: number,
) {
  const scope = sql`workspace_id=${s.site} AND organization_id=${s.org} AND domain=${domain}
    AND supplier='seranking' AND part=${part}`
  const { rows } = await tx.execute(sql`WITH latest AS (
      SELECT observed_at,purchase FROM data.supplier_links WHERE ${scope} AND first_row=0
      ORDER BY observed_at DESC,purchase DESC LIMIT 1)
    SELECT observed_at,total,skipped,first_row,items,
      data.supplier_link_id(l) AS list_id
    FROM data.supplier_links l
    WHERE ${scope} AND (observed_at,purchase) IN (SELECT observed_at,purchase FROM latest)
      AND (first_row=0 OR (first_row<${skip + limit} AND first_row+250>${skip}))
    ORDER BY first_row`)
  const pages = Page.array().parse(rows)
  const first = pages[0]
  if (!first) return null
  const items = pages.flatMap(({ first_row, items }) =>
    items.slice(Math.max(0, skip - first_row), skip + limit - first_row),
  )
  return {
    listId: first.list_id,
    observedAt: first.observed_at,
    total: first.total,
    skipped: first.skipped,
    rows: row.array().parse(items),
  }
}

// Only released purchases of this website can confirm a source and target pair.
export async function alsoFirst(
  tx: Tx,
  s: Scope,
  domain: string,
  links: readonly { from: string; to: string }[],
) {
  if (!links.length) return new Set<number>()
  const { rows } = await tx.execute(sql`WITH saved AS MATERIALIZED (
    SELECT DISTINCT l->>'from' AS source,l->>'to' AS target
    FROM data.document d CROSS JOIN LATERAL jsonb_array_elements(d.body->'links') l
    WHERE d.workspace_id=${s.site} AND app.config('org')::uuid=${s.org}
      AND d.kind='marketLinks' AND d.body->>'delivery'='purchase'
      AND d.body->>'domain'=ANY(${sql.param(marketNames(domain))}::text[]))
    SELECT (i-1)::integer AS idx FROM jsonb_array_elements(${JSON.stringify(links)}::jsonb)
      WITH ORDINALITY AS wanted(link,i)
    JOIN saved ON source=link->>'from' AND target=link->>'to'`)
  return new Set(rows.map(({ idx }) => z.int().parse(idx)))
}
