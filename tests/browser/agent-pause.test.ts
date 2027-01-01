import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentsView } from '@crawlfoundry/contracts/agents'
import { agents } from '@crawlfoundry/database'
import { agent } from '../db/action-agent-fixture.ts'
import { accessibility } from './checks.ts'
import { product } from './product.ts'

const openAgents = () => product(undefined, undefined, undefined, { open: false })

async function pausedAgent(
  { site, page }: Awaited<ReturnType<typeof product>>,
  reason: 'user' | 'budget',
  stopping = false,
) {
  const { a, org, owner } = site.fixture
  const member = {
    ...agent('custom', 500, a),
    name: 'Pauseprobe für diese Website',
    workTypes: ['content.refresh' as const],
    state: 'paused' as const,
  }
  await site.db.write(owner, (tx) => agents.configureAgent(tx, org, member))
  const paused = member.name + ' ist pausiert'
  let manage = true
  await page.route('**/organizations/' + org + '/agents', async (route) => {
    const response = await route.fetch()
    const view = AgentsView.parse(await response.json())
    const row = view.agents.find((item) => item.agentId === member.agentId)!
    row.stopping = stopping
    if (reason === 'budget') row.pausedBy = 'budget'
    if (!manage) view.canManage = false
    await route.fulfill({ response, json: view })
  })
  await page.goto(site.origin + '/#/action?site=' + a + '&action=agenten')
  const row = page.getByRole('row', { name: /Pauseprobe/ })
  return {
    row,
    paused,
    member,
    stopped: () => {
      stopping = false
    },
    readOnly: () => {
      manage = false
    },
  }
}

await test('the agent shows stopping until the last run ends', async () => {
  await using p = await openAgents()
  const { row, paused, member, stopped } = await pausedAgent(p, 'user', true)
  await row.getByText('Wird beendet', { exact: true }).first().waitFor()
  assert.equal(await row.getByText(paused, { exact: true }).count(), 0)
  stopped()
  await row.getByText(paused, { exact: true }).waitFor()
  await row.getByRole('button', { name: 'Fortsetzen', exact: true }).first().waitFor()
  assert.equal(await row.getByText('Wird beendet', { exact: true }).count(), 0)
  const actions = row.getByRole('cell').last()
  await actions.getByRole('button', { name: member.name + ' fortsetzen' }).waitFor()
})

await test('paused agent text meets AA contrast in both themes', async () => {
  await using p = await openAgents()
  const { page } = p
  const { row, paused } = await pausedAgent(p, 'user')
  await row.getByText(paused, { exact: true }).waitFor()
  for (const theme of ['light', 'dark']) {
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme)
    await accessibility(page, '.ac-agent[data-paused]')
  }
})

await test('only managers can change the budget instead of resuming a budget pause', async () => {
  await using p = await openAgents()
  const { page } = p
  const { row, member, readOnly } = await pausedAgent(p, 'budget')
  const change = { name: 'Budget ändern', exact: true }
  // The strict locator also proves that the row offers it only once.
  await row.getByRole('button', change).waitFor()
  assert.equal(await row.getByRole('button', { name: /fortsetzen/i }).count(), 0)
  await row.getByRole('button', change).click()
  const dialog = page.getByRole('dialog', { name: 'Budget von ' + member.name })
  await dialog.waitFor()
  const budget = dialog.getByRole('textbox')
  const save = dialog.locator('button[type=submit]')
  await budget.fill('1.000')
  await dialog.getByRole('alert').waitFor()
  assert.ok(await save.isDisabled())
  await budget.fill('10,50')
  assert.ok(await save.isEnabled())
  assert.equal(await dialog.getByRole('alert').count(), 0)

  readOnly()
  await page.reload()
  await row.getByText(/Monatsbudget aufgebraucht/).waitFor()
  assert.equal(await row.getByRole('button', change).count(), 0)
})
