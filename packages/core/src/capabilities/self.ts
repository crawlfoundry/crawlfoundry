import { logContext } from '../log.ts'
import { z } from 'zod'
import {
  callRetentionDays,
  ConnectionActivity,
  EndedConnection,
} from '@crawlfoundry/contracts/agent/connections'
import { agentConnections, agentPurchases } from '@crawlfoundry/database'
import { Fault } from '../access.ts'
import { namePayer } from '../purchases/payer.ts'
import { capability, tool, type Call } from './registry.ts'
import { slice } from './paging.ts'

function identity({ connection }: Call<'connection'>) {
  if (!connection.id) throw new Fault('forbidden')
  return { team: connection.organizationId, id: connection.id }
}
const self = { reach: 'connection', input: z.strictObject({}), example: {} } as const
const activity = capability({
  ...self,
  id: 'sites.my_activity',
  right: 'read',
  paged: true,
  usual: 8,
  title: { de: 'Eigene Aktivität', en: 'My activity' },
  text: {
    de: 'Deine Änderungen und Lesezugriffe der letzten 90 Tage.',
    en: 'Your changes and daily reads over the last 90 days.',
  },
  rest: { method: 'GET', path: '/me/activity' },
  output: ConnectionActivity.omit({ changes: true }).extend({
    items: z.array(ConnectionActivity.shape.changes.element.omit({ title: true })),
  }),
  untrusted: ['items.capability'],
  async run(call) {
    const { team, id } = identity(call)
    const since = Date.now() - callRetentionDays * 86400000
    const data = await call.db.read(call.actor, (tx) => agentConnections.activity(tx, team, id, since))
    if (!data) throw new Fault('not_found')
    const { changes, ...rest } = data
    const { items, ...page } = slice(call.page, changes)
    return { data: { ...rest, items }, ...page }
  },
})
const budget = capability({
  ...self,
  id: 'sites.my_budget',
  right: 'read',
  untrusted: ['budget.sites.domain'],
  title: { de: 'Eigenes Budget', en: 'My budget' },
  text: {
    de: 'Welche Käufe sind erlaubt und wie viel ist schon verbraucht oder reserviert?',
    en: 'Allowed purchases, amounts used and funds reserved.',
  },
  rest: { method: 'GET', path: '/me/budget' },
  output: agentPurchases.OwnBudget,
  async run(call) {
    const { team, id } = identity(call)
    const row = await call.db.read(call.actor, async (tx) => {
      await namePayer(call.db, tx)
      return agentPurchases.ownConnectionBudget(tx, team, id)
    })
    if (!row) throw new Fault('not_found')
    return { data: row }
  },
})
export const ownRecords = tool(
  {
    name: 'sites_my_records',
    title: budget.title,
    text: {
      de: 'Eigene Aktivität oder eigenes Budget lesen.',
      en: 'Read this connection’s activity or budget.',
    },
  },
  { view: { activity, budget } },
)
export const disconnect = capability({
  ...self,
  id: 'sites.disconnect',
  right: 'delete',
  title: { de: 'Eigene Verbindung beenden', en: 'End this connection' },
  text: {
    de: 'Beendet deinen eigenen Zugang sofort. Danach kannst du ihn nicht mehr nutzen.',
    en: 'Immediately revoke this credential. It cannot be used again.',
  },
  rest: { method: 'DELETE', path: '/me' },
  output: EndedConnection,
  async run(call) {
    const { team, id } = identity(call)
    await call.db.write(call.actor, async (tx) => {
      // Revocation also ends the right to record this call.
      await agentConnections.note(tx, {
        site: null,
        area: 'sites',
        right: 'delete',
        capability: 'sites.disconnect',
        outcome: 'ok',
        milliseconds: 0,
        requestId: String(logContext().requestId),
      })
      if (!(await agentConnections.end(tx, team, id))) throw new Fault('not_found')
    })
    return { data: { id, ended: true as const } }
  },
})
