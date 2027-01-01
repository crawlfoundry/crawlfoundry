import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ApproveTask, ProposalId, TaskReview } from '@crawlfoundry/contracts/agents'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  createPackage,
  getAuditDetails,
  getOperation,
  policy,
  startAudit,
  storeDocument,
} from '@crawlfoundry/core'
import { claimWork, createTask, submitResult } from '@crawlfoundry/core/task-work'
import { addInstruction } from '@crawlfoundry/core/tasks'
import { processAudit } from '@crawlfoundry/core/worker'
import { agents, openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { admission, agent } from '../db/action-agent-fixture.ts'
import { standard } from '../setup.ts'
import { windowEverywhere, windowSizes } from './checks.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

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
  // One run hands in one proposal, so every proposal comes from a run of its own.
  async function submit(after: string) {
    const job = admission(maker, a, 0, { packageId })
    assert.equal(await worker.process((tx) => agents.admitRun(tx, job)), 'admitted')
    const generation = await worker.process((tx) => agents.claimRun(tx, job.runId, Date.now()))
    assert.ok(generation)
    const lease = { runId: job.runId, generation }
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
    await worker.process((tx) =>
      agents.settleRun(tx, lease, { state: 'completed', chargedCents: 0 }, Date.now()),
    )
    return id
  }
  const first = await submit('Garten im Sommer')
  await page.goto(site.origin + '/#/action?site=' + a)
  await page.locator('.task-card .ac-open').filter({ hasText: 'Seitentitel fehlt' }).first().click()
  async function review(button = 'Freigeben') {
    const receipt = page.waitForResponse((r) => r.url().endsWith('/tasks/' + packageId + '/review'))
    await click(button)
    assert.equal((await receipt).status(), 200)
    const ticket = TaskReview.parse(await (await receipt).json())
    assert.ok(ticket.key && ticket.expiresAt > Date.now())
    assert.deepEqual(ticket.content.conflicts, [])
    // Nothing to compare with is not the same as nothing found.
    assert.equal(ticket.content.reason, 'no_facts')
    await dialog
      .getByText('Nicht verglichen. Für diese Website ist noch kein Wissen bestätigt.')
      .waitFor()
    assert.equal(await dialog.getByText('Kein Widerspruch').count(), 0)
    const text = await dialog.innerText()
    assert.match(text, /Seitentitel ergänzen/)
    assert.match(text, /Prüfe den Seitentitel/)
    assert.match(text, /Vorher\s+Ohne Titel/)
    assert.match(text, /Deine Website bleibt unverändert/)
    return text
  }
  async function confirm(id: string, status: number) {
    const receipt = page.waitForResponse((r) => r.url().endsWith('/tasks/' + packageId + '/approve'))
    await accept('Freigeben')
    const response = await receipt
    const submitted = ApproveTask.parse(response.request().postDataJSON())
    assert.equal(submitted.target, 'result')
    assert.ok(!('content' in submitted))
    assert.equal(submitted.proposalId, id)
    assert.equal(response.status(), status)
  }
  assert.match(await review(), /Nachher\s+Garten im Sommer/)
  const replacement = await submit('Garten im Winter')
  assert.doesNotMatch(await dialog.innerText(), /Garten im Winter/)
  await confirm(first, 409)
  await dialog.getByText('Text oder Wissen hat sich seit der Prüfung geändert').waitFor()
  assert.equal(await dialog.getByRole('button', { name: /freigeben/i }).count(), 0)
  assert.doesNotMatch(await dialog.innerText(), /Garten im Winter/)
  await windowEverywhere(page, 'freigabe-geaendert')
  // One click shows the new proposal and compares it. No run starts for that.
  assert.match(await review('Erneut prüfen'), /Nachher\s+Garten im Winter/)
  await confirm(replacement, 200)
  await dialog.waitFor({ state: 'hidden' })
  p.clean()
})

