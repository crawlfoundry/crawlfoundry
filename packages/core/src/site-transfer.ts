import { randomBytes } from 'node:crypto'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { SiteTransferCommand, SiteTransferResult } from '@crawlfoundry/contracts/site-transfer'
import { siteTransfers, type Tx } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'

export function transferList(tx: Tx, org: Organization) {
  if (org.role !== 'owner') throw new Fault('forbidden')
  return siteTransfers.list(tx, org)
}

export async function transferSite(tx: Tx, org: Organization, input: SiteTransferCommand) {
  if (org.role !== 'owner') throw new Fault('forbidden')
  const { revision, change } = SiteTransferCommand.parse(input)
  if (org.revision !== revision) throw new Fault('conflict')
  const issued = change.action === 'issue' ? randomBytes(32).toString('base64url') : undefined
  // Only a digest crosses the database boundary, including in query diagnostics.
  const { code = issued, ...command } = { code: undefined as string | undefined, ...change }
  const result = await siteTransfers.change(tx, org, command, code ? digest(code) : null)
  if ('error' in result) throw new Fault(result.error)
  return SiteTransferResult.parse(result.action === 'issue' ? { ...result, code: issued } : result)
}
