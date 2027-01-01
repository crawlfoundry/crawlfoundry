import { agentConnections, Fault } from '@crawlfoundry/core'
import type { ConnectionCaller } from '@crawlfoundry/core/capabilities/execute'
import type { Services } from './services.ts'
import { knowledge } from './seo-knowledge.ts'
import { codeFor } from './transport.ts'

// Undefined for a session and for a key of one website. Those keep their own ways.
// wanted: the website this call names, so that no other one has to be looked up.
export async function openCaller(
  { db, purchases }: Pick<ConnectionCaller, 'db' | 'purchases'>,
  actor: Awaited<ReturnType<Services['actor']>>,
  origin: string,
  wanted?: string,
): Promise<ConnectionCaller | undefined> {
  if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
  if (actor.kind === 'session') return undefined
  const open = await agentConnections.openConnection(db, actor, wanted)
  return open && { ...open, db, purchases, actor, knowledge, codeFor, channel: actor.kind, origin }
}
