import { z } from 'zod'
import {
  AgentSellerApproval,
  AgentSellerRevocation,
  AgentSellerScope,
  ApproveAgentSeller,
  RevokeAgentSeller,
} from '@crawlfoundry/contracts/agent-contract'
import { approvalHash, approvalScope } from './supplier-contract.ts'

const { email, organization, workspace, id } = RevokeAgentSeller.shape
const path = z.string().min(1)
const operator = z.strictObject({
  home: path,
  email,
  organization,
  workspace,
  confirm: z.literal(true),
})
const approve = operator.extend({ receipt: z.tuple([path, path, path]) })
const revoke = operator.extend({ grant: id })

export function agentSellerCommand(
  action: 'approve-agent-seller' | 'revoke-agent-seller',
  options: unknown,
  epoch: string,
  input?: string,
) {
  if (action === 'revoke-agent-seller') {
    const { email, organization, workspace, grant } = revoke.parse(options)
    return {
      command: RevokeAgentSeller.parse({
        action,
        email,
        organization,
        workspace,
        id: grant,
        confirmed: true,
      }),
      result: AgentSellerRevocation,
    }
  }
  const { email, organization, workspace, receipt } = approve.parse(options)
  const scope = approvalScope(AgentSellerScope, epoch, input)
  if (scope.organization !== organization || scope.workspace !== workspace)
    throw new Error('Review the organization and workspace in the written approval')
  const [seller, model, disclosure] = receipt
  const terms = {
    ...scope,
    sellerHash: approvalHash(seller),
    modelHash: approvalHash(model),
    disclosureHash: approvalHash(disclosure),
  }
  return {
    command: ApproveAgentSeller.parse({ action, email, confirmed: true, terms }),
    result: AgentSellerApproval,
  }
}
