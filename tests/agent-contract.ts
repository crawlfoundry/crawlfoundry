import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultAgentModel } from '@crawlfoundry/core/agent-loop'
import { agentSellerCommand } from '../deploy/agent-contract.ts'

export function sellerTerms(epoch: string, organization: string, workspace: string, approvalId: string) {
  return {
    id: randomUUID(),
    epoch,
    organization,
    workspace,
    approvalId,
    accountId: randomUUID(),
    accountVersion: 3,
    maximumCents: 500,
    expiresAt: Date.now() + 600_000,
    model: defaultAgentModel,
    channel: 'cloud',
    product: 'maker_instruction',
  }
}

export function sellerDocuments(scope: ReturnType<typeof sellerTerms>) {
  mkdirSync('.agent-work/staging', { recursive: true })
  const folder = mkdtempDisposableSync('.agent-work/staging/agent-seller-')
  const { organization, workspace, epoch } = scope
  const options = {
    home: folder.path,
    email: 'owner@demo.example',
    organization,
    workspace,
    confirm: true,
  }
  const texts = ['seller', 'model', 'disclosure'].map((name) => name + '-' + randomUUID())
  const receipt = texts.map((text, i) => {
    const file = join(folder.path, String(i))
    writeFileSync(file, text)
    return file
  })
  const approve = (raw = JSON.stringify(scope), extra: object = {}) =>
    agentSellerCommand('approve-agent-seller', { ...options, receipt, ...extra }, epoch, raw)
  const revoke = (extra: object = {}) =>
    agentSellerCommand('revoke-agent-seller', { ...options, grant: scope.id, ...extra }, epoch)
  return { [Symbol.dispose]: () => folder.remove(), texts, receipt, approve, revoke }
}
