import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { HandoverResult } from '@crawlfoundry/contracts/site-transfer'
import type { Tx } from './connection.ts'

// Two answers differ from the public ones: the server makes the code itself, and the
// address of the new owner is only for the message.
const HandoverOutcome = z.union([
  z.strictObject({ action: z.literal('create'), id: z.uuid(), expiresAt: z.int().positive() }),
  z.strictObject({
    action: z.literal('confirm'),
    workspaceId: WorkspaceId,
    notice: z.strictObject({
      email: z.string(),
      locale: z.enum(['de', 'en']),
      team: z.string(),
      site: z.string(),
    }),
  }),
  HandoverResult,
  z.strictObject({ error: z.enum(['not_found', 'conflict']) }),
])

export async function handover(
  tx: Tx,
  org: Organization,
  command: { action: string; code?: never; email?: never },
  hash: string | null,
) {
  const result = await tx.execute(sql`SELECT app.site_handover_change(${org.organizationId},
    ${org.accessRevision},${org.revision},${JSON.stringify(command)}::jsonb,${hash}) AS value`)
  return HandoverOutcome.parse(result.rows[0]?.value)
}
