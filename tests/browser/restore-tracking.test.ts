import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { analyticsFixture } from '../tracking.ts'
import { windowFits } from './checks.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

for (const de of [true, false]) {
  const language = de ? 'de' : 'en'
  await test('confirm an existing counter after a restore in ' + language, async () => {
    const { providers, calls, websites } = analyticsFixture()
    await using p = await product(providers)
    const { page, site, visible, click, accept, dialog, screens } = p
    const workspaceId = site.fixture.a
    await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + workspaceId)
    await visible('Noch keine Besucherdaten')
    await click('Monitoring einrichten')
    const guide = guided(page, 'recovery')
    await guide.next()
    await visible('Skript kopieren')
    await accept('Installation prüfen')
    await dialog.getByText('Noch kein Seitenaufruf empfangen').waitFor()
    await accept('Fertig')
    await visible('Letzte Besuche')
    const admin = new Client({ connectionString: site.urls.migrate })
    await admin.connect()
    let id: string
    try {
      const result = await admin.query<{ id: string }>(
        "UPDATE data.measurement_source SET epoch=$2 WHERE workspace_id=$1 AND provider='tracking' RETURNING id",
        [workspaceId, randomUUID()],
      )
      assert.equal(result.rowCount, 1)
      id = result.rows[0]!.id
    } finally {
      await admin.end()
    }
    assert.equal(websites.get(id), 'garten.example')
    calls.length = 0
    await page.reload()
    if (!de) await switchLanguage(page, 'EN')
    const notice = page.getByText(de ? /Die Messung pausiert nach/ : /Measurement is paused after/)
    await notice.first().waitFor()
    await click(de ? 'Beheben' : 'Fix')
    await guide.title(de ? 'Messung wieder einrichten' : 'Set up measurement again')
    assert.match(await dialog.innerText(), /garten\.example/)
    assert.equal(await dialog.locator('code').count(), 0)
    await screens('restore-' + language)
    for (const width of [1440, 390, 360, 320, 375]) {
      await page.setViewportSize({ width, height: width < 360 ? 690 : width < 390 ? 812 : 920 })
      await windowFits(page, 'restore-' + language + '-' + width)
      const removeButton = dialog.getByRole('button', {
        name: de ? 'Trennen' : 'Disconnect',
        exact: true,
      })
      const reuseButton = dialog.getByRole('button', {
        name: de ? 'Zähler übernehmen' : 'Reuse counter',
        exact: true,
      })
      const [removeRect, reuseRect] = await Promise.all([
        removeButton.boundingBox(),
        reuseButton.boundingBox(),
      ])
      assert.ok(removeRect && reuseRect)
      assert.ok(removeRect.x >= 8 && reuseRect.x + reuseRect.width <= width - 8)
      assert.ok(
        removeRect.x + removeRect.width + 8 <= reuseRect.x ||
          removeRect.y + removeRect.height + 8 <= reuseRect.y,
      )
    }
    const label = de ? 'Zähler übernehmen' : 'Reuse counter'
    assert.ok(!calls.includes('websites/' + id))
    websites.delete(id)
    await guide.press(label)
    const failure = de ? /Der Zähler ließ sich nicht bestätigen/ : /We could not confirm the counter/
    await dialog.getByText(failure).waitFor()
    assert.equal(await dialog.locator('code').count(), 0)
    assert.ok(!websites.has(id))
    await windowFits(page, 'restore-failed-' + language)
    websites.set(id, 'garten.example')
    await guide.press(label)
    await visible(de ? 'Skript kopieren' : 'Copy script')
    assert.match(await dialog.locator('code').first().innerText(), new RegExp(id))
    assert.ok(calls.includes('websites/' + id))
    assert.ok(!calls.includes('websites'))
    await page.keyboard.press('Escape')
    await page.reload()
    await page.locator('.monitor-metrics .figure').first().waitFor()
    assert.equal(await notice.count(), 0)
    p.clean()
  })
}
