import { sql } from 'drizzle-orm'
import type { Client } from 'pg'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { Database, Principal } from '../src/connection.ts'

const state = z.enum(['off', 'total', 'day', 'month', 'open'])
const cents = z.int().nonnegative()
const budget = z.strictObject({
  status: state,
  committedCents: cents,
  promisedCents: cents,
  reservedCents: cents,
  riskCents: cents,
  pendingCents: cents,
  actualCents: cents,
  todayCents: cents,
  monthCents: cents,
  remainingCents: cents,
})
const outcome = state
  .exclude(['open'])
  .or(z.enum(['unverified', 'challenge', 'deny', 'review', 'limited', 'claimed', 'used']))

// Test-only adapter. No activation through an app setting or runtime API.
export function welcomeGifts(admin: Client, app: Database) {
  // The app claims through start_welcome only. The tests need the inner step on its own.
  let opened: Promise<unknown> | undefined
  return {
    async configure(total: number, daily: number, monthly: number, active: boolean) {
      await admin.query('SELECT billing.configure_welcome($1,$2,$3,$4)', [total, daily, monthly, active])
    },
    async review(team: OrganizationId, person: string, decision: 'allow' | 'review' | 'deny') {
      const { rows } = await admin.query<{ challenge: string }>(
        'SELECT billing.review_welcome($1,$2,$3) AS challenge',
        [team, person, decision],
      )
      return z.uuid().parse(rows[0]?.challenge)
    },
    async status(at = Date.now()) {
      const { rows } = await admin.query<{ value: unknown }>(
        'SELECT billing.welcome_budget($1) AS value',
        [at],
      )
      return budget.parse(rows[0]?.value)
    },
    async receipt(
      team: OrganizationId,
      source: 'audit' | 'keyword' | 'connect',
      job: string,
      receipt: string,
      costCents: number,
    ) {
      await admin.query('SELECT billing.welcome_receipt($1,$2,$3,$4,$5)', [
        team,
        source,
        job,
        receipt,
        costCents,
      ])
    },
    async claim(actor: Principal, team: OrganizationId, challenge: string, confirmed: boolean) {
      await (opened ??= admin.query(
        'GRANT EXECUTE ON FUNCTION billing.claim_welcome(uuid,uuid,boolean) TO cf_app',
      ))
      return app.write(actor, async (tx) => {
        const { rows } = await tx.execute(
          sql`SELECT billing.claim_welcome(${team},${challenge},${confirmed}) AS result`,
        )
        return outcome.parse(rows[0]?.result)
      })
    },
  }
}
