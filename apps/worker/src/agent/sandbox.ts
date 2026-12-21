import { canonicalProgram, SandboxStopped, type AgentSandbox } from '@crawlfoundry/core/agent-sandbox'
import { agentKeyMode } from '@crawlfoundry/core/provider-settings'
import { agents, repositoryRead, type Database } from '@crawlfoundry/database'
import type { RepositorySource } from '@crawlfoundry/core/repository-read'
import { checkedReply, endpoint, exchange, privateEndpoint, Request } from '../sandboxd/protocol.ts'
import { withRepository } from '../sandboxd/repository.ts'

export function configuredSandbox(db: Database, source?: RepositorySource): AgentSandbox | undefined {
  const mode = process.env.CF_AGENT_SANDBOX
  if (!mode) return
  if (mode !== 'firecracker' || agentKeyMode() !== 'isolated' || process.platform !== 'linux')
    throw new Error('Unsupported agent sandbox')
  return {
    authorize: (lease) => db.process((tx) => agents.authorizeSandbox(tx, lease)),
    async execute(lease, program, signal, check) {
      if (check && program !== canonicalProgram) throw new SandboxStopped()
      await privateEndpoint(true)
      return withRepository(
        source,
        lease,
        signal,
        async (snapshot, live) => {
          const request = Request.parse({ v: 1, ...lease, program, snapshot })
          return checkedReply(request, await exchange(endpoint, request, live)).result
        },
        check &&
          ((permit, verdict) => db.process((tx) => repositoryRead.recordCheck(tx, permit, verdict))),
      )
    },
  }
}
