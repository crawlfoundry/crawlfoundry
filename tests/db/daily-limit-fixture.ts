// The first daily limit of an organization, set after it already bought something today.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import type { Client } from 'pg'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { OrganizationChange } from '@crawlfoundry/contracts/organization'
import { organizationService } from '@crawlfoundry/core'
import { organizations, type Database, type Principal } from '@crawlfoundry/database'

type Place = {
  app: Database
  db: Pick<Client, 'query'>
  owner: Extract<Principal, { kind: 'session' }>
  org: OrganizationId
}
type Counter = { reserved: number; consumed: number }

export function dayLimit({ app, db, owner, org }: Place) {
  const service = organizationService(app, randomBytes(32))
  const change = async (command: OrganizationChange) => {
    const info = await app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const who = { ...owner, expectedAccess: info.accessRevision }
    return service.change(who, org, { revision: info.revision, change: command })
  }
  const set = (maximumCents: number) => change({ action: 'dailyLimit', maximumCents })
  const counter = async (period: 'daily' | 'monthly') =>
    (
      await db.query<Counter>(
        `SELECT c.reserved,c.consumed FROM billing.counter c JOIN billing.budget b ON b.id=c.budget
         WHERE b.kind='organization' AND b.subject=$1 AND b.unit='cents' AND b.period=$2
           AND c."window"=CASE $2 WHEN 'daily' THEN floor(extract(epoch FROM clock_timestamp())/86400)::text
             ELSE 'monthly' END`,
        [org, period],
      )
    ).rows[0]
  return {
    change,
    set,
    counter,
    // Every purchase always reserved on the monthly limit, so its counter says what the day must hold.
    first: async (expected: Counter) => {
      const total = expected.reserved + expected.consumed
      assert.ok(total > 0)
      assert.deepEqual(await counter('monthly'), expected)
      await assert.rejects(set(total - 1), { code: 'limit_reached' })
      assert.equal(await counter('daily'), undefined)
      await set(total)
      assert.deepEqual(await counter('daily'), expected)
      // Another value counts nothing twice. It also leaves room for what the test buys next.
      await assert.rejects(set(total - 1), { code: 'limit_reached' })
      await set(100_000)
      assert.deepEqual(await counter('daily'), expected)
    },
    // Everything ended: the same charge in both, and no reservation is left behind.
    ended: async (consumed: number) => {
      assert.deepEqual(await counter('monthly'), { reserved: 0, consumed })
      assert.deepEqual(await counter('daily'), { reserved: 0, consumed })
    },
  }
}
