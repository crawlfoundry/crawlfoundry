import assert from 'node:assert/strict'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { exportService, exportSources } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import type { TestSystem } from '../setup.ts'

// The rows a list writes into its file, read back like a program does.
export async function exportRows(
  t: TestSystem,
  actor: Principal,
  site: WorkspaceId,
  kind: string,
  filter: Record<string, unknown> = {},
) {
  const files = exportService(t.app, exportSources(t.app))
  const made = await files.create(actor, site, { kind, format: 'json', filter, locale: 'de' })
  const chunks: Uint8Array[] = []
  for await (const chunk of (await files.open(actor, site, made.id)).body) chunks.push(chunk)
  const rows = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>[]
  assert.equal(rows.length, made.rows)
  return rows
}
