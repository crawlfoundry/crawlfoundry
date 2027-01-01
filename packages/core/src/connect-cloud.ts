// The payer at Crawl Foundry: decides on requests of installations and manages
// the connected ones. The relay runs apart and only reads the result.
import { randomInt } from 'node:crypto'
import { type OrganizationId } from '@crawlfoundry/contracts/access'
import {
  ConnectedInstallations,
  InstallationOrigin,
  LinkChange,
  LinkOutcome,
  PairDecision,
  PairOutcome,
  PairRequest,
  Ticket,
  TicketRequest,
} from '@crawlfoundry/contracts/connect-link'
import {
  connectLinks,
  organizations,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { digest } from './digest.ts'
import { Fault } from './fault.ts'

const { cloudLinks: store } = connectLinks
// Without letters and digits that look alike.
const letters = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
function ticketCode() {
  const code = Array.from({ length: 12 }, () => letters[randomInt(letters.length)]).join('')
  return code.replace(/(.{4})(?=.)/g, '$1-')
}

export const sellsConnect = ({ serviceMode }: Pick<Database, 'serviceMode'>) =>
  serviceMode === 'cloud' || serviceMode === 'connect-cloud'

export function connectCloudService(db: Database) {
  const session = (actor: Principal) => {
    if (actor.kind !== 'session' || !sellsConnect(db)) throw new Fault('forbidden')
    return actor
  }
  // Only an owner spends the balance of the organization on another machine.
  async function owned(tx: Tx, organizationId: OrganizationId) {
    const org = await organizations.info(tx, organizationId)
    if (!org) throw new Fault('not_found')
    if (org.role !== 'owner') throw new Fault('forbidden')
    return org
  }
  return {
    async request(actor: Principal, id: string) {
      const found = await db.read(session(actor), (tx) => store.request(tx, id))
      if (!found) throw new Fault('not_found')
      return PairRequest.parse(found)
    },
    decide: (actor: Principal, organizationId: OrganizationId, id: string, raw: unknown) =>
      db.write(session(actor), async (tx) => {
        const decision = PairDecision.parse(raw)
        const state = await store.decide(tx, await owned(tx, organizationId), id, decision)
        if (state === 'limit_reached') throw new Fault(state)
        return PairOutcome.parse({ state })
      }),
    list: (actor: Principal, organizationId: OrganizationId) =>
      db.read(session(actor), async (tx) => {
        await owned(tx, organizationId)
        return ConnectedInstallations.parse({
          at: Date.now(),
          stopped: await store.stopped(tx, organizationId),
          items: await store.list(tx, organizationId),
        })
      }),
    // Any member who may open the funds finds the way back, see billing.connect_origin.
    origin: (actor: Principal, organizationId: OrganizationId, link: string) =>
      db.read(session(actor), async (tx) =>
        InstallationOrigin.parse({ origin: await store.origin(tx, organizationId, link) }),
      ),
    change: (actor: Principal, organizationId: OrganizationId, link: string, raw: unknown) =>
      db.write(session(actor), async (tx) => {
        const change = LinkChange.parse(raw)
        return LinkOutcome.parse({
          state: await store.change(tx, await owned(tx, organizationId), link, change),
        })
      }),
    // The code is shown once. Only its hash stays.
    ticket: (actor: Principal, organizationId: OrganizationId, raw: unknown) =>
      db.write(session(actor), async (tx) => {
        const { monthlyLimit } = TicketRequest.parse(raw)
        const code = ticketCode()
        const org = await owned(tx, organizationId)
        const expiresAt = await store.ticket(tx, org, digest(code), monthlyLimit)
        if (!expiresAt) throw new Fault('conflict')
        return Ticket.parse({ code, expiresAt })
      }),
  }
}
export type ConnectCloudService = ReturnType<typeof connectCloudService>
