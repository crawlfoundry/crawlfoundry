// The accounts of the installation, each set up on small pages with a picture of the provider.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import type { APIResponse } from 'playwright'
import { ProviderModelList, type ProviderModel } from '@crawlfoundry/contracts/provider-settings'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { modelProbe } from '../visibility-model.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

type Product = Awaited<ReturnType<typeof product>>
async function sql({ site }: Product, text: string, values: unknown[] = []) {
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  await pg.query(text, values)
  await pg.end()
}
const operate = (p: Product) =>
  sql(p, 'UPDATE app.installation SET operator_id=$1', [p.site.fixture.owner.subject])
const secret = 'sk-or-v1-' + 'test'.repeat(5)

const makers = ['Anthropic', 'DeepSeek', 'Google', 'Meta', 'Mistral', 'OpenAI', 'Qwen']
// Newest first, as the server sends them: five models for each of seven makers.
const many = Array.from({ length: 35 }, (_, index): ProviderModel => {
  const maker = makers[index % makers.length]!
  const release = 9 - Math.floor(index / makers.length)
  const id = (at: number) => `${maker.toLowerCase()}/model-${at}`
  return {
    model: id(release),
    name: `${maker} Modell ${release}`,
    maker,
    recommended: false,
    state: release === 5 ? 'superseded' : 'offered',
    successor: release === 5 ? id(9) : null,
    typicalEur: '0.021',
    maximumEur: '0.34',
    createdAt: 1_797_000_000_000 - index,
  }
})
const luna: ProviderModel = {
  ...many[5]!,
  model: 'openai/gpt-6-luna',
  name: 'GPT-6 Luna',
  recommended: true,
  typicalEur: '0.004',
  maximumEur: '0.45',
}

await test('every provider starts with the page that is needed there', async (suite) => {
  await using p = await product({ externalSend: modelProbe })
  const { page, site } = p
  await operate(p)
  const cloud = 'https://console.cloud.google.com/apis/'
  for (const [kind, line, title, href, next] of [
    [
      'dataforseo',
      'DataForSEO',
      'Zugang bei DataForSEO holen',
      'https://app.dataforseo.com/api-access',
      'Login und Passwort einfügen',
    ],
    [
      'seranking',
      'SE Ranking',
      'Schlüssel bei SE Ranking anlegen',
      'https://online.seranking.com/admin.api.dashboard.html',
      'Schlüssel kopieren und einfügen',
    ],
    [
      'openrouter',
      'OpenRouter',
      'Schlüssel bei OpenRouter anlegen',
      'https://openrouter.ai/settings/keys',
      'Schlüssel kopieren und einfügen',
    ],
    [
      'openai',
      'OpenAI',
      'Schlüssel bei OpenAI anlegen',
      'https://platform.openai.com/api-keys',
      'Schlüssel kopieren und einfügen',
    ],
    [
      'anthropic',
      'Anthropic',
      'Schlüssel bei Anthropic anlegen',
      'https://platform.claude.com/settings/keys',
      'Schlüssel kopieren und einfügen',
    ],
    [
      'gemini',
      'Google Gemini',
      'Schlüssel bei Google AI Studio anlegen',
      'https://aistudio.google.com/apikey',
      'Schlüssel kopieren und einfügen',
    ],
    [
      'perplexity',
      'Perplexity',
      'Schlüssel bei Perplexity anlegen',
      'https://console.perplexity.ai/',
      'Schlüssel kopieren und einfügen',
    ],
    [
      'crux',
      'Chrome-Ladezeiten',
      'Chrome-Ladezeiten freischalten',
      cloud + 'library/chromeuxreport.googleapis.com',
      'Schlüssel bei Google Cloud anlegen',
    ],
  ] as const)
    await suite.test(line, async () => {
      const guide = guided(page, kind)
      const link = guide.window.getByRole('link')
      await page.goto(site.origin + '/admin/providers')
      await p.click('Einrichten: ' + line)
      await guide.title(title)
      assert.equal(page.url(), site.origin + '/admin/providers/' + kind)
      assert.equal(await link.count(), 1)
      // In a new tab that learns nothing about the page it came from.
      assert.deepEqual(
        await link.evaluate((node: HTMLAnchorElement) => [node.href, node.target, node.rel]),
        [href, '_blank', 'noreferrer'],
      )
      await guide.looks('1')
      await guide.next()
      await guide.title(next)
      if (kind === 'crux') assert.equal(await link.getAttribute('href'), cloud + 'credentials')
      await guide.looks('2')
      // Nothing was entered, so closing asks nothing.
      await page.keyboard.press('Escape')
      await guide.window.waitFor({ state: 'hidden' })
      assert.equal(page.url(), site.origin + '/admin/providers')
    })
  p.clean()
})

