import type { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  OperatorConnectLimit,
  OperatorDaily,
  OperatorPeriod,
  OperatorRunQuery,
  OperatorStopAll,
  OperatorStopSales,
} from '@crawlfoundry/contracts/operator-board'
import {
  account,
  operatorUsers,
  operatorBoard as records,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { requireOperator } from './installation.ts'

function session(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return actor
}
function permitted<T>(value: T | null): T {
  if (value === null) throw new Fault('forbidden')
  return value
}

export function operatorBoardService(db: Database) {
  return {
    async attention(actor: Principal) {
      const data = permitted(await db.read(session(actor), records.attention))
      const { active, total, daily, monthly, budget } = data.welcome
      const low = (used: number, limit: number | null) =>
        limit !== null && limit > 0 && used >= limit * 0.8
      const welcomeLow =
        active &&
        (low(budget.todayCents, daily) ||
          low(budget.monthCents, monthly) ||
          low(budget.committedCents, total) ||
          ['day', 'month', 'total'].includes(budget.status))
      const connectLow = data.connectRefused || low(data.connectUsedCents, data.connectLimitCents)
      const backlog = data.queues.filter((q) => (q.oldestMs ?? 0) >= 3600000).length
      return { ...data, welcomeLow, connectLow, backlog }
    },
    async figures(actor: Principal, input: z.infer<typeof OperatorPeriod>) {
      const { from, until } = OperatorPeriod.parse(input)
      return permitted(await db.read(session(actor), (tx) => records.figures(tx, from, until)))
    },
    async causes(actor: Principal, since: number) {
      if (!Number.isSafeInteger(since)) throw new Fault('invalid_request')
      const result = permitted(await db.read(session(actor), (tx) => records.causes(tx, since)))
      if ('error' in result) throw new Fault(result.error)
      return result
    },
    async runs(actor: Principal, input: OperatorRunQuery) {
      const query = OperatorRunQuery.parse(input)
      return permitted(await db.read(session(actor), (tx) => records.runs(tx, query)))
    },
    async queues(actor: Principal) {
      return permitted(await db.read(session(actor), records.queues))
    },
    async organization(actor: Principal, id: OrganizationId) {
      const found = await db.read(session(actor), (tx) => records.organization(tx, id))
      if (found) return found
      permitted(await db.read(session(actor), (tx) => operatorUsers.organizations(tx, { page: 1 })))
      throw new Fault('not_found')
    },
    async stop(actor: Principal, input: z.infer<typeof OperatorStopSales>) {
      const command = OperatorStopSales.parse(input)
      return db.write(session(actor), (tx) => records.stop(tx, command))
    },
    async stopAll(actor: Principal, input: z.infer<typeof OperatorStopAll>) {
      OperatorStopAll.parse(input)
      return db.write(session(actor), records.stopAll)
    },
    async daily(actor: Principal, input: z.infer<typeof OperatorDaily>) {
      const { enabled } = OperatorDaily.parse(input)
      return db.write(session(actor), (tx) => records.daily(tx, enabled))
    },
    async limit(
      actor: Principal,
      input: OperatorConnectLimit,
      verify: (credentials: { hash: string; password: string }) => Promise<boolean>,
      factor: (subject: string, code: string) => Promise<boolean>,
    ) {
      const who = session(actor)
      const { cents, expectedCents, password, code } = OperatorConnectLimit.parse(input)
      await requireOperator(db, who)
      if (db.serviceMode !== 'cloud' && db.serviceMode !== 'connect-cloud')
        throw new Fault('not_configured')
      let proof: string | null = null
      let verified: string | null = null
      if (expectedCents === null || cents > expectedCents) {
        const hash = await db.read(who, account.credential)
        if (!password || !(await verify({ hash, password }))) throw new Fault('forbidden')
        proof = hash
        if (code) {
          if (!(await factor(who.subject, code))) throw new Fault('forbidden')
          verified = who.subject
        }
      }
      const result = await db.write(who, (tx) =>
        records.limit(tx, cents, expectedCents, proof, verified),
      )
      if ('error' in result) throw new Fault(result.error)
      return result
    },
  }
}
