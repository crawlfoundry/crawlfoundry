import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  DomainPart,
  SecondDomainOverview,
  type DomainDataQuery,
} from '@crawlfoundry/contracts/data-suppliers'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import type { Claimed } from './discovery-tasks.ts'

type Target = z.infer<typeof DomainDataQuery>

export async function overview(tx: Tx, s: Scope, domain: string) {
  const { rows } = await tx.execute(sql`SELECT supplier,market,observed_at,value
    FROM data.supplied_domain(${s.site},${s.org},${domain},NULL)`)
  const row = rows[0]
  if (!row) return {}
  return {
    second: SecondDomainOverview.parse({
      supplier: row.supplier,
      market: row.market,
      observedAt: Number(row.observed_at),
      overview: row.value,
    }),
  }
}

export async function readings(tx: Tx, s: Scope, { domain, market }: Target) {
  const { rows } = await tx.execute(sql`SELECT part,observed_at,skipped,value
    FROM data.supplied_domain(${s.site},${s.org},${domain},${market})`)
  return new Map(
    rows.map(
      (row) =>
        [
          DomainPart.parse(row.part),
          { observedAt: Number(row.observed_at), skipped: Number(row.skipped), value: row.value },
        ] as const,
    ),
  )
}

export async function pending(tx: Tx, s: Scope, { domain, market }: Target, except: string | null) {
  const { rows } = await tx.execute(sql`SELECT part FROM data.supplier_domain_pending(
    ${s.site},${s.org},${domain},${market},${except}) AS r(part)`)
  return new Set(rows.map((row) => DomainPart.parse(row.part)))
}

export async function save(
  tx: Tx,
  task: Claimed,
  lease: string,
  step: number,
  part: DomainPart,
  answer: { value: object; skipped: number } | null,
) {
  const { rows } = await tx.execute(sql`SELECT data.save_supplier_domain(
    ${task.id},${lease},${task.workspaceId},${task.organizationId},${task.customerId},
    ${step},${part},${answer && JSON.stringify(answer.value)}::jsonb,
    ${answer?.skipped ?? 0}) AS saved`)
  return z.int().parse(rows[0]?.saved)
}
