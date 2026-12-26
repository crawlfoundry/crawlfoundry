import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'

export type CheckedRow = {
  target: string
  traffic?: number
  keywords?: number
  authority?: number
  domains?: number
  spam?: number
  // Days since it was measured.
  days?: number
}
// A bulk check with its figures, as a purchase stores them.
export async function storeCheck(
  admin: Client,
  workspace: string,
  number: number,
  name: string | null,
  rows: readonly CheckedRow[],
) {
  await admin.query(
    `INSERT INTO data.target_check(workspace_id,number,name,market,language,figures,targets,created_at)
     VALUES($1,$2,$3,'DE','de','{search,authority,domains,spam}',$4,$5)`,
    [workspace, number, name, rows.map(({ target }) => target), Date.now() - 1000 + number],
  )
  for (const { target, traffic, keywords, authority, domains, spam, days = 0 } of rows) {
    const at = Date.now() - 60_000 - days * 86_400_000
    const store = (figure: string, value: number | undefined, extra: number | null = null) =>
      value === undefined
        ? undefined
        : admin.query(
            `INSERT INTO data.target_value(workspace_id,order_id,figure,target,market,language,measured_at,value,extra)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              ...[workspace, randomUUID(), figure, target],
              ...(figure === 'search' ? ['DE', 'de'] : ['', '']),
              ...[at, value, extra],
            ],
          )
    await store('search', traffic, keywords ?? 0)
    await store('authority', authority)
    await store('domains', domains)
    await store('spam', spam)
  }
}
