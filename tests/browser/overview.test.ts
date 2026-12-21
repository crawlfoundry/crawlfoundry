import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { googleFixture } from '../google.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('overview links the eight available tools, shows its first steps without examples and only reads the selected workspace', async () => {
  const { providers, property, calls } = googleFixture()
  await using p = await product(providers)
  const { site, page, click, visible, screens } = p
  const main = page.getByRole('main')
  const board = main.locator('.ov-board')
  const metrics = board.locator('.ov-total strong')
  const tile = (name: string) => board.getByRole('region', { name, exact: true })
  const noPreview = async () => {
    await visible('Zum Site Audit')
    assert.doesNotMatch(
      await main.innerText(),
      /alpenrad\.de|21\.480|e-bike kaufen|Audit-Score|radhaus-lindner/,
    )
  }

  await page.route('**/sources/monitoring', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await click('garten.example')
  await visible('Erneut versuchen')
  await noPreview()
  await tile('Besucher').getByText('Abruf nicht möglich').waitFor()
  await click('Erneut versuchen')
  // Nothing measured yet: every tile names its first step, never example figures.
  await tile('Besucher').getByText('Noch keine Besucherquelle verbunden.').waitFor()
  const figures = await metrics.allTextContents()
  assert.equal(figures.length, 4)
  assert.ok(
    figures.every((value) => !/\d/.test(value)),
    figures.join(),
  )
  assert.equal(await board.getByRole('region').count(), 8)
  assert.equal(await main.getByText(/Beispieldaten|Example data/).count(), 0)
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await tile('Visitors').getByText('No analytics source connected yet.').waitFor()
  await screens('overview-english-dark')
  await click('Light theme')
  await click('Change language · DE')

  // Every card leads to the readable address of its tool inside this workspace.
  const destinations = [
    ['Alle Besucherdaten', 'overview/visitors'],
    ['Alle Google-Daten', 'overview/search'],
    ['Alle Rankings', 'rankings'],
    ['Zum Site Audit', 'audit'],
    ['Zur Keyword-Datenbank', 'keywords/library'],
    ['Domains und Wettbewerber', 'competitors'],
    ['Alle KI-Daten', 'overview/ai'],
    ['Zu den Backlinks', 'backlinks'],
  ] as const
  const home = new URL(page.url()).pathname
  assert.match(home, /^\/o\/studio-nord\/w\/[a-z0-9-]+$/)
  for (const [name, path] of destinations) {
    const action = board.getByRole('button', { name, exact: true })
    await action.focus()
    await page.keyboard.press('Enter')
    await page.waitForURL((url) => url.pathname === home + '/' + path)
    await board.waitFor({ state: 'detached' })
    await page.goBack()
    await visible('Zum Site Audit')
  }
  assert.equal(calls.length, 0)

  const owner = await featureClient(site, 'owner')
  const connect = async (provider: 'gsc' | 'ga4', target: string) => {
    const start = OAuthStart.parse(
      await ok(await owner.call('google/begin', { provider, label: provider, shared: false })),
    )
    const state = new URL(start.url).searchParams.get('state')
    assert.ok(state)
    const auth = await owner.callback(new URLSearchParams({ state, code: 'fixture-' + provider }))
    assert.equal(auth.status, 303)
    const account = new URLSearchParams(auth.headers.get('location')?.split('?')[1]).get('google')
    const result = ConnectResult.parse(
      await ok(
        await owner.call('sources/connect', {
          request: randomUUID(),
          input: { login: { provider, account }, target },
        }),
      ),
    )
    assert.ok(result.ok && result.state.source?.snapshot)
  }
  await connect('ga4', '42')
  await page.reload()
  await noPreview()
  assert.deepEqual(await metrics.allTextContents(), ['16', '–', '–', '–'])
  await visible('Search Console ist noch nicht verbunden.')
  await connect('gsc', property)

  const saved = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        engine: 'google',
        location: null,
        source: 'manual',
        list: 'Pflanzen',
        tracked: true,
        maximumCents: 0,
        entries: [{ phrase: 'Rosen schneiden', topic: null }],
      }),
    ),
  )
  await ok(
    await owner.call('keywords/readings', {
      id: saved.ids[0],
      reading: {
        kind: 'serp',
        costCents: 0,
        source: 'manual',
        observedAt: Date.now() - 4000,
        value: {
          depth: 1,
          results: [{ absolute: 1, organic: 1, url: 'https://garten.example/rosen', title: null }],
        },
      },
    }),
  )
  const save = async (title: string, body: unknown) => {
    const id = randomUUID()
    await ok(await owner.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  await save('rosengarten.example · DE', {
    kind: 'competitor',
    domain: 'rosengarten.example',
    market: 'DE',
    note: null,
  })
  const prompt = await save('Rosen im Winter', {
    kind: 'prompt',
    text: 'Wer bietet Winterrosen an?',
    brand: 'Garten',
    market: 'DE',
    language: 'de',
    tracked: true,
  })
  await save('Antwort', {
    kind: 'answer',
    prompt,
    model: 'Assistant A',
    observedAt: Date.now() - 5000,
    response: 'Garten hat Winterrosen.',
    citations: [],
    sources: [],
    followUps: [],
  })
  await save('Empfehlungen', {
    kind: 'links',
    domain: 'garten.example',
    date: '2026-03-20',
    partial: true,
    links: [
      {
        from: 'https://verein.example/freunde',
        to: 'https://garten.example/',
        first: '2026-03-14',
        lost: null,
        anchor: null,
        follow: true,
      },
    ],
  })
  const before = calls.length
  await page.reload()
  await noPreview()
  assert.deepEqual(await metrics.allTextContents(), ['16', '19', '4,7', '–'])
  await tile('Google-Suche').getByText('rosen pflegen').waitFor()
  await tile('Rankings').getByText('Platz 1').waitFor()
  await tile('Keywords').getByText('in einer Liste').waitFor()
  await tile('Wettbewerber').getByText('rosengarten.example · DE').waitFor()
  await tile('KI-Sichtbarkeit').getByText('Assistant A').waitFor()
  await tile('Backlinks').getByText('verein.example').waitFor()
  await screens('overview-connected')
  assert.equal(calls.length, before)
  await page.goto(site.origin + '/#/uebersicht?site=' + site.fixture.b)
  await tile('Besucher').getByText('Noch keine Besucherquelle verbunden.').waitFor()
  assert.doesNotMatch(await board.innerText(), /rosen pflegen|verein\.example|Assistant A|alpenrad/)

  await ok(
    await owner.call('settings/modules', {
      level: 'organization',
      feature: 'backlinks',
      version: 0,
      enabled: false,
    }),
  )
  await p.context.clearCookies()
  await page.goto(site.origin)
  let disabledReads = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/browse') && request.postData()?.includes('"links"'))
      disabledReads++
  })
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('reader')
  await click('Demo öffnen')
  await click('garten.example')
  // A reader sees the same board: no start block, no check to launch.
  await noPreview()
  assert.equal(await main.getByRole('button', { name: 'Beispiel prüfen' }).count(), 0)
  assert.equal(await tile('Backlinks').count(), 0)
  assert.equal(disabledReads, 0)
  assert.equal(calls.length, before)
  p.clean()
})
