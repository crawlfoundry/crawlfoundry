import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentsView } from '@crawlfoundry/contracts/agents'
import { agents } from '@crawlfoundry/database'
import { agent } from '../db/action-agent-fixture.ts'
import { product } from './product.ts'

await test('the agent shows stopping until the last run ends', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  const { a, org, owner } = site.fixture
  const member = {
    ...agent('custom', 500, a),
    name: 'Pauseprobe für diese Website',
    workTypes: ['content.refresh' as const],
    state: 'paused' as const,
  }
  await site.db.write(owner, (tx) => agents.configureAgent(tx, org, member))
  let stopping = true
  await page.route('**/organizations/' + org + '/agents', async (route) => {
    const response = await route.fetch()
    const view = AgentsView.parse(await response.json())
    const row = view.agents.find((item) => item.agentId === member.agentId)!
    row.stopping = stopping
    await route.fulfill({ response, json: view })
  })
  await page.goto(site.origin + '/#/action?site=' + a + '&action=agenten')
  const row = page.getByRole('row', { name: /Pauseprobe/ })
  await row.getByText('Wird beendet', { exact: true }).first().waitFor()
  assert.equal(await row.getByText('Pausiert', { exact: true }).count(), 0)
  stopping = false
  await row.getByText('Pausiert', { exact: true }).first().waitFor()
  assert.equal(await row.getByText('Wird beendet', { exact: true }).count(), 0)
})