await test('OpenRouter: one key, then the models out of a long list', async (suite) => {
  let status = 0
  await using p = await product({
    externalSend: (request) =>
      status ? Promise.reject(new ProviderResponse(status)) : modelProbe(request),
  })
  const { page, site } = p
  await operate(p)
  const guide = guided(page, 'openrouter')
  const address = site.origin + '/admin/providers/openrouter'
  let fetchedAt = Date.UTC(2026, 11, 20)
  let asked = 0
  const saved: { models: string[]; monthlyLimitCents: number }[] = []
  // The real answer carries the release of the server, so only its content is replaced.
  let answer: APIResponse | undefined
  await page.route('**/api/v1/operator/providers/models*', async (route) => {
    if (route.request().method() === 'POST') {
      asked++
      fetchedAt = Date.UTC(2026, 11, 27)
    } else answer = await route.fetch()
    await route.fulfill({
      response: answer!,
      json: ProviderModelList.parse({
        kind: 'openrouter',
        via: null,
        models: [...many.slice(0, 20), luna, ...many.slice(20)],
        fetchedAt,
        nextAt: fetchedAt + 604_800_000,
        problem: null,
      }),
    })
  })
  await page.route('**/api/v1/operator/providers', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const sent = route.request().postDataJSON() as { settings: (typeof saved)[number] }
    saved.push(sent.settings)
    // The invented models exist in no list of the server.
    return route.continue({
      postData: JSON.stringify({
        ...sent,
        settings: { ...sent.settings, models: ['openai/gpt-6-luna'] },
      }),
    })
  })
  const rows = guide.window.locator('tbody tr')
  const names = () =>
    rows.locator('.guide-pick strong').evaluateAll((all) => all.map((one) => one.textContent))
  const row = (name: string) => rows.filter({ hasText: name })

  await suite.test('a refused key is not stored, an unreachable provider says so', async () => {
    await page.goto(address + '?sheet=2')
    await guide.title('Schlüssel kopieren und einfügen')
    status = 503
    await guide.paste('key', secret)
    await guide.says('OpenRouter')
    assert.equal(await guide.field('key').inputValue(), secret)
    await guide.looks('2-weg')
    status = 401
    await guide.press('Nochmal prüfen')
    await guide.says('OpenRouter kennt den Schlüssel nicht.')
    await guide.looks('2-falsch')
  })
  await suite.test('an account without credit is stored and says what is missing', async () => {
    status = 402
    await guide.paste('key', secret + '2')
    await guide.says('dein Guthaben bei OpenRouter ist leer.')
    await guide.looks('2-guthaben')
    status = 0
    await guide.press('Nochmal prüfen')
    await guide.says('Passt. 36 Modelle stehen zur Wahl.')
    assert.equal(await guide.field('key').inputValue(), '')
    assert.ok(!(await page.content()).includes(secret))
    await guide.looks('2-gut')
    // Without a limit nothing is asked yet.
    assert.equal(saved.at(-1)?.monthlyLimitCents, 0)
  })
  await suite.test('a reload goes on with the models', async () => {
    await page.goto(site.origin + '/admin/providers')
    await p.visible('Nicht eingeschaltet')
    await p.click('Weiter: OpenRouter')
    await guide.title('Modelle wählen')
    await row('GPT-6 Luna').waitFor()
    assert.equal((await names())[0], 'GPT-6 Luna')
    assert.equal(await row('GPT-6 Luna').getByRole('checkbox').isChecked(), true)
    assert.equal(await row('GPT-6 Luna').getByRole('radio').isChecked(), true)
    await guide.looks('modelle')
  })
  await suite.test('search, maker and pages narrow the list', async () => {
    const search = guide.window.getByLabel('Modell suchen')
    await search.fill('google 7')
    await row('Google Modell 7').waitFor()
    assert.deepEqual(await names(), ['Google Modell 7'])
    await search.fill('gibt es nicht')
    await guide.press('Suche leeren')
    await guide.window.getByRole('button', { name: 'Nächste Seite' }).click()
    await guide.window.getByText('2 / ').waitFor()
    await search.fill('mistral')
    await row('Mistral Modell 9').getByRole('checkbox').check()
    await row('Mistral Modell 8').getByRole('radio').check()
    assert.equal(await row('Mistral Modell 8').getByRole('checkbox').isChecked(), true)
    await search.fill('')
    await guide.press('Einzelheiten')
    await guide.press('Liste vom 20. Dezember')
    await guide.window.getByRole('button', { name: 'Liste vom 27. Dezember' }).waitFor()
    assert.equal(asked, 1)
    await guide.looks('modelle-gewaehlt')
  })
  await suite.test('switched on with a limit, the window shows what applies', async () => {
    const month = guide.window.getByLabel('Höchstens im Monat, in Euro')
    await month.fill('0')
    await guide.press('Einschalten')
    await guide.says('Trag einen Betrag über null ein.')
    await guide.looks('modelle-null')
    await month.fill('5')
    await guide.press('Einschalten')
    await guide.title('OpenRouter antwortet')
    assert.deepEqual(saved.at(-1), {
      ...saved.at(-1),
      models: ['mistral/model-8', 'openai/gpt-6-luna', 'mistral/model-9'],
      monthlyLimitCents: 500,
    })
    await guide.looks('fertig')
    await guide.press('Fertig')
    await p.click('Ansehen: OpenRouter')
    await guide.title('OpenRouter ist verbunden')
    await guide.press('Jetzt prüfen')
    await guide.says('Eben geprüft.')
    await guide.looks('ansicht')
  })
  await suite.test('a new key replaces the old one only when it works', async () => {
    await guide.press('Schlüssel: Ändern')
    await guide.next()
    await guide.says('Bisher gilt der Schlüssel')
    status = 401
    await guide.paste('key', secret + 'neu')
    await guide.says('OpenRouter kennt den Schlüssel nicht.')
    await guide.looks('aendern-falsch')
    status = 0
    await guide.paste('key', secret + 'neuer')
    await guide.says('Passt.')
    await guide.press('Fertig')
    await guide.title('OpenRouter ist verbunden')
  })
  await suite.test('an account that ran dry says so, switching off keeps the key', async () => {
    await sql(
      p,
      "UPDATE app.provider_setting SET test_outcome='auth',setup_result='balance' WHERE kind='openrouter'",
    )
    await page.goto(address)
    await guide.title('OpenRouter liefert noch nichts')
    await guide.says('dein Guthaben bei OpenRouter ist leer.')
    await guide.looks('ansicht-leer')
    await guide.press('Ausschalten')
    const stop = page.getByRole('dialog', { name: 'OpenRouter ausschalten?' })
    await stop.getByRole('button', { name: 'Ausschalten' }).click()
    await guide.window.waitFor({ state: 'hidden' })
    assert.equal(saved.at(-1)?.monthlyLimitCents, 0)
    await p.click('Weiter: OpenRouter')
    await guide.title('Modelle wählen')
  })
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  p.clean()
})

