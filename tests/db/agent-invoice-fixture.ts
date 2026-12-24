import assert from 'node:assert/strict'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { maintain } from '@crawlfoundry/database/operator'

// Both funding profiles use three synthetic one-cent supplier calls.
export async function checkAgentInvoice(
  url: string,
  epoch: string,
  organization: string,
  workspace: string,
  ids: [string, string, string],
  captured: number,
) {
  const now = Date.now()
  const scope = { organization, workspace, fromMs: now - 60_000, untilMs: now + 60_000 }
  const evidence = await maintain(url, epoch, {
    action: 'check-invoice',
    email: 'owner@demo.example',
    ...scope,
  })
  const items = ids.map((externalId) => ({ provider: 'openrouter', externalId, amountUsd: '0.01' }))
  const file = Invoice.parse({ ...scope, currency: 'USD', totalUsd: '0.03', items })
  const report = compareInvoice(file, evidence)
  assert.deepEqual(report.findings, [])
  assert.equal(
    report.orders.reduce((sum, o) => sum + (o.operatorCents ?? 0), 0),
    3,
  )
  assert.equal(
    report.orders.reduce((sum, o) => sum + o.walletCapturedCents, 0),
    captured,
  )
}
