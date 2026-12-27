import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ApproveTask, ProposalId } from '@crawlfoundry/contracts/agents'
import { createPackage, getAuditDetails, getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { agents, openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { admission, agent } from '../db/action-agent-fixture.ts'
import { standard } from '../setup.ts'
import { product } from './product.ts'

await test('a manager sees the exact instruction and cannot approve a replacement in an open dialog', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, accept, dialog } = p
  const { a, org, owner } = site.fixture
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const { operationId } = await startAudit(site.db, owner, a, randomUUID(), standard)
  await processAudit(worker, sampleSource, operationId)
  const { auditId } = await getOperation(site.db, owner, a, operationId)
  assert.ok(auditId)
  const audit = await getAuditDetails(site.db, owner, { workspaceId: a, auditId })
  const issue = audit.pages.flatMap((page) => page.findings).find((row) => row.rule === 'title_missing')
  assert.ok(issue)
  const { packageId } = await createPackage(site.db, owner, a, {
    auditId,
    urlId: issue.urlId,
    rule: issue.rule,
  })
  const maker = agent('content_maker', 100)
  await site.db.write(owner, (tx) => agents.configureAgent(tx, org, maker))
  const job = admission(maker, a, 0, { packageId })
  assert.equal(await worker.process((tx) => agents.admitRun(tx, job)), 'admitted')
  const generation = await worker.process((tx) => agents.claimRun(tx, job.runId, Date.now()))
  assert.ok(generation)
  const lease = { runId: job.runId, generation }
  async function submit(after: string) {
    const id = ProposalId.parse(randomUUID())
    const instruction = {
      steps: ['Prüfe den Seitentitel.'],
      pages: [{ url: 'https://garten.example/', before: 'Ohne Titel', after }],
    }
    assert.equal(
      await worker.process((tx) =>
        agents.propose(tx, lease, packageId, id, 'Seitentitel ergänzen', instruction, Date.now()),
      ),
      'ready',
    )
    return id
  }
  const first = await submit('Garten im Sommer')
  await page.goto(site.origin + '/#/action?site=' + a)
  await page.locator('.task-card .ac-open').filter({ hasText: 'Seitentitel fehlt' }).first().click()
  await click('Aufgabe öffnen')
  async function review() {
    const receipt = page.waitForResponse((r) => r.url().endsWith('/tasks/' + packageId + '/review'))
    await click('Freigeben')
    assert.equal((await receipt).status(), 200)
    const text = await dialog.innerText()
    assert.match(text, /Seitentitel ergänzen/)
    assert.match(text, /Prüfe den Seitentitel/)
    assert.match(text, /Vorher: Ohne Titel/)
    assert.match(text, /Deine Website bleibt unverändert/)
    return text
  }
  async function confirm(id: string, status: number) {
    const receipt = page.waitForResponse((r) => r.url().endsWith('/tasks/' + packageId + '/approve'))
    await accept('Freigeben')
    const response = await receipt
    const submitted = ApproveTask.parse(response.request().postDataJSON())
    assert.equal(submitted.target, 'result')
    assert.equal(submitted.proposalId, id)
    assert.equal(response.status(), status)
  }
  assert.match(await review(), /Nachher: Garten im Sommer/)
  const replacement = await submit('Garten im Winter')
  assert.doesNotMatch(await dialog.innerText(), /Garten im Winter/)
  await confirm(first, 409)
  await dialog.getByText(/Die Daten haben sich/).waitFor()
  await accept('Abbrechen')
  await page.reload()
  assert.match(await review(), /Nachher: Garten im Winter/)
  await confirm(replacement, 200)
  await dialog.waitFor({ state: 'hidden' })
  p.clean()
})