await test('a result is compared with the confirmed knowledge before a person approves it', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, context, page, accept, dialog } = p
  const { a, owner } = site.fixture
  const button = (name: string | RegExp) =>
    dialog.getByRole('button', { name, ...(typeof name === 'string' && { exact: true }) })
  const id = DocumentId.parse(randomUUID())
  const know = (count: number, version: number | null) =>
    storeDocument(site.db, owner, a, {
      id,
      version,
      title: 'Teamgröße',
      maximumCents: 0,
      body: {
        ...{ kind: 'note', category: 'fact', chamber: 'client', reviewed: true },
        ...{ content: `Unser Team hat ${count} Gärtner.`, origin: null, tags: [] },
      },
    })
  const { version } = await know(12, null)
  // One task per case, with a page for every text.
  async function handIn(goal: string, texts: string[], steps = ['Setze den Text auf die Seite.']) {
    const { packageId } = await createTask(site.db, owner, a, {
      from: 'free',
      task: { goal, rationale: 'Der Text ist veraltet.' },
    })
    await claimWork(site.db, owner, a, packageId, { key: randomUUID() })
    await submitResult(site.db, owner, a, packageId, {
      ...{ kind: 'instruction', summary: goal, key: randomUUID(), briefVersion: 1 },
      body: {
        steps,
        pages: texts.map((after, i) => ({ url: `https://garten.example/team/${i + 1}`, after })),
      },
    })
    return packageId
  }
  const show = async (packageId: string, name: string) => {
    await page.goto(site.origin + '/#/action?site=' + a + '&task=' + packageId)
    await page.getByRole('heading', { name, exact: true }).first().waitFor()
  }
  async function open(packageId: string, name: string) {
    await show(packageId, name)
    const receipt = page.waitForResponse((r) => r.url().endsWith('/tasks/' + packageId + '/review'))
    await page.getByRole('button', { name: 'Freigeben', exact: true }).first().click()
    return TaskReview.parse(await (await receipt).json())
  }
  async function decide(packageId: string, name: string) {
    const receipt = page.waitForResponse((r) => r.url().endsWith('/tasks/' + packageId + '/approve'))
    await accept(name)
    const response = await receipt
    const body: unknown = response.request().postDataJSON()
    // Only the receipt goes back, never what was found.
    assert.deepEqual(
      Object.keys(body as object)
        .filter((key) => key !== 'override')
        .sort(),
      ['briefVersion', 'expiresAt', 'key', 'proposalId', 'revision', 'target'],
    )
    return { status: response.status(), body: ApproveTask.parse(body) }
  }

  // Nothing found: one click is enough, without a step in between.
  const calm = await handIn('Startseite auffrischen', ['Im Garten blüht es das ganze Jahr.'])
  await open(calm, 'Startseite auffrischen')
  await dialog.getByText('Kein Widerspruch zum bestätigten Wissen.').waitFor()
  // The agent did not say what stood there before.
  await dialog.getByText('Nicht angegeben', { exact: true }).waitFor()
  assert.equal(await button('Trotzdem freigeben').count(), 0)
  assert.equal(await button('Zurück an den Agenten').count(), 0)
  await windowEverywhere(page, 'freigabe-klar')
  assert.equal((await decide(calm, 'Freigeben')).status, 200)
  await dialog.waitFor({ state: 'detached' })

  // Numbers without a source are a note and hold nobody up. A long result fits as well.
  const long = 'Der Garten braucht im Sommer viel Wasser und im Winter Ruhe. '
  const noted = await handIn(
    'Zahlen nennen',
    [40, 50, 60, 70, 80].map((n) => `Im Garten blühen ${n} Rosen. ` + long.repeat(14)),
    Array.from({ length: 6 }, (_, i) => `Schritt ${i + 1}: ` + long.repeat(8)),
  )
  const { content } = await open(noted, 'Zahlen nennen')
  assert.deepEqual([content.state, content.unproven.length], ['clear', 5])
  await dialog.getByText('Kein Widerspruch zum bestätigten Wissen.').waitFor()
  assert.equal(await button('Freigeben').isEnabled(), true)
  await windowEverywhere(page, 'freigabe-hinweis')
  // What does not fit is never lost.
  const after = dialog.locator('.gh-stage > section:not([inert]) .new .gh-text').first()
  const scrolled = () => after.evaluate((node) => node.scrollTop)
  assert.equal(await scrolled(), 0)
  await accept('Weiterlesen')
  assert.ok((await scrolled()) > 0)
  await dialog.getByRole('button', { name: 'Hinweise 5' }).click()
  await dialog.getByText('Nur ein Hinweis: 5 Stellen nennen Zahlen ohne Quelle.').waitFor()
  await dialog
    .getByText(/^Im Garten blühen 40 Rosen/)
    .last()
    .waitFor()
  // Every note at once, and neither view leaves a gap in any size.
  const view = dialog.locator('.gh-stage > section:not([inert])')
  assert.equal(await view.locator('.gh-both > li').count(), 5)
  await windowEverywhere(page, 'freigabe-hinweis-liste')
  const usual = page.viewportSize()!
  for (const [width, height] of windowSizes) {
    await page.setViewportSize({ width, height })
    const room = (await dialog.locator('.gh-stage').boundingBox())!.height
    const free = room - (await view.boundingBox())!.height
    assert.ok(free <= 100, `${width}: ${free} px free`)
  }
  await page.setViewportSize(usual)
  assert.equal((await decide(noted, 'Freigeben')).status, 200)
  await dialog.waitFor({ state: 'detached' })

  // Many conflicts: at most three at once and handing back is the main way on.
  const texts = [20, 21, 22, 23, 24, 25, 26].map((n) => `Unser Team hat ${n} Gärtner.`)
  const wrong = await handIn('Teamseiten schreiben', texts)
  await open(wrong, 'Teamseiten schreiben')
  await dialog.getByText('7 Stellen widersprechen deinem Wissen').waitFor()
  const rows = dialog.locator('.gh-stage > section:not([inert]) .gh-both > li')
  assert.equal(await rows.count(), 3)
  assert.match(
    await rows.first().innerText(),
    /\/team\/1\s+Im Text\s+Unser Team hat 20 Gärtner\.\s+Im Wissen\s+Unser Team hat 12 Gärtner\.\s+Teamgröße/,
  )
  // The same sentences are not told a second time as numbers without a source.
  assert.equal(await dialog.getByRole('button', { name: 'Hinweise' }).count(), 0)
  assert.equal(await button('Freigeben').count(), 0)
  assert.match((await button('Zurück an den Agenten').getAttribute('class')) ?? '', /primary/)
  assert.doesNotMatch((await button('Trotzdem freigeben').getAttribute('class')) ?? '', /primary/)
  assert.equal(await dialog.getByText(/veröffentlich/i).count(), 0)
  await windowEverywhere(page, 'freigabe-widerspruch')
  const link = rows.first().getByRole('link', { name: 'Teamgröße' })
  const target = (await link.getAttribute('href')) ?? ''
  assert.match(target, /\/knowledge\/\d+$/)
  const entry = await context.newPage()
  await entry.goto(new URL(target, site.origin).href)
  await entry.getByRole('heading', { name: 'Teamgröße', exact: true }).waitFor()
  await entry.getByText('Unser Team hat 12 Gärtner.').first().waitFor()
  await entry.close()
  const height = async () => (await dialog.boundingBox())?.height
  const before = await height()
  await dialog.getByText('1 bis 3 von 7').first().waitFor()
  await dialog.getByRole('button', { name: 'Nächste Seite' }).first().click()
  await dialog.getByText('Unser Team hat 23 Gärtner.').first().waitFor()
  await dialog.getByRole('button', { name: 'Nächste Seite' }).first().click()
  await dialog.getByText('7 bis 7 von 7').first().waitFor()
  assert.equal(await rows.count(), 1)
  assert.equal(await height(), before)
  await dialog.getByRole('button', { name: 'Ergebnis' }).click()
  await dialog.getByText('Deine Website bleibt unverändert').waitFor()
  assert.equal(await height(), before)
  await windowEverywhere(page, 'freigabe-widerspruch-ergebnis')

  // The instruction starts with the findings and stays editable.
  await accept('Zurück an den Agenten')
  const words = dialog.getByRole('textbox')
  const draft = await words.inputValue()
  assert.match(draft, /^Bitte passe den Text an das bestätigte Wissen an\.\n/)
  assert.match(
    draft,
    /Unter \/team\/1 steht „Unser Team hat 20 Gärtner“\. Im Wissen „Teamgröße“ steht dagegen „Unser Team hat 12 Gärtner“\./,
  )
  await windowEverywhere(page, 'freigabe-zurueck')
  await words.fill(draft + '\nNenne nur die Zahl aus dem Wissen.')
  const sent = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().includes('/tasks/' + wrong + '/'),
  )
  await accept('Zurückgeben')
  assert.ok((await sent).ok())
  await dialog.waitFor({ state: 'detached' })
  await page.getByText('Nenne nur die Zahl aus dem Wissen.').first().waitFor()
  await page.getByRole('button', { name: 'Freigeben', exact: true }).waitFor({ state: 'detached' })
  // It stays readable as returned and the task waits for its next start, here and in the plan.
  const old = page.locator('.ac-results li').filter({ hasText: 'Teamseiten schreiben' })
  await old.getByText('Zurückgegeben', { exact: true }).waitFor()
  assert.match(await old.innerText(), /Unser Team hat 20 Gärtner/)
  // The whole instruction stands once, one line for each passage. The history names it.
  const told = page.locator('.ac-timeline li').last().locator('.ac-what')
  assert.match(
    await told.innerText(),
    /^Bitte passe den Text an das bestätigte Wissen an\.\s+Weiterlesen$/,
  )
  await told.getByRole('button', { name: 'Weiterlesen' }).click()
  const whole = page.locator('.ac-quote').last()
  assert.equal(await whole.evaluate((node) => node === document.activeElement), true)
  const lines = (await whole.innerText()).split('\n')
  assert.equal(lines.length, texts.length + 2)
  assert.match(lines[7]!, /^Unter \/team\/7 steht/)
  await page.getByRole('button', { name: 'Agent starten', exact: true }).waitFor()
  await p.screens('freigabe-zurueckgegeben')
  await page.goto(site.origin + '/#/action?site=' + a)
  const card = page.locator('.task-card').filter({ hasText: 'Teamseiten schreiben' })
  await card.getByText('Zurückgegeben', { exact: true }).waitFor()
  await card.getByRole('button', { name: 'Agent starten: Teamseiten schreiben' }).waitFor()
  assert.equal(await card.getByText(/Freigabe/).count(), 0)
  const approved = page.locator('.task-card').filter({ hasText: 'Startseite auffrischen' })
  await approved.getByText('Freigegeben', { exact: true }).waitFor()
  await p.screens('freigabe-plan')

  // One conflict and its result stand below each other in every size, without a switch.
  async function together(name: string) {
    await windowEverywhere(page, name)
    const before = page.viewportSize()!
    for (const [width, height] of windowSizes) {
      await page.setViewportSize({ width, height })
      assert.equal(await dialog.locator('.gh-stage[data-below]').count(), 1, name + ' ' + width)
      assert.equal(await button('Ergebnis').count(), 0)
    }
    await page.setViewportSize(before)
  }
  const steps = ['Teamzahl anpassen.', 'Foto des Teams tauschen.', 'Seite neu veröffentlichen.']
  const both = await handIn('Teamzahl angleichen', ['Unser Team hat 14 Gärtner.'], steps)
  await open(both, 'Teamzahl angleichen')
  await dialog.getByText('Eine Stelle widerspricht deinem Wissen').waitFor()
  await dialog.getByText('Foto des Teams tauschen.').waitFor()
  await together('freigabe-ein-widerspruch')
  await accept('Abbrechen')
  await dialog.waitFor({ state: 'detached' })
  // The longest text of a page below its conflict as well. Its text reads on where it is.
  const full = ['Unser Team hat 14 Gärtner. ' + long.repeat(15)]
  const written = await handIn('Langer Text über das Team', full)
  await open(written, 'Langer Text über das Team')
  await dialog.getByText('Eine Stelle widerspricht deinem Wissen').waitFor()
  await together('freigabe-langer-text')
  await button('Weiterlesen').click()
  await accept('Abbrechen')
  await dialog.waitFor({ state: 'detached' })
  const two = await handIn('Zwei Teamseiten angleichen', texts.slice(0, 2), steps)
  await open(two, 'Zwei Teamseiten angleichen')
  await dialog.getByText('2 Stellen widersprechen deinem Wissen').waitFor()
  await windowEverywhere(page, 'freigabe-zwei-widersprueche')
  await accept('Abbrechen')
  await dialog.waitFor({ state: 'detached' })

  // The knowledge moved on while the window was open, then the check ran out.
  const late = await handIn('Neues Team vorstellen', ['Unser Team hat 15 Gärtner.'])
  await open(late, 'Neues Team vorstellen')
  await dialog.getByText('Eine Stelle widerspricht deinem Wissen').waitFor()
  await know(15, version)
  const stale = await decide(late, 'Trotzdem freigeben')
  assert.deepEqual([stale.status, 'override' in stale.body && stale.body.override], [409, true])
  await dialog.getByText('Text oder Wissen hat sich seit der Prüfung geändert').waitFor()
  await page.route(
    '**/tasks/' + late + '/review',
    async (route) => {
      const response = await route.fetch()
      const json = TaskReview.parse(await response.json())
      await route.fulfill({ response, json: { ...json, expiresAt: Date.now() + 1500 } })
    },
    { times: 1 },
  )
  await accept('Erneut prüfen')
  await dialog.getByText('Kein Widerspruch zum bestätigten Wissen.').waitFor()
  await dialog.getByText('Die Prüfung ist abgelaufen').waitFor()
  assert.equal(await button('Freigeben').count(), 0)
  await accept('Erneut prüfen')
  await dialog.getByText('Kein Widerspruch zum bestätigten Wissen.').waitFor()
  assert.equal((await decide(late, 'Freigeben')).status, 200)
  await dialog.waitFor({ state: 'detached' })

  // Somebody hands it back meanwhile. Nobody can approve that result any more, and the
  // window says so instead of asking for one check after the other.
  const moved = await handIn('Garten beschreiben', ['Im Garten blüht es im Mai.'])
  await open(moved, 'Garten beschreiben')
  await dialog.getByText('Kein Widerspruch zum bestätigten Wissen.').waitFor()
  await addInstruction(site.db, owner, a, moved, { text: 'Nenne den Juni.', key: randomUUID() })
  assert.equal((await decide(moved, 'Freigeben')).status, 409)
  await accept('Erneut prüfen')
  await dialog.getByText('Dieser Vorschlag gilt nicht mehr').waitFor()
  assert.equal(await dialog.getByRole('button', { name: /freigeben|prüfen/i }).count(), 0)
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Freigeben', exact: true }).waitFor({ state: 'detached' })

  // An exception is possible and stays in the history as a sentence with person and time.
  const forced = await handIn('Teamseite trotzdem ändern', ['Unser Team hat 30 Gärtner.'])
  await open(forced, 'Teamseite trotzdem ändern')
  await button('Trotzdem freigeben').waitFor()
  const exception = await decide(forced, 'Trotzdem freigeben')
  assert.equal(exception.status, 200)
  assert.equal('override' in exception.body && exception.body.override, true)
  await dialog.waitFor({ state: 'detached' })
  const step = (text: string) => page.locator('.ac-timeline li').filter({ hasText: text })
  const german = step('Hat trotz Widerspruch zum Wissen freigegeben')
  assert.match(await german.innerText(), /^Du\s/)
  assert.ok(await german.locator('time').getAttribute('datetime'))
  assert.equal(await german.locator('.ac-result').innerText(), '')
  assert.equal(await page.getByText(/Content override|[0-9a-f]{64}/).count(), 0)
  await p.screens('freigabe-verlauf')
  await switchLanguage(page, 'EN')
  await step('Approved despite a conflict with the knowledge').waitFor()
  await switchLanguage(page, 'DE')

  // Somebody else reads who it was. Without the right to approve there is nothing to press.
  const waiting = await handIn('Noch eine Teamseite', ['Unser Team hat 40 Gärtner.'])
  for (const profile of ['editor', 'reader'] as const) {
    const signedIn = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile },
    })
    assert.equal(signedIn.status(), 200)
    await show(forced, 'Teamseite trotzdem ändern')
    await page.reload()
    await german.waitFor()
    const [who] = (await german.locator('.ac-actor').innerText()).split('\n')
    assert.ok(who && who !== 'Du' && who !== 'Teammitglied', profile)
    await show(waiting, 'Noch eine Teamseite')
    await page
      .getByText(/Unser Team hat 40 Gärtner/)
      .first()
      .waitFor()
    assert.equal(await page.getByRole('button', { name: /freigeben/i }).count(), 0, profile)
  }
  p.clean()
})
