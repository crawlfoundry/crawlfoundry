import { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  BudgetAction,
  budgetWording,
  ConfirmBudget,
  ConnectionPurchases,
  LowerBudget,
  PurchasesQuery,
  type ConnectionBudget,
  type PurchasePayer,
} from '@crawlfoundry/contracts/agent/budgets'
import { ConnectionId } from '@crawlfoundry/contracts/agent/common'
import {
  agentPurchases as records,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from '../fault.ts'
import { namePayer } from './payer.ts'

// What an owner lets one connection buy without asking. SQL accepts nothing here but an
// owner in the browser (app.connection_owner), so no program raises its own budget.
function person(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
}
type Outcome = Awaited<ReturnType<typeof records.confirmBudget>>
function settled(outcome: Outcome) {
  if (outcome !== 'ok') throw new Fault(outcome)
}
// Also part of connecting a program, in the same transaction (agent-connections.ts).
export async function writeBudget(
  db: Database,
  tx: Tx,
  team: OrganizationId,
  id: string,
  raw: ConfirmBudget,
) {
  const budget = ConfirmBudget.parse(raw)
  await namePayer(db, tx)
  const { payer, payerName } = await records.payer(tx, team)
  if (payer !== budget.payer) throw new Fault('conflict')
  const sentence = budgetWording(budget, payer, payerName, budget.language)
  settled(await records.confirmBudget(tx, team, id, budget, sentence))
}

export function purchasePayer(
  db: Database,
  actor: Principal,
  organization: string,
): Promise<PurchasePayer> {
  person(actor)
  const team = OrganizationId.parse(organization)
  return db.read(actor, async (tx) => {
    await namePayer(db, tx)
    return records.payer(tx, team)
  })
}
export async function connectionBudget(
  db: Database,
  actor: Principal,
  organization: string,
  connection: string,
): Promise<ConnectionBudget> {
  person(actor)
  const team = OrganizationId.parse(organization)
  const id = ConnectionId.parse(connection)
  const found = await db.read(actor, async (tx) => {
    await namePayer(db, tx)
    return records.budget(tx, team, id)
  })
  if (!found) throw new Fault('not_found')
  return found
}
async function changed(
  db: Database,
  actor: Principal,
  organization: string,
  connection: string,
  change: (tx: Tx, team: OrganizationId, id: string) => Promise<void>,
) {
  person(actor)
  const team = OrganizationId.parse(organization)
  const id = ConnectionId.parse(connection)
  await db.write(actor, (tx) => change(tx, team, id))
  return connectionBudget(db, actor, organization, connection)
}
// Every confirmation is a new budget with its own periods. The one before ends.
export function confirmBudget(
  db: Database,
  actor: Principal,
  organization: string,
  connection: string,
  raw: ConfirmBudget,
) {
  return changed(db, actor, organization, connection, (tx, team, id) =>
    writeBudget(db, tx, team, id, raw),
  )
}
export function lowerBudget(
  db: Database,
  actor: Principal,
  organization: string,
  connection: string,
  raw: LowerBudget,
) {
  const input = LowerBudget.parse(raw)
  return changed(db, actor, organization, connection, async (tx, team, id) => {
    settled(await records.lowerBudget(tx, team, id, input))
  })
}
export function setBudget(
  db: Database,
  actor: Principal,
  organization: string,
  connection: string,
  raw: BudgetAction,
) {
  const { budgetId, action } = BudgetAction.parse(raw)
  return changed(db, actor, organization, connection, async (tx, team, id) => {
    settled(await records.setBudget(tx, team, id, budgetId, action))
  })
}
export async function connectionPurchases(
  db: Database,
  actor: Principal,
  organization: string,
  connection: string,
  raw: PurchasesQuery,
) {
  person(actor)
  const team = OrganizationId.parse(organization)
  const id = ConnectionId.parse(connection)
  const { cursor, limit } = PurchasesQuery.parse(raw)
  const [at, last] = cursor?.split('.') ?? []
  const before = at && last ? { at: Number(at), id: last } : null
  const found = await db.read(actor, (tx) =>
    records.purchases(tx, team, id, { before, limit: limit + 1 }),
  )
  if (!found) throw new Fault('not_found')
  const items = found.slice(0, limit)
  const end = items.at(-1)
  return ConnectionPurchases.parse({
    items: items.map(
      ({ id, kind, site, state, allowedBy, person, payer, note, number, at, ...sums }) => ({
        id,
        kind,
        site,
        state,
        allowedBy,
        person,
        payer,
        maximumCents: sums.maximumCents,
        chargedCents: sums.chargedCents,
        approval: number,
        text: note,
        at,
        runs: sums.runs,
      }),
    ),
    nextCursor: found.length > limit && end ? `${end.at}.${end.id}` : null,
  })
}
