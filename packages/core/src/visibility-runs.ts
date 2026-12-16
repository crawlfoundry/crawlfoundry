import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { VisibilityAction, VisibilityState } from '@crawlfoundry/contracts/visibility'
import { visibilityRuns, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { localVisibility, type LocalVisibility } from './providers/visibility.ts'
import { ProviderResponse } from './providers/provider-http.ts'
import { ProviderError } from './sources.ts'

export function visibilityService(db: Database, config?: LocalVisibility) {
  const local = config && visibilityRuns.supported ? localVisibility(config) : null
  const offer = local?.offer ?? null
  async function measure(ticket: visibilityRuns.Ticket, signal: AbortSignal, actor?: Principal) {
    if (!local) throw new Fault('forbidden')
    const { profile } = local.offer
    const execute = (run: (tx: Tx) => Promise<boolean>) =>
      actor ? moduleCommand('visibility', db, actor, ticket.workspaceId, run) : db.entry(run)
    const active = async () =>
      !signal.aborted &&
      (await execute((tx) => visibilityRuns.active(tx, ticket.id, profile))) &&
      !signal.aborted
    let result: visibilityRuns.Outcome
    try {
      result = await local.ask(ticket.input, active)
    } catch (error) {
      if (error instanceof ProviderError && error.issue === 'invalid') result = 'invalid'
      else if (
        error instanceof ProviderError &&
        error.issue === 'access' &&
        !(error instanceof ProviderResponse)
      )
        result = 'revoked'
      else result = 'unavailable'
    }
    const ok = await execute((tx) =>
      visibilityRuns.finish(tx, ticket.id, profile, signal.aborted ? 'interrupted' : result),
    )
    if (!ok && actor) throw new Fault('forbidden')
  }
  async function change(
    actor: Principal,
    site: WorkspaceId,
    raw: VisibilityAction,
    signal: AbortSignal,
  ) {
    if (!visibilityRuns.supported) throw new Fault('not_found')
    const input = VisibilityAction.parse(raw)
    let issue: VisibilityState['issue']
    if (input.action !== 'status') {
      const ticket = await moduleCommand('visibility', db, actor, site, async (tx, s) => {
        if (input.action !== 'pause' && (!offer || input.profile !== offer.profile))
          throw new Fault('conflict')
        if (input.action === 'run' && offer) {
          const claimed = await visibilityRuns.claim(tx, offer, { scope: s, input })
          if (!claimed) throw new Fault('conflict')
          if (
            typeof claimed !== 'string' &&
            (claimed.workspaceId !== s.site || claimed.prompt !== input.prompt)
          )
            throw new Fault('forbidden')
          return claimed
        }
        if (input.action === 'run' || !(await visibilityRuns.schedule(tx, s, input, offer)))
          throw new Fault('conflict')
        return null
      })
      if (ticket === 'busy' || ticket === 'quota') issue = ticket
      else if (ticket && ticket !== 'replay') await measure(ticket, signal, actor)
    }
    return moduleQuery('visibility', db, actor, site, VisibilityState, async (tx, s) => {
      const state = await visibilityRuns.status(tx, s, input.prompt, offer)
      if (!state) return undefined
      return { ...state, offer, ...(issue && { issue }) }
    })
  }
  async function runDue(signal: AbortSignal) {
    if (!offer || signal.aborted) return
    const ticket = await db.entry((tx) => visibilityRuns.claim(tx, offer))
    if (ticket && typeof ticket !== 'string') await measure(ticket, signal)
  }
  return { change, runDue }
}
export type VisibilityService = ReturnType<typeof visibilityService>
