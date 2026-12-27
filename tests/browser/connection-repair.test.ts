// "Connect" and "Fix" on the page of the organization open the window of the service for the
// website it is about. Nothing jumps to another page, and the visitors so far stay.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

async function agency() {
  const { providers, state } = analyticsFixture()
  await using open = new AsyncDisposableStack()
  const p = open.use(await product(providers))
  const { site, page } = p
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  open.defer(() => admin.end())
  const owner = await featureClient(site, 'owner')
  const { sites } = await owner.dashboard()
  const { a, b } = site.fixture
  const first = sites.find((row) => row.workspaceId === a) ?? assert.fail()
  const second = sites.find((row) => row.workspaceId === b) ?? assert.fail()
  const login = {
    provider: 'umami',
    auth: {
      kind: 'server',
      address: 'https://metrics.example',
      username: 'manager',
      password: 'synthetic',
    },
  }
  const { items } = (await ok(await owner.call('sources/sites', login))) as {
    items: { id: string }[]
  }
  const input = { login, target: items[0]?.id }
  const linked = ConnectResult.parse(
    await ok(await owner.call('sources/connect', { request: randomUUID(), input })),
  )
  assert.ok(linked.ok && linked.state.source)
  await admin.query(
    "INSERT INTO data.page_behavior(source,day,path,event,target,count) VALUES($1,1,'/rosen','view','',7)",
    [linked.state.source.id],
  )
  const moved = open.move()
  return {
    ...p,
    state,
    first,
    second,
    source: linked.state.source.id,
    address: `${site.origin}/#/org/einstellungen?s=connections&org=${first.organizationId}&site=${a}`,
    tiles: page.locator('.services'),
    // The next check is not held back by the last one.
    rest: () => admin.query('UPDATE data.measurement_source SET attempted_at=1'),
    // The connection and what it has gathered.
    kept: async () =>
      (
        await admin.query<{ id: string; created: string; views: number }>(
          `SELECT s.id,s.created_at created,coalesce(sum(b.count),0)::int views
           FROM data.measurement_source s LEFT JOIN data.page_behavior b ON b.source=s.id GROUP BY s.id,s.created_at`,
        )
      ).rows,
    [Symbol.asyncDispose]: () => moved.disposeAsync(),
  }
}

await test('fixing Umami says why, checks again and takes a new access without losing a visitor', async () => {
  await using g = await agency()
  const { page, state, tiles } = g
  const guide = guided(page, 'umami')
  state.refuse = true
  await g.rest()
  const owner = await featureClient(g.site, 'owner')
  await ok(
    await owner.call('sources/refresh', { feature: 'monitoring', id: g.source, automatic: false }),
  )
  const before = await g.kept()
  assert.deepEqual(
    before.map((row) => [row.id, row.views]),
    [[g.source, 7]],
  )
  await page.goto(g.address)
  await tiles.getByText('1 mit Problem').waitFor()
  // Only one website is affected, so nobody is asked which one.
  await tiles.getByRole('button', { name: 'Beheben · Umami und andere', exact: true }).click()
  await guide.title('Umami liefert keine Zahlen')
  await guide.says('Umami lehnt den Zugang ab.')
  await guide.window.getByText('Deine bisherigen Zahlen bleiben, auch mit neuem Zugang.').waitFor()
  assert.match(new URL(page.url()).pathname, /^\/o\/[^/]+\/settings\/connections/)
  await guide.looks('problem')
  // The window has an address and stands there again after a reload.
  await page.reload()
  await guide.title('Umami liefert keine Zahlen')

  await g.rest()
  await guide.press('Nochmal prüfen')
  await guide.says('Umami lehnt den Zugang ab.')
  await guide.press('Neu verbinden')
  await guide.title('Wo läuft Umami?')
  await guide.window.getByRole('radio', { name: /Auf eigenem Server/ }).check({ force: true })
  await guide.field('address').fill('https://metrics.example')
  await guide.next()
  await guide.field('user').fill('reader')
  await guide.field('password').fill('wrong-password')
  await guide.says('Benutzername oder Passwort stimmt nicht.')
  await guide.looks('anmeldung-falsch')
  state.refuse = false
  await guide.field('user').fill('reader')
  await guide.field('password').fill('synthetic')
  await guide.says('Die Zahlen kommen an.')
  await guide.press('Fertig')
  await guide.title('Umami ist verbunden')
  await guide.press('Schließen')
  await guide.window.waitFor({ state: 'hidden' })
  await tiles.getByText('1 mit Problem').waitFor({ state: 'hidden' })
  // The connection is the same one, with everything it has gathered.
  assert.deepEqual(await g.kept(), before)
  g.clean()
})

await test('with several websites the window asks for which one, then opens right there', async () => {
  await using g = await agency()
  const { page, state, tiles, first, second } = g
  const guide = guided(page, 'verbindungen')
  await page.goto(g.address)
  // Umami counts on one website, so only the other one is left.
  await tiles.getByRole('button', { name: 'Umami und andere verbinden', exact: true }).click()
  await guide.title('Wer zählt deine Besucher?')
  await guide.window.getByText(second.domain).waitFor()
  await guide.press('Später weiter')
  await guide.window.waitFor({ state: 'hidden' })
  // IndexNow is missing on both.
  await tiles.getByRole('button', { name: 'IndexNow verbinden', exact: true }).click()
  await guide.title('Welche Website?')
  await guide.window.getByText(second.domain).waitFor()
  assert.equal(await guide.window.getByRole('radio').count(), 2)
  await guide.looks('welche-website')
  await guide.window.getByRole('radio', { name: new RegExp(second.domain) }).check({ force: true })
  await guide.next()
  await page.getByRole('dialog').getByText(second.domain).first().waitFor()
  await page.keyboard.press('Escape')

  // A silent server is no refused access: checking again is the way.
  state.down = true
  await g.rest()
  const owner = await featureClient(g.site, 'owner')
  await ok(
    await owner.call('sources/refresh', { feature: 'monitoring', id: g.source, automatic: false }),
  )
  await page.reload()
  const list = page.locator('.site-services')
  await list.getByRole('button', { name: 'Verbindungen von ' + first.domain + ' ansehen' }).click()
  const detail = list.getByRole('region', { name: first.domain })
  await detail.getByRole('button', { name: /^Beheben · / }).click()
  await guide.title('Umami liefert keine Zahlen')
  await guide.says('Umami antwortet nicht.')
  state.down = false
  await g.rest()
  await guide.press('Nochmal prüfen')
  await guide.says('Die Zahlen kommen an.')
  await guide.title('Umami ist verbunden')
  g.clean()
})
