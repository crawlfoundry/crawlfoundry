import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Browse, DomainSnapshot, Index } from '@crawlfoundry/contracts/documents'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'

const day = 86400000
const date = (days: number) => new Date(Date.now() - days * day).toISOString().slice(0, 10)
const market = { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null }

await test('domain history crosses catalog pages, isolates each series and opens exact keyword and URL evidence', async () => {
  await using p = await product()
  const { site, page, visible, click, dialog, screens } = p
  const owner = await featureClient(site, 'owner')
  const domain = 'shop.garten.example'
  const url = 'https://' + domain + '/'
  const hit = (position: number, slug: string) => [{ position, url: url + slug }]
  const snapshot = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain,
    market,
    date: date(0),
    origin: 'history',
    source: 'Datei A',
    sourceVersion: '1',
    depth: 20,
    partial: false,
    rows: [
      { phrase: 'Rosen', organic: hit(5, 'neu') },
      { phrase: 'Beet', organic: hit(8, 'beet') },
      { phrase: 'Wiese', organic: [] },
      { phrase: 'Stauden', organic: hit(3, 'stauden') },
      { phrase: 'Kräuter', organic: [{ position: 2, url: 'https://fremd.example/' }] },
      { phrase: 'Angebot', paid: hit(1, 'ad') },
    ],
  })
  async function save(body: DomainSnapshot) {
    const id = randomUUID()
    await ok(
      await owner.call('documents/save', {
        id,
        title: 'Import ' + body.date,
        body,
        version: null,
        maximumCents: 0,
      }),
    )
    return id
  }
  const older = await save({
    ...snapshot,
    date: date(95),
    rows: [
      { phrase: 'ROSEN', organic: hit(9, 'alt') },
      { phrase: 'Beet', organic: [] },
      { phrase: 'Wiese', organic: hit(3, 'wiese') },
      { phrase: 'Stauden', organic: hit(3, 'stauden') },
      { phrase: 'Kräuter', organic: hit(1, 'kraut') },
      { phrase: 'Früher', organic: hit(1, 'frueher') },
    ],
  })
  // The comparison baseline sits beyond the selector's first page of 25.
  for (let i = 2; i < 26; i++) {
    await save({
      ...snapshot,
      date: date(i),
      sourceVersion: '2',
      rows: [{ phrase: 'Andere Version', organic: [] }],
    })
  }
  const partial = await save({
    ...snapshot,
    date: date(1),
    partial: true,
    total: 32,
    rows: [{ phrase: 'Rosen', organic: hit(1, 'zwischenstand') }],
  })
  const current = await save(snapshot)
  const reads = new Set<string>()
  const writes: string[] = []
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname
    if (path.includes('/documents/domainSnapshot/')) reads.add(path.split('/').at(-1) ?? '')
    if (/\/(keywords\/|documents\/(save|remove|take-market))/.test(path)) writes.push(path)
  })
  await page.goto(
    site.origin +
      '/#/domain?site=' +
      site.fixture.a +
      '&term=' +
      domain +
      '&zeit=180&marketDoc=' +
      current,
  )
  const tabs = page.getByRole('navigation', { name: 'Domain-Übersicht' })
  const tab = (name: string) => tabs.getByRole('button', { name, exact: true }).click()
  await visible('Organisch · 4 von 6 Keywords geprüft')
  let mismatch = true
  await page.route('**/documents/browse', async (route) => {
    if (mismatch && Browse.parse(route.request().postDataJSON()).page === 2) {
      mismatch = false
      const response = await route.fetch()
      const index = Index.parse(await response.json())
      await route.fulfill({ response, json: { ...index, workspaceId: site.fixture.b } })
    } else await route.continue()
  })
  await tab('Verlauf')
  await visible('Die Anfrage hat sich geändert. Bitte öffne die Website erneut.')
  assert.equal(await page.locator('.do-history-point').count(), 0)
  await click('Erneut versuchen')
  await visible('3 von 3 Messständen der Reihe')
  await visible('Bilanz 0')
  await visible('Ø Schwankung 2 Plätze bei 2 Treffern')
  await visible('Teilstand ohne Änderungsvergleich')
  assert.equal(await page.locator('.do-history-point').count(), 3)
  assert.deepEqual(reads, new Set([older, partial, current]))
  const matrix = page.locator('.do-matrix')
  await matrix.locator('summary').click()
  assert.equal(await matrix.locator('tbody tr').count(), 6)
  const row = (name: string) => matrix.getByRole('row').filter({ hasText: name })
  assert.equal(await row('Kräuter').locator('td').last().innerText(), '?')
  assert.equal(await row('Wiese').locator('td').last().innerText(), '>20 ↓')
  assert.equal(await row('Früher').locator('td').last().innerText(), '–')
  assert.doesNotMatch(await matrix.innerText(), /Angebot|Andere Version/)
  await screens('domain-matrix')
  await matrix.getByRole('combobox', { name: 'Änderung im Verlauf' }).selectOption('rnChanges')
  assert.equal(await matrix.locator('tbody tr').count(), 1)
  await row('Rosen').locator('td').last().getByRole('button').press('Enter')
  await dialog.getByRole('link', { name: url + 'alt' }).waitFor()
  await dialog.getByRole('link', { name: url + 'neu' }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /zwischenstand/)
  await screens('domain-matrix-evidence')
  await page.keyboard.press('Escape')
  await page
    .locator('.do-history-point')
    .first()
    .getByRole('button', { name: 'URL-Wechsel · 1' })
    .click()
  await page
    .getByRole('table', { name: 'Rankings', exact: true })
    .getByRole('button', { name: 'Trefferseiten für Rosen' })
    .waitFor()
  assert.equal(await page.getByRole('combobox', { name: 'Ranking-Gruppe' }).inputValue(), 'switched')
  await tab('Seiten')
  const shifts = page.locator('.do-page-shifts')
  await shifts.locator('summary').click()
  await shifts.getByRole('button', { name: 'Verloren · 1' }).click()
  await shifts.getByText('Wiese', { exact: true }).waitFor()
  await shifts.getByText(url + 'wiese', { exact: true }).waitFor()
  await screens('domain-url-loss')
  const filter = page.getByRole('searchbox', { name: 'Keyword oder URL suchen' })
  await filter.fill('/alt')
  await shifts.getByRole('button', { name: 'URL-Wechsel · 1', pressed: true }).waitFor()
  await shifts.getByText(url + 'alt', { exact: true }).waitFor()
  assert.equal(await shifts.getByText('Verloren · 1').count(), 0)
  await filter.fill('/wiese')
  await shifts.getByRole('button', { name: 'Verloren · 1', pressed: true }).waitFor()
  await shifts.getByText(url + 'wiese', { exact: true }).waitFor()
  await tab('Verlauf')
  await periodPicker(page).choose(7)
  await visible('2 von 2 Messständen der Reihe')
  await matrix.locator('summary').click()
  assert.equal(await page.locator('.do-changes').count(), 0)
  assert.doesNotMatch(await matrix.innerText(), /↑|↓/)
  await click('Dunkle Darstellung')
  await click('Sprache wechseln · EN')
  await visible('2 of 2 snapshots in this series')
  await screens('domain-matrix-en-dark')
  assert.deepEqual(writes, [])
  p.clean()
})

