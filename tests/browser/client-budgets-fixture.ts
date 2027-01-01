import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { Page } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { OrganizationChange } from '@crawlfoundry/contracts/organization'
import { policy, startAudit } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { login } from '../client.ts'
import { completeBillingAudit } from '../billing-audit.ts'
import { featureClient, ok } from '../features.ts'
import { euro, standard } from '../setup.ts'
import { verifyLayout, windowSizes } from './checks.ts'
import type { product } from './product.ts'

type Site = Awaited<ReturnType<typeof product>>['site']
export const shotFolder = '.agent-work/staging/browser/'

// A client with one website and money to spend.
export async function budgets(site: Site, resources: AsyncDisposableStack) {
  const { org, owner, a, customerA } = site.fixture
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  await db.query("UPDATE app.customer SET name='Gartenbau Linde' WHERE id=$1", [customerA])
  await db.query('UPDATE billing.wallet SET balance=1000,price=100 WHERE organization_id=$1', [org])
  const cookie = await login(site, 'owner')
  // Somebody with every right, in another browser.
  async function change(command: OrganizationChange) {
    const root = site.origin + '/api/v1/'
    const data = Dashboard.parse(await (await fetch(root + 'dashboard', { headers: { cookie } })).json())
    const current = data.directory?.organizations.find((row) => row.organizationId === org)
    assert.ok(current)
    const result = await fetch(root + 'organizations/' + org + '/change', {
      method: 'POST',
      headers: {
        cookie,
        origin: site.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': current.accessRevision,
      },
      body: JSON.stringify({ revision: current.revision, change: OrganizationChange.parse(command) }),
    })
    assert.equal(result.status, 200, await result.text())
  }
  return {
    db,
    change,
    client: (maximumCents: number | null) =>
      change({ action: 'customerBudget', customerId: customerA, maximumCents }),
    website: (maximumCents: number | null) =>
      change({ action: 'siteBudget', workspaceId: a, maximumCents }),
    ceiling: (kind: 'customer' | 'workspace', ceilingCents: number | null) =>
      change({
        action: 'budgetCeiling',
        kind,
        target: kind === 'customer' ? customerA : a,
        ceilingCents,
      }),
    // One settled job of 0.80 EUR and one that still holds 1 EUR.
    async spend() {
      const worker = await openDatabase({
        ...{ url: site.urls.worker, role: 'worker' as const, epoch: site.epoch },
        policy,
      })
      resources.defer(() => worker.close())
      const start = () => startAudit(site.db, owner, a, randomUUID(), standard, euro)
      await completeBillingAudit(worker, (await start()).operationId, 80)
      await start()
    },
    async keywords(count: number) {
      const { call } = await featureClient(site, 'owner')
      const entries = Array.from({ length: count }, (_, n) => ({
        phrase: 'hochbeet ' + String(n + 1).padStart(2, '0'),
        topic: null,
      }))
      const place = { market: 'DE', language: 'de', device: 'mobile', engine: 'google', location: null }
      const saved = await call('keywords/import', {
        ...{ ...place, source: 'manual', list: null, maximumCents: 0, tracked: true, entries },
      })
      assert.equal(MutationResult.parse(await ok(saved)).ids.length, count)
    },
  }
}

// The page fits every screen. With CF_SHOTS it is also photographed there.
export async function everywhere(page: Page, name: string) {
  const before = page.viewportSize() ?? { width: 1440, height: 940 }
  // The message about the step before leaves by itself after a while. It would cover the page.
  const note = page.getByRole('status').getByRole('button', { name: 'Schließen' }).first()
  if (await note.isVisible()) await note.click({ timeout: 2000 }).catch(() => undefined)
  for (const [width, height] of windowSizes) {
    await page.setViewportSize({ width, height })
    await verifyLayout(page, name + ' ' + width)
    if (!process.env.CF_SHOTS) continue
    for (const theme of ['dark', 'light']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value
      }, theme)
      await page.screenshot({
        path: `${shotFolder}seite-${name}-${width}-${theme}.png`,
        fullPage: true,
        animations: 'disabled',
      })
    }
  }
  await page.setViewportSize(before)
}
export async function signIn(page: Page, origin: string, profile: 'owner' | 'editor' | 'reader') {
  const answer = await page.request.post(origin + '/api/v1/demo', {
    headers: { origin },
    data: { profile },
  })
  assert.equal(answer.status(), 200)
}