await test('the suppliers of SEO data: access, areas, programs and limits', async (suite) => {
  let status = 0
  let credit = 0
  await using p = await product({
    externalSend: (request) =>
      status
        ? Promise.reject(new ProviderResponse(status))
        : request.url.endsWith('/appendix/user_data')
          ? Promise.resolve(
              JSON.stringify({
                status_code: 20000,
                tasks: [{ result: [{ money: { balance: credit } }] }],
              }),
            )
          : request.url.endsWith('/account/subscription')
            ? Promise.resolve(
                JSON.stringify({ subscription_info: { status: 'active', units_left: credit } }),
              )
            : modelProbe(request),
  })
  const { page, site } = p
  await operate(p)
  const guide = guided(page, 'dataforseo')
  const address = site.origin + '/admin/providers/dataforseo'

  await suite.test('login and password together', async () => {
    await page.goto(address + '?sheet=2')
    await guide.title('Login und Passwort einfügen')
    await guide.paste('login', 'konto@example.com')
    status = 401
    await guide.paste('key', secret)
    await guide.says('DataForSEO kennt diesen Zugang nicht.')
    await guide.looks('2-falsch')
    assert.equal(await guide.field('login').inputValue(), 'konto@example.com')
    status = 0
    await guide.paste('key', secret + '2')
    await guide.says('dein Guthaben bei DataForSEO ist leer.')
    credit = 20
    await guide.press('Nochmal prüfen')
    await guide.says('Passt.')
    await guide.looks('2-gut')
    assert.ok(!(await page.content()).includes(secret))
  })
  await suite.test('a reload goes on with the areas', async () => {
    await page.goto(address)
    await guide.title('Was darf Daten holen?')
    await guide.looks('bereiche')
    for (const name of [
      'Keywords und Rankings',
      'Domains und Wettbewerb',
      'Backlinks',
      'KI-Antworten von Google',
    ])
      await guide.window.getByLabel(name).uncheck()
    await guide.next()
    await guide.says('Wähl mindestens einen Bereich.')
    await guide.window.getByLabel('Keywords und Rankings').check()
    await guide.window.getByLabel('Backlinks').check()
    await guide.press('Einzelheiten')
    await guide.window.getByLabel('Zeilen je Backlink-Abruf').fill('0')
    await guide.next()
    await guide.says('Erlaubt sind 1 bis 1.000 Zeilen.')
    await guide.looks('bereiche-falsch')
    await guide.window.getByLabel('Zeilen je Backlink-Abruf').fill('200')
    await guide.next()
  })
  await suite.test('programs only with the full sentence, limits last', async () => {
    await guide.title('Dürfen Programme mitlesen?')
    await guide.looks('programme')
    await guide.next()
    await guide.title('Wie viel höchstens?')
    await guide.looks('limits')
    await guide.press('Einschalten')
    await guide.title('DataForSEO liefert Daten')
    await guide.looks('fertig')
    await guide.press('Fertig')
    await p.click('Ansehen: DataForSEO')
    await guide.title('DataForSEO ist verbunden')
    await guide.window.getByText('Keywords und Rankings, Backlinks').waitFor()
    await guide.looks('ansicht')
    await guide.press('Programme: Ändern')
    await guide.window.getByRole('checkbox').check()
    await guide.press('Fertig')
    await guide.window.getByText('Dürfen lesen und einkaufen').waitFor()
    await guide.press('Limits: Ändern')
    await guide.window.getByLabel('Höchstens im Monat, in Euro').fill('80')
    await guide.press('Übernehmen')
    await guide.window.getByText(/80\s€ im Monat/).waitFor()
  })
  await suite.test('SE Ranking goes the same way with fewer pages', async () => {
    const other = guided(page, 'seranking')
    await page.goto(site.origin + '/admin/providers/seranking?sheet=2')
    await other.title('Schlüssel kopieren und einfügen')
    status = 403
    await other.paste('key', secret)
    await other.says('SE Ranking')
    await other.looks('2-gesperrt')
    status = 0
    await other.press('Nochmal prüfen')
    await other.says('Passt.')
    await other.next()
    await other.title('Dürfen Programme mitlesen?')
    await other.window.getByRole('checkbox').check()
    await other.next()
    await other.title('Wie viel höchstens?')
    await other.press('Einzelheiten')
    await other.looks('limits')
    await other.press('Einschalten')
    await other.title('SE Ranking liefert Daten')
    await other.press('Fertig')
    await other.window.waitFor({ state: 'hidden' })
  })
  p.clean()
})

