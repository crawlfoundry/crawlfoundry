import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import type { MarketLinks } from '@crawlfoundry/contracts/documents'

export type ExportPlan = { checks: MarketExport[]; write: () => void }

export function linkChecks(doc?: {
  id: string
  version: number
  body: { kind: string; delivery?: MarketLinks['delivery'] }
}): MarketExport[] {
  return doc?.body.kind === 'marketLinks' && doc.body.delivery === 'purchase'
    ? [{ kind: 'links', id: doc.id, revision: doc.version }]
    : []
}

// A purchased discovery result saved to the library may be marked as a file.
// The server resolves its provenance. Check only the exported IDs.
export function keywordChecks(ids: string[]) {
  const checks: MarketExport[] = []
  for (let offset = 0; offset < ids.length; offset += 5000)
    checks.push({ kind: 'keywords', ids: ids.slice(offset, offset + 5000) })
  return checks
}

// Wait for every batch before writing a single byte. Keep synchronous browser
// activation for local exports and discard late replies after navigation.
export async function publishExport(
  { checks, write }: ExportPlan,
  active: () => boolean,
  check: (request: MarketExport) => Promise<boolean>,
) {
  for (const request of checks) {
    if (!active() || (await check(request)) !== true) return false
  }
  if (!active()) return false
  write()
  return true
}
