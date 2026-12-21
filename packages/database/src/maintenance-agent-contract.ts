import type { Client } from 'pg'
import { AgentSellerApproval, AgentSellerRevocation } from '@crawlfoundry/contracts/agent-contract'
import type { Command } from './maintenance-command.ts'
import { workspaceOperator } from './maintenance-sites.ts'

export async function agentSeller(
  db: Client,
  epoch: string,
  cmd: Extract<Command, { action: 'approve-agent-seller' | 'revoke-agent-seller' }>,
) {
  const scope = cmd.action === 'approve-agent-seller' ? cmd.terms : cmd
  const { org, actor } = await workspaceOperator(db, scope.workspace, cmd.email)
  if (org !== scope.organization) throw new Error('Agent approval scope mismatch')
  if (cmd.action === 'revoke-agent-seller') {
    const result = await db.query('SELECT billing.revoke_agent_seller($1,$2,$3,$4,$5) AS revoked', [
      cmd.id,
      org,
      cmd.workspace,
      epoch,
      actor,
    ])
    return AgentSellerRevocation.parse(result.rows[0])
  }
  if (cmd.terms.epoch !== epoch) throw new Error('Agent approval epoch mismatch')
  const result = await db.query('SELECT billing.approve_agent_seller($1::jsonb,$2) AS status', [
    cmd.terms,
    actor,
  ])
  return AgentSellerApproval.parse(result.rows[0])
}