await test('free sources need one step and can only be removed', async (suite) => {
  let status = 0
  await using p = await product({
    externalSend: (request) =>
      status
        ? Promise.reject(new ProviderResponse(status))
        : request.url.startsWith('https://chromeuxreport.googleapis.com/')
          ? Promise.reject(new ProviderResponse(404))
          : modelProbe(request),
  })
  const { page, site } = p
  await operate(p)
  const removal = async (title: string) => {
    const stop = page.getByRole('dialog', { name: title })
    await stop.getByRole('button', { name: 'Entfernen' }).click()
    await page.locator('dialog.guide').waitFor({ state: 'hidden' })
  }
  await suite.test('loading times in Chrome', async () => {
    const guide = guided(page, 'crux')
    await page.goto(site.origin + '/admin/providers/crux?sheet=2')
    status = 400
    await guide.paste('key', secret)
    await guide.says('Google Cloud kennt den Schlüssel nicht.')
    await guide.looks('2-falsch')
    status = 0
    await guide.paste('key', secret + '2')
    await guide.says('Passt.')
    await guide.next()
    await guide.title('Chrome-Ladezeiten sind an')
    await guide.looks('fertig')
    await guide.press('Fertig')
    await p.click('Ansehen: Chrome-Ladezeiten')
    await guide.title('Chrome-Ladezeiten sind an')
    await guide.looks('ansicht')
    await guide.press('Entfernen')
    await removal('Chrome-Ladezeiten entfernen?')
  })
  await suite.test('suggestions, from Google or through a gateway', async () => {
    const guide = guided(page, 'autocomplete')
    await page.goto(site.origin + '/admin/providers/autocomplete')
    await guide.title('Woher kommen Vorschläge?')
    await guide.looks('1')
    await guide.press('Einschalten')
    await guide.title('Vorschläge sind eingerichtet')
    await guide.looks('fertig')
    await guide.press('Fertig')
    await p.click('Ansehen: Autovervollständigung')
    await guide.press('Quelle: Ändern')
    await guide.window.getByRole('radio', { name: /Gateway/ }).check()
    await guide.next()
    await guide.title('Dein Gateway eintragen')
    await guide.paste('address', 'gateway.example')
    await guide.paste('key', 'viel-zu-kurz')
    await guide.says('Der Schlüssel braucht mindestens 32 Zeichen.')
    await guide.paste('key', secret + secret)
    await guide.says('Die Adresse stimmt so nicht.')
    await guide.looks('gateway-falsch')
    await guide.paste('address', 'https://gateway.example/suggest')
    await guide.says('Passt.')
    await guide.looks('gateway')
    await guide.press('Fertig')
    await guide.window.getByText('Über dein eigenes Gateway').waitFor()
  })
  p.clean()
})
