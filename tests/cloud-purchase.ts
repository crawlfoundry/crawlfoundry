import { randomUUID } from 'node:crypto'
import { cloudMarket } from '@crawlfoundry/core/cloud-metrics'
import {
  recordAgreement,
  setPurchaseChannel,
  type SupplierAgreement,
} from '../packages/database/src/purchase-channel.ts'
import { cloudFixture, fingerprint } from './cloud-metrics.ts'

// A Cloud that sells under a written agreement instead of single approvals.
export async function agreedCloud(resources: AsyncDisposableStack, funded = true) {
  const cloud = await cloudFixture(resources, undefined, funded)
  const { cash, epoch, profile, rates, secret, org, a, owner } = cloud
  const agree = (override: Partial<SupplierAgreement> = {}) =>
    recordAgreement(
      cash,
      {
        epoch,
        channel: 'cloud',
        supplier: 'dataforseo',
        accountHash: profile,
        products: [
          'keywordMetrics',
          'organic',
          'keywordDiscovery',
          'area',
          'domainSnapshot',
          'marketLinks',
          'businessProfiles',
          'visibility',
        ],
        uses: ['app', 'wallet', 'report', 'export', 'reuse'],
        reference: 'agreement-' + randomUUID(),
        startsAt: Date.now() - 1000,
        endsAt: null,
        ...override,
      },
      fingerprint(randomUUID()),
    )
  const sell = (open: boolean) =>
    setPurchaseChannel(cash, { channel: 'cloud', supplier: 'dataforseo', open, by: 'operator' })
  const {
    rows: [site],
  } = await cash.query<{ customer: string }>(
    'SELECT customer_id AS customer FROM app.workspace WHERE id=$1',
    [a],
  )
  const scope = { org, site: a, customer: site?.customer ?? '' }
  const wallet = async (team: string = org) =>
    (
      await cash.query<{ balance: number; reserved: number }>(
        'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
        [team],
      )
    ).rows[0]
  // A welcome gift with its claim, as the account service books it.
  const gift = async (cents: number, person: string = owner.subject, team: string = org) => {
    const at = Date.now()
    const id = randomUUID()
    await cash.query('BEGIN')
    // Every gift counts against the campaign its operator approved.
    await cash.query(
      `INSERT INTO billing.welcome_campaign(total,daily,monthly,active)
       VALUES(100000,20000,50000,true) ON CONFLICT DO NOTHING`,
    )
    await cash.query('SELECT billing.grant_gift($1,$2,$3,$4,$5,$6,$7)', [
      team,
      id,
      randomUUID(),
      person,
      cents,
      at,
      at + 2592000000,
    ])
    await cash.query(
      `INSERT INTO billing.welcome_claim(beneficiary,organization_id,at,qualify_until,first_grant)
       VALUES($1,$2,$3,$4,$5)`,
      [person, team, at, at + 2592000000, id],
    )
    await cash.query('COMMIT')
    return id
  }
  // What one order took from gifts and from payments.
  const spent = async (order: string) =>
    (
      await cash.query<{ kind: string; cents: number }>(
        `SELECT g.kind,sum(CASE WHEN t.debit='available' THEN t.cents ELSE -t.cents END)::int AS cents
         FROM billing.ledger_event r JOIN billing.ledger_event e ON e.id=r.id OR (e.link=r.id AND e.kind='return')
         JOIN billing.ledger_transfer t ON t.event_id=e.id JOIN billing.ledger_event g ON g.id=t.grant_id
         WHERE r.kind='reserve' AND r.source_id=$1 GROUP BY g.kind ORDER BY g.kind`,
        [order],
      )
    ).rows
  return {
    ...cloud,
    agree,
    sell,
    wallet,
    gift,
    spent,
    scope,
    hosted: cloudMarket(rates),
    paid: cloudMarket(rates, secret.account),
  }
}
