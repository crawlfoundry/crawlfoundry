import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ConnectResult, Login, SourceFailure, SourceState } from '@crawlfoundry/contracts/sources'
import {
  settings,
  sources,
  type daily,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { z } from 'zod'
import { Fault } from './access.ts'
import { ProviderError } from './fault.ts'
import { moduleCommand } from './modules.ts'
import type { SourceRuntime } from './sources.ts'

export type SourceIdentity = Pick<Scope, 'org' | 'site' | 'customer' | 'domain' | 'actor'>
// Work without a session: the ticket carries the sealed Google account.
export type BackgroundTicket = Pick<daily.Ticket, 'provider' | 'identity' | 'google'>
export type SourceRead = Pick<daily.Ticket, 'target' | 'searchAiDays'> & {
  identity: SourceIdentity
  token?: string
  connected?: string
  login: Login | { provider: 'tracking' }
}

export function problem(error: unknown): SourceFailure {
  if (error instanceof ProviderError) return error.issue
  return error instanceof z.ZodError ? 'invalid' : 'unavailable'
}
export async function manage(tx: Tx, s: Scope) {
  if (!(await settings.manages(tx, s))) throw new Fault('forbidden')
  return { site: s.site, org: s.org, domain: s.domain, customer: s.customer, actor: s.actor }
}

// A restored counter may be reused only after proving the exact existing
// website. Normal reporting can create a website and must not run here.
export async function restoreCounter(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  id: string,
  runtime: SourceRuntime,
  current: () => Promise<SourceState>,
): Promise<ConnectResult> {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const check = (stamp?: string) =>
    moduleCommand('monitoring', db, actor, site, async (tx, scope) => {
      await manage(tx, scope)
      const value = await sources.restoreTracking(tx, scope, id, stamp)
      if (!value) throw new Fault('conflict')
      return { domain: scope.domain, value }
    })
  const { domain, value } = await check()
  if (!runtime.providers.includes('tracking') || !runtime.existingCounter)
    return { ok: false, issue: 'setup' }
  if (value !== 'active') {
    const authorized = async () => (await check()).value === value
    try {
      await runtime.existingCounter(id, domain, authorized)
    } catch (error) {
      // Another tab may already have completed this exact confirmation.
      const after = await check()
      if (after.value === value) return { ok: false, issue: problem(error) }
      if (after.value !== 'active') throw new Fault('conflict')
    }
    if ((await check(value)).value !== 'active') throw new Fault('conflict')
  }
  const state = await current()
  if (!state.canManage || state.source?.id !== id || !state.install) throw new Fault('conflict')
  return { ok: true, state }
}