await test('the own domain keeps website link evidence and monitored keywords separate from imported market snapshots', async () => {
  await using p = await product()
  const { site, page, click, visible, dialog, screens } = p
  const owner = await featureClient(site, 'owner')
  const id = randomUUID()
  const link = {
    from: 'https://quelle.example/seite',
    to: 'https://garten.example/a',
    first: date(10),
    lost: null,
    anchor: 'Ratgeber',
    follow: true,
  }
  await ok(
    await owner.call('documents/save', {
      id,
      title: 'Eigene Linkliste',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'links',
        domain: 'garten.example',
        date: date(0),
        partial: true,
        links: [
          link,
          { ...link, from: 'https://quelle.example/zweite', anchor: null, follow: null },
          { ...link, from: 'https://archiv.example/alt', lost: date(2) },
        ],
      },
    }),
  )
  const { ids } = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        ...market,
        source: 'manual',
        list: null,
        tracked: true,
        maximumCents: 0,
        entries: [{ phrase: 'Rosen', topic: null }],
      }),
    ),
  )
  for (const days of [10, 1]) {
    await ok(
      await owner.call('keywords/readings', {
        id: ids[0],
        reading: {
          kind: 'serp',
          source: 'manual',
          costCents: 0,
          observedAt: Date.now() - days * day,
          value: {
            depth: 2,
            results: [1, 2].map((organic) => ({
              organic,
              absolute: organic,
              title: null,
              url: organic === (days === 10 ? 2 : 1) ? link.to : 'https://fremd.example/',
            })),
          },
        },
      }),
    )
  }
  const start = site.origin + '/#/domain?site=' + site.fixture.a
  await page.goto(start)
  const picked = page.locator('.do-link-row').filter({ hasText: 'quelle.example' })
  await picked.waitFor()
  assert.match(await picked.innerText(), /2/)
  await page.locator('.do-link-row').filter({ hasText: 'Ratgeber' }).press('Enter')
  await dialog.getByRole('link', { name: link.from, exact: true }).waitFor()
  await dialog.getByRole('link', { name: link.to, exact: true }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /archiv|zweite/)
  await screens('domain-website-link-proof')
  await page.keyboard.press('Escape')
  await page.locator('.do-snapshots').getByRole('button', { name: 'Gestiegen · 1' }).click()
  // A movement opens the keyword tab of the rankings with that quick filter set.
  await page.waitForFunction(() => new URL(location.href).searchParams.get('show') === 'up')
  const winners = page
    .getByRole('main')
    .getByRole('group', { name: 'Schnellfilter' })
    .getByRole('button', { name: /^Gewinner/ })
  await winners.waitFor()
  assert.equal(await winners.getAttribute('aria-pressed'), 'true')
  assert.equal(new URL(page.url()).searchParams.get('view'), 'keywords')
  await page.goto(start + '&zeit=7')
  await picked.waitFor()
  await page.locator('.do-snapshots').getByText('Beobachtete Keywords', { exact: true }).waitFor()
  assert.equal(
    await page.locator('.do-snapshots').getByRole('button', { name: 'Gestiegen · 1' }).count(),
    0,
  )
  await page
    .getByRole('navigation', { name: 'Domain-Übersicht' })
    .getByRole('button', { name: 'Backlinks' })
    .click()
  await visible('Eigene Linkliste')
  await screens('domain-local-backlinks')
  await click('Backlinks öffnen')
  // The address names the saved link list by its readable number (ADR 0010).
  await page.waitForURL(
    (url) => url.pathname.endsWith('/backlinks') && url.searchParams.get('entry') === '1',
  )
  await page.getByRole('table', { name: 'Einzelne Links' }).first().waitFor()
  p.clean()
})
