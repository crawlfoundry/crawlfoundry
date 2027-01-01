// The competitor analysis (W4) in the browser against the real server and database:
// overview of the pool, topics, keywords, the duel and the paid market modules.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { CompetitorAnalysis, CompetitorDuel } from '@crawlfoundry/contracts/competitors'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import {
  AnyLinkReportDocument,
  DomainReportDocument,
  LinkReportDocument,
} from '@crawlfoundry/contracts/market-reports'
import { Answer } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { gap, save } from '../db/market-lists-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { switchTheme } from './language.ts'
import { product } from './product.ts'

const shots = process.env.CF_SHOTS
const dayMs = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const
const rivals = ['rosenhof.example', 'pflanzwelt.example', 'gruenzeug.example', 'beetprofi.example']
const topics = ['Rosen', 'Rasen', 'Gemüse', 'Werkzeug']

function random(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), s | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

await test('competitor analysis: overview, topics, keywords and the duel of the pool', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const owner = await featureClient(site, 'owner')
  const now = Date.now() - 4000
  const entries = topics.flatMap((topic, t) =>
    Array.from({ length: 6 }, (_, i) => ({
      phrase: `${topic.toLowerCase()} tipp ${i + 1}`,
      topic,
      k: t * 6 + i,
    })),
  )
  const terms = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        ...market,
        source: 'manual',
        list: null,
        tracked: true,
        maximumCents: 0,
        entries: entries.map(({ phrase, topic }) => ({ phrase, topic })),
      }),
    ),
  )
  const hosts = ['garten.example', ...rivals]
  const rand = random(7)
  // Five result lists per keyword over four weeks. Each host drifts a little.
  for (const [index, entry] of entries.entries()) {
    await ok(
      await owner.call('keywords/readings', {
        id: terms.ids[index],
        reading: {
          kind: 'metrics',
          costCents: 0,
          source: 'manual',
          observedAt: now - 27 * dayMs,
          value: {
            volume: [2400, 1300, 880, 590, 320, 170][index % 6]! + entry.k * 10,
            difficulty: null,
            competition: null,
            cpc: null,
            intent: null,
            trend: [],
          },
        },
      }),
    )
    const base = hosts.map(
      (_, h) => 4 + Math.floor(rand() * 22) + (h === 0 && entry.k % 4 === 0 ? 18 : 0),
    )
    for (const [step, back] of [26, 19, 12, 6, 1].entries()) {
      // Wanted positions of the pool, filled up with other hosts to a list of 50.
      const wanted = new Map<number, string>()
      hosts.forEach((host, h) => {
        if (host === 'garten.example' && entry.k % 5 === 0) return
        let pos = Math.max(1, Math.min(50, base[h]! + Math.floor((rand() - 0.5) * 8) - step * 2))
        while (wanted.has(pos)) pos++
        if (pos <= 50) wanted.set(pos, host)
      })
      const results = Array.from({ length: 50 }, (_, i) => ({
        absolute: i + 1,
        organic: i + 1,
        url: `https://www.${wanted.get(i + 1) ?? `andere${i + 1}.example`}/${entry.topic.toLowerCase()}/${index}`,
        title: null,
      }))
      await ok(
        await owner.call('keywords/readings', {
          id: terms.ids[index],
          reading: {
            kind: 'serp',
            costCents: 0,
            source: 'manual',
            observedAt: now - back * dayMs,
            value: {
              depth: results.length,
              results,
              types: index % 3 ? ['ai_overview'] : ['featured_snippet', 'local_pack'],
              hosts:
                index % 3
                  ? { ai: [hosts[index % hosts.length]!, hosts[(index + 2) % hosts.length]!] }
                  : { snippet: [hosts[(index + 1) % hosts.length]!], local: [hosts[index % 2]!] },
            },
          },
        }),
      )
    }
  }
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  const today = iso(Date.now())
  try {
    await admin.query('SELECT data.rank_maintain()')
    for (const [i, host] of rivals.entries())
      await admin.query(
        `INSERT INTO data.competitor(workspace_id,host,state,sources,label,created_at,updated_at,confirmed_at)
         VALUES($1,$2,'confirmed',ARRAY['manual'],NULL,$3,$3,$3)
         ON CONFLICT (workspace_id,host) DO UPDATE SET state='confirmed',confirmed_at=$3`,
        [site.fixture.a, host, now - (10 - i) * 1000],
      )
    // Market modules of the own website and two rivals, synthetic values.
    const docs: { kind: string; body: unknown }[] = []
    for (const [i, domain] of ['garten.example', rivals[0]!, rivals[1]!].entries()) {
      const common = {
        domain,
        market,
        date: today,
        partial: false,
        source: 'Synthetischer Test',
        delivery: 'purchase',
      }
      docs.push({
        kind: 'domainReport',
        body: DomainReportDocument.parse({
          kind: 'domainReport',
          ...common,
          total: 1,
          report: {
            type: 'totals',
            rows: [
              {
                organic: {
                  keywords: 2400 - i * 500,
                  traffic: 9100 - i * 2600,
                  trafficValueUsd: 5200 - i * 1400,
                },
                paid: { keywords: 40 + i * 30, traffic: 300 + i * 900 },
              },
            ],
          },
        }),
      })
      docs.push({
        kind: 'linkReport',
        body: LinkReportDocument.parse({
          kind: 'linkReport',
          ...common,
          report: {
            type: 'linkTotals',
            rows: [
              {
                links: 5200 - i * 1200,
                domains: 610 - i * 150,
                nofollowDomains: 90 + i * 40,
                ...(i === 1 && { nofollow: 1000 }),
                rank: 430 - i * 60,
                spam: 4 + i * 6,
              },
            ],
          },
        }),
      })
    }
    // Link gaps of the own website against the first two rivals: referring
    // domains of the rival that do not link to the own website.
    for (const [i, rival] of [rivals[0]!, rivals[1]!].entries())
      docs.push({
        kind: 'linkReport',
        body: AnyLinkReportDocument.parse({
          kind: 'linkReport',
          domain: 'garten.example',
          market,
          date: today,
          partial: i === 1,
          source: 'Synthetischer Test',
          delivery: 'purchase',
          total: i ? 4300 : 6,
          report: {
            type: 'linkGap',
            rival,
            rows: Array.from({ length: 6 - i * 2 }, (_, n) => ({
              domain: `${['gartenblog', 'rosenforum', 'pflanzen-magazin', 'hobby-garten', 'natur-ratgeber', 'balkon-welt'][n]}.example`,
              links: 14 - n * 2,
              rank: 610 - n * 70 - i * 20,
              spam: 3 + n * 4,
              first: iso(now - (40 + n * 9) * dayMs),
            })),
          },
        }),
      })
    const prompt = randomUUID()
    for (let n = 0; n < 8; n++)
      docs.push({
        kind: 'answer',
        body: Answer.parse({
          kind: 'answer',
          prompt,
          model: n % 2 ? 'gpt-5' : 'gemini-3',
          observedAt: now - n * dayMs,
          response: 'Antwort ' + n,
          citations: hosts.filter((_, h) => (n + h) % 3 !== 0).map((h) => `https://${h}/ratgeber`),
          sources: [],
          followUps: [],
        }),
      })
    await admin.query('BEGIN')
    await admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
    await admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
    for (const doc of docs)
      await admin.query(
        'INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint) VALUES($1,$2,$3,$4,$5,$6,$6,$7)',
        [
          site.fixture.a,
          randomUUID(),
          doc.kind,
          'Testbestand',
          JSON.stringify(doc.body),
          now,
          createHash('sha256').update(JSON.stringify(doc.body)).digest('hex'),
        ],
      )
    await admin.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
    await admin.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
    await admin.query('COMMIT')
  } finally {
    await admin.end()
  }

  // Server contract: analysis, a duel of two pool hosts, a foreign host answers 404.
  const analysis = (await ok(
    await owner.call('competitors/analysis', { period: { from: iso(now - 29 * dayMs), to: today } }),
  )) as {
    hosts: { host: string; own: boolean; top10: number }[]
    topics: unknown[]
    lists: { topic: string | null }[]
    terms: { topic: string | null; keywords: number }[]
    answers: { total: number }
  }
  assert.deepEqual(
    analysis.hosts.map((h) => h.host),
    ['garten.example', ...rivals],
  )
  assert.equal(analysis.hosts[0]!.own, true)
  assert.equal(analysis.topics.length, 4)
  // Without lists one rest group; the shared term finds the four topics again,
  // "tipp" stands in every keyword and is too broad.
  assert.deepEqual(analysis.lists, [analysis.lists[0]])
  assert.equal(analysis.lists[0]!.topic, null)
  assert.deepEqual(analysis.terms.map((g) => [g.topic, g.keywords]).sort(), [
    ['gemüse', 6],
    ['rasen', 6],
    ['rosen', 6],
    ['werkzeug', 6],
  ])
  assert.equal(analysis.answers.total, 8)
  const period = { from: iso(now - 29 * dayMs), to: today }
  await ok(await owner.call('competitors/duel', { period, a: rivals[0], b: rivals[1] }))
  const foreign = await owner.call('competitors/duel', { period, a: rivals[0], b: 'fremd.example' })
  assert.equal(foreign.status, 404)
  // A website of another organization stays closed.
  const other = await owner.call('competitors/analysis', { period }, site.fixture.c)
  assert.ok([403, 404].includes(other.status), String(other.status))

  const base = site.origin + '/#/domains?site=' + site.fixture.a
  const shot = async (name: string) => {
    if (!shots) return
    await mkdir(shots, { recursive: true })
    await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })
  }
  // Overview at one and three months: own row first with "du", both groups side by side.
  const filtered = page.waitForRequest('**/competitors/analysis')
  await page.goto(base + '&zeit=30')
  assert.deepEqual(((await filtered).postDataJSON() as { filter: unknown }).filter, {
    tracked: true,
    device: 'desktop',
    market: 'DE',
    language: 'de',
  })
  const table = page.locator('.ca-compare')
  await table.waitFor()
  await page.locator('.ca-history svg.ca-plot').waitFor()
  const rows = table.locator('tbody tr')
  assert.equal(await rows.count(), 5)
  assert.match((await rows.first().textContent()) ?? '', /garten\.example.*du/)
  await page.getByText('Marktdaten · Stand', { exact: false }).waitFor()
  await shot('ueberblick-1M-light')
  await page.goto(base + '&zeit=90')
  await table.waitFor()
  await page.locator('.ca-history svg.ca-plot').waitFor()
  await shot('ueberblick-3M-light')
  // One chart for the whole pool: the reading lists every domain at the hovered day.
  const plot = page.locator('.ca-history svg.ca-plot')
  const box = (await plot.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.4)
  const tip = page.locator('.ca-history .ca-tip')
  await tip.waitFor()
  assert.equal(await tip.locator('span').count(), 5)
  // The marks of the reading keep their size (no full-width circle).
  const mark = (await tip.locator('svg.ca-mark').first().boundingBox())!
  assert.ok(mark.width <= 12, String(mark.width))
  if (shots) await page.screenshot({ path: `${shots}/verlauf-tooltip-light.png` })
  await page.mouse.move(0, 0)
  // Euro values, authority on 0 to 100 and the link gap of both fetched rivals.
  await table.getByText(/€/).first().waitFor()
  await table.getByText('mittel', { exact: true }).first().waitFor()
  const gap = page.locator('.ca-gap-table')
  await gap.getByText('gartenblog.example').waitFor()
  await page
    .getByText(/4 von 4\.300 Domains/)
    .first()
    .waitFor()
  await page.locator('.ca-stack[title*="Follow 75,0 %"]').waitFor()
  assert.equal(await gap.locator('tbody tr').count(), 6)
  // The domain opens its detail with the stored market modules.
  await page.getByRole('button', { name: 'Details zu ' + rivals[0] + ' öffnen' }).click()
  const detail = page.getByRole('dialog', { name: rivals[0]! })
  await detail.getByText('Link-Kennzahlen').waitFor()
  await detail.getByText('75,0 %', { exact: true }).waitFor()
  await detail.getByRole('button', { name: 'Keyword-Vergleich öffnen' }).waitFor()
  if (shots) await page.screenshot({ path: `${shots}/detail-light.png` })
  await page.keyboard.press('Escape')
  await detail.waitFor({ state: 'hidden' })

  // A draw stays neutral. The side with no losses has no "only" label.
  await page.route('**/competitors/duel', async (route) => {
    const response = await route.fetch()
    const json = CompetitorDuel.parse(await response.json())
    json.points[0]!.a = 3
    json.points[0]!.b = 3
    await route.fulfill({ response, json })
  })
  await page.route('**/competitors/analysis', async (route) => {
    const response = await route.fetch()
    const json = CompetitorAnalysis.parse(await response.json())
    json.hosts[1]!.left = 0
    json.hosts[2]!.left = 2
    await route.fulfill({ response, json })
  })
  await page.reload()
  // Two ticked rows: the action bar offers the duel.
  await page.getByRole('checkbox', { name: rivals[0] + ' auswählen' }).check()
  await page.getByRole('checkbox', { name: rivals[1] + ' auswählen' }).check()
  await page.getByRole('region', { name: 'Auswahl' }).waitFor()
  await shot('auswahl-light')
  await page.getByRole('button', { name: 'Duell', exact: true }).click()
  await page.waitForURL(/competitors\/duel\//)
  assert.match(page.url(), new RegExp(`duel/${rivals[0]}/${rivals[1]}`))
  await page.locator('.ca-pairs').waitFor()
  await page.getByRole('img', { name: 'Positionsfeld' }).waitFor()
  await page.getByText('Gleichstand', { exact: false }).first().waitFor()
  await page.locator('.ca-dot circle[stroke="currentColor"]').first().waitFor()
  const losses = page.locator('.ca-pairs tr').filter({ hasText: 'Aus Top 10 gefallen' })
  assert.doesNotMatch(await losses.innerText(), /nur /)
  await page.unroute('**/competitors/duel')
  await page.unroute('**/competitors/analysis')
  await shot('duell-light')
  await page.getByRole('button', { name: 'Beobachtete Keywords exportieren' }).click()
  const file = page.getByRole('dialog', { name: 'Keyword-Vergleich exportieren' })
  await file.getByRole('button', { name: 'CSV' }).click()
  const download = page.waitForEvent('download')
  await file.getByRole('button', { name: 'CSV laden' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  const [header, ...records] = csv.trim().split('\n')
  assert.ok(header?.includes(rivals[0]!) && header.includes(rivals[1]!))
  assert.ok(records.length > 0)
  await file.waitFor({ state: 'detached' })
  // Every volume names where it came from in the tip.
  const origin = page.getByRole('tooltip')
  const typed = async (place: string) => {
    await page
      .locator(place + ' .src-v')
      .first()
      .hover()
    await origin.getByText('Suchvolumen im Monat').waitFor()
    assert.deepEqual(await origin.locator('dt').allTextContents(), ['Eigene Eingabe'])
    await shot('herkunft' + place.replaceAll(/[^a-z]+/g, '-'))
    await page.mouse.move(0, 0)
    await origin.waitFor({ state: 'hidden' })
  }
  await typed('main table')

  // Topics and keywords.
  await page.goto(base + '&zeit=90')
  await table.waitFor()
  await page
    .getByRole('tab', { name: 'Themen' })
    .or(page.getByRole('link', { name: 'Themen' }))
    .first()
    .click()
  await page.locator('.ca-topics table').waitFor()
  // The comparison below only belongs to a chosen topic.
  assert.equal(await page.locator('.ca-keywords').count(), 0)
  await page.getByRole('button', { name: 'Rosen', exact: true }).click()
  await page.waitForURL(/theme=Rosen/)
  await page.locator('.ca-keywords table tbody tr').first().waitFor()
  await page.locator('.ca-keywords h2', { hasText: 'Keywords: Rosen' }).waitFor()
  for (const cell of await page.locator('.ca-keywords tbody th').allTextContents())
    assert.match(cell, /^rosen /)
  await typed('.ca-keywords')
  await shot('themen-light')
  await page.getByRole('button', { name: 'Rosen', exact: true }).click()
  await page.waitForURL((url) => !url.href.includes('theme=Rosen'))
  // Grouped by shared term: the same four groups, a click filters by the term.
  await page
    .getByRole('group', { name: 'Gruppieren nach' })
    .getByRole('button', { name: 'Begriff' })
    .click()
  await page.getByRole('button', { name: 'rosen', exact: true }).click()
  await page.locator('.ca-keywords h2', { hasText: 'Keywords: rosen' }).waitFor()
  await page.locator('.ca-keywords tbody tr').first().waitFor()
  for (const cell of await page.locator('.ca-keywords tbody th').allTextContents())
    assert.match(cell, /^rosen /)
  // A missing position reads as a dash, never as a depth like ">96".
  assert.equal(
    await page
      .locator('.ca-keywords')
      .getByText(/^>\d+$/)
      .count(),
    0,
  )
  await shot('themen-begriffe-light')
  await page
    .getByRole('tab', { name: 'Keywords' })
    .or(page.getByRole('link', { name: 'Keywords' }))
    .first()
    .click()
  // Bought lists come first, the tracked keywords are one choice away.
  await page.getByRole('combobox', { name: 'Welche Keywords' }).selectOption('tracked')
  await page.locator('.cg-list tbody tr').first().waitFor()
  await typed('.cg-list')
  await shot('keywords-light')

  // Market modules for the rivals without data: from ten cents a confirmation lists them.
  await page.goto(base + '&zeit=90')
  await table.waitFor()
  const fetchAll = page.getByRole('button', { name: /Marktdaten abrufen ·/ }).first()
  await fetchAll.waitFor()
  await fetchAll.click()
  await page.getByRole('dialog', { name: 'Marktdaten kaufen' }).waitFor()
  if (shots) await page.screenshot({ path: `${shots}/modal-light.png` })
  await page.getByRole('button', { name: 'Abbrechen' }).click()

  // Dark: overview and duel.
  await switchTheme(page, 'dark')
  await page.goto(base + '&zeit=90')
  await page.locator('html[data-theme=dark]').waitFor()
  await table.waitFor()
  await page.locator('.ca-history svg.ca-plot').waitFor()
  await shot('ueberblick-3M-dark')
  await page.goto(
    site.origin +
      `/#/domains?site=${site.fixture.a}&zeit=90&cpView=duel&cpA=garten.example&cpB=${rivals[0]}`,
  )
  await page.locator('.ca-pairs').waitFor()
  await shot('duell-dark')
  // The own website stands left even when the address names it second.
  await page.goto(
    site.origin +
      `/#/domains?site=${site.fixture.a}&zeit=90&cpView=duel&cpA=${rivals[0]}&cpB=garten.example`,
  )
  await page.locator('.ca-pairs').waitFor()
  assert.match((await page.locator('.ca-pair').textContent()) ?? '', /^garten\.example/)
  await page.getByText('gartenblog.example').waitFor()
  await switchTheme(page, 'light')
  await page.reload()

  // Ranking suggestions remain available even without a market report.
  const reset = new Client({ connectionString: site.urls.migrate })
  await reset.connect()
  try {
    await reset.query(
      "UPDATE data.competitor SET state='suggested',confirmed_at=NULL WHERE workspace_id=$1",
      [site.fixture.a],
    )
    await page.goto(base + '&zeit=30')
    await page
      .getByRole('list', { name: 'Vorschläge' })
      .getByRole('button', { name: / aufnehmen$/ })
      .first()
      .waitFor()
    // Only a pool without visible suggestions gets the empty start.
    await reset.query("UPDATE data.competitor SET state='hidden' WHERE workspace_id=$1", [
      site.fixture.a,
    ])
  } finally {
    await reset.end()
  }
  await page.goto(base + '&zeit=30')
  const start = page.locator('.empty-state.es-start')
  await start.getByRole('heading', { name: 'Mit wem willst du dich vergleichen?' }).waitFor()
  await shot('leer-light')
  await start.getByRole('button', { name: 'Wettbewerber hinzufügen' }).click()
  await page.getByRole('dialog').waitFor()
  await shot('leer-fenster-light')
})

// The analysis is its own product: without any rankings measurement market data
// fills the page, one purchase completes it, the duel and an empty pool work too.
await test('competitor analysis without rankings: market data, full analysis, duel and empty pool', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const owner = await featureClient(site, 'owner')
  const pool = ['rosenhof.example', 'pflanzwelt.example']
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  const confirm = async () => {
    for (const [i, host] of pool.entries())
      await admin.query(
        `INSERT INTO data.competitor(workspace_id,host,state,sources,label,created_at,updated_at,confirmed_at)
         VALUES($1,$2,'confirmed',ARRAY['manual'],NULL,$3,$3,$3)
         ON CONFLICT (workspace_id,host) DO UPDATE SET state='confirmed',confirmed_at=$3`,
        [site.fixture.a, host, Date.now() - (10 - i) * 1000],
      )
  }
  try {
    await confirm()
    const today = new Date().toISOString().slice(0, 10)
    const from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10)
    const analysis = (await ok(
      await owner.call('competitors/analysis', { period: { from, to: today } }),
    )) as { sample: number; hosts: unknown[] }
    assert.equal(analysis.sample, 0)
    assert.equal(analysis.hosts.length, 3)

    const base = site.origin + '/#/domains?site=' + site.fixture.a
    const shot = async (name: string) => {
      if (!shots) return
      await mkdir(shots, { recursive: true })
      await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })
    }
    // No measurement: the page is not blocked, the own columns point to rankings.
    await page.goto(base + '&zeit=30')
    const table = page.locator('.ca-compare')
    await table.waitFor()
    assert.equal(await table.locator('tbody tr').count(), 3)
    await table.getByText('Noch keine Rankings-Messung').waitFor()
    await table.getByRole('button', { name: 'Rankings öffnen' }).waitFor()
    assert.equal(await page.getByText('Für diesen Zeitraum liegt noch keine Messung').count(), 0)
    // Without market history the chart shrinks to one line with the price.
    await page.locator('.ca-history.compact button', { hasText: /^Verlauf abrufen · / }).waitFor()
    assert.equal(await page.locator('.ca-history svg.ca-plot').count(), 0)
    // Cards without data give way to one line with the prices instead of empty columns.
    await page.locator('.ca-missing').getByText('Noch ohne Daten:').waitFor()
    await table.getByText('Traffic, Keywords und 18 Monate Verlauf je Domain').waitFor()
    const complete = page.getByRole('button', { name: /^Marktdaten abrufen · / }).first()
    await complete.waitFor()
    await shot('ohne-messung-light')

    // Without room in the budget the window stays open and says why instead of doing nothing.
    const dialog = page.getByRole('dialog', { name: 'Marktdaten kaufen' })
    const wallet = await admin.query<{ balance: number }>(
      'SELECT balance FROM billing.wallet WHERE organization_id=$1',
      [site.fixture.org],
    )
    await admin.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [site.fixture.org])
    await complete.click()
    const purchase = dialog.getByRole('button', { name: /^Für .* kaufen$/ })
    await purchase.click()
    await dialog.getByText('Gerade nicht bestellbar', { exact: false }).waitFor()
    await admin.query('UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1', [
      site.fixture.org,
      wallet.rows[0]!.balance,
    ])
    // With a balance again the same window could buy. Closed, it leaves no hint on the page.
    await purchase.and(page.locator(':enabled')).waitFor()
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await page.getByText('Gerade nicht bestellbar', { exact: false }).count(), 0)
    // The matrix: one row per domain, one column per module. Opening it twice
    // makes no price quote, quotes only arise while buying the checked cells.
    const quoted = async () =>
      Number(
        (
          await admin.query<{ n: string }>(
            "SELECT count(*) AS n FROM jobs.market_order WHERE workspace_id=$1 AND state='quoted'",
            [site.fixture.a],
          )
        ).rows[0]!.n,
      )
    const before = await quoted()
    for (let round = 0; round < 2; round++) {
      await complete.click()
      await dialog.waitFor()
      await page.getByRole('button', { name: 'Abbrechen' }).click()
      await dialog.waitFor({ state: 'hidden' })
    }
    assert.equal(await quoted(), before)
    await complete.click()
    await dialog.waitFor()
    assert.equal(await dialog.locator('tbody tr').count(), 3)
    await dialog.getByRole('columnheader', { name: /Verlauf 18 M/ }).waitFor()
    await dialog.getByRole('columnheader', { name: /Wettbewerber/ }).waitFor()
    // Link figures stay unticked until chosen, the whole column with one box.
    const links = dialog.getByRole('checkbox', { name: 'Alle Links an- oder abwählen' })
    assert.equal(await links.isChecked(), false)
    await links.check()
    await dialog.getByRole('checkbox', { name: 'Link-Kennzahlen für rosenhof.example' }).isChecked()
    if (shots) await page.screenshot({ path: `${shots}/kauf-matrix-light.png` })
    // The simulated supplier can deliver before the page paints the running state.
    // Hold the page's next read until that state was seen.
    const seen = Promise.withResolvers<void>()
    const modules = '**/domain-profile/modules'
    await page.route(modules, async (route) => {
      await seen.promise
      await route.continue().catch(() => undefined)
    })
    await dialog.getByRole('button', { name: /^Für .* kaufen$/ }).click()
    try {
      await dialog.waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: /Abruf läuft/ }).waitFor()
    } finally {
      seen.resolve()
    }
    await page.unroute(modules)
    // The values arrive without a reload.
    await table.getByText(/€/).first().waitFor({ timeout: 90000 })
    await complete.waitFor({ state: 'hidden', timeout: 90000 })
    await page.locator('.ca-cards .ca-bands').first().waitFor()
    await page
      .locator('.ca-history')
      .getByText(/^Marktdaten · 18 Monate bis /)
      .waitFor()
    await shot('nach-sammelkauf-light')
    // The first purchase opened the analysis for the own website.
    const opened = await admin.query<{ n: string }>(
      "SELECT count(*) AS n FROM data.domain_surface WHERE surface='competitors' AND domain='garten.example'",
    )
    assert.equal(Number(opened.rows[0]!.n), 1)

    // Keywords without measurement: the comparison of the bought lists.
    await page
      .getByRole('tab', { name: 'Keywords' })
      .or(page.getByRole('link', { name: 'Keywords' }))
      .first()
      .click()
    const lists = page.locator('.cg')
    await lists.waitFor()
    // A bought list names its supplier and its day only in the tip. The simulation sells no volumes.
    assert.equal(await lists.locator('.src-v').count(), 0)
    await save(
      ...([{ admin }, site.fixture.a, 'domainReport', 0] as const),
      gap(pool[1]!, [['gartenbank', 3, 900]]),
    )
    await page.reload()
    await lists.locator('.src-v').first().hover()
    const tip = page.getByRole('tooltip')
    await tip.getByText('Suchvolumen im Monat').waitFor()
    assert.deepEqual(await tip.locator('dt').allTextContents(), ['DataForSEO'])
    await shot('herkunft-luecke')
    await page.mouse.move(0, 0)
    await tip.waitFor({ state: 'hidden' })

    // What is known about a keyword opens beside the list and stays in the address.
    const known = gap(
      pool[1]!,
      Array.from({ length: 14 }, (_, i) => [`hochbeet idee ${i + 1}`, i + 2, 2400 - i * 110]),
    )
    for (const [i, item] of known.report.rows.entries())
      Object.assign(item.stats, {
        ...{ difficulty: 12 + i * 5, intent: 'transactional' },
        cpc: { minor: 84 + i, currency: 'EUR' },
        trend: Array.from({ length: 12 }, (_, month) => ({
          month: iso(Date.UTC(2025, month, 1)),
          volume: 900 + 200 * ((month * 5) % 9),
        })),
      })
    await save({ admin }, site.fixture.a, 'domainReport', 0, known)
    await page.reload()
    await lists.getByText(/^1 bis 10 von /).waitFor()
    await lists.getByRole('button', { name: 'hochbeet idee 3', exact: true }).click()
    await page.waitForURL(/chosen=hochbeet/)
    const pane = lists.getByRole('region', { name: 'Einzelheiten' })
    await pane.getByRole('heading', { name: 'hochbeet idee 3' }).waitFor()
    await pane.getByText('Kauf', { exact: true }).waitFor()
    await pane.getByText('/hochbeet-idee-3', { exact: true }).waitFor()
    await pane.getByRole('link', { name: 'Seite von ' + pool[1]! + ' öffnen' }).waitFor()
    const looks = [
      ['light', [1440, 1024, 768, 375]],
      ['dark', [1440, 375]],
    ] as const
    for (const [mode, widths] of looks) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), mode)
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, `keyword gap ${mode} ${width}`)
        await shot(`luecke-offen-${width}-${mode}`)
      }
      await accessibility(page)
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    // On a phone the pane takes the place of the list and leads back to it.
    await pane.getByRole('button', { name: 'Zurück', exact: true }).click()
    await pane.waitFor({ state: 'detached' })
    await page.setViewportSize({ width: 1440, height: 940 })
    await lists.getByRole('button', { name: 'hochbeet idee 1', exact: true }).focus()
    await page.keyboard.press('Enter')
    await pane.getByRole('button', { name: 'Weitere Aktionen' }).click()
    await page.getByRole('menuitem', { name: 'Merken' }).click()
    await page.getByText('1 Keyword in der Keyword-Datenbank gespeichert').waitFor()
    await pane.getByRole('button', { name: 'Einzelheiten schließen' }).click()
    await page.waitForURL((url) => !url.href.includes('chosen='))

    // The duel with market data only.
    await page.goto(
      site.origin +
        `/#/domains?site=${site.fixture.a}&zeit=30&cpView=duel&cpA=garten.example&cpB=${pool[0]}`,
    )
    await page.locator('.ca-pairs').waitFor()
    await page.getByRole('heading', { name: 'Keyword-Lücke' }).waitFor()
    assert.equal(await page.getByRole('img', { name: 'Positionsfeld' }).count(), 0)
    await shot('duell-markt-light')
    await switchTheme(page, 'dark')
    await page.reload()
    await page.locator('html[data-theme=dark]').waitFor()
    await page.locator('.ca-pairs').waitFor()
    await shot('duell-markt-dark')
    await page.goto(base + '&zeit=30')
    await table.waitFor()
    await shot('nach-sammelkauf-dark')
    await switchTheme(page, 'light')
    await page.reload()

    // History from the monthly market data: one chart, metric tabs and a log axis.
    await page.goto(base + '&zeit=30')
    await table.waitFor()
    await page.locator('.ca-history svg.ca-plot').waitFor()
    await page.getByRole('group', { name: 'Achse' }).getByRole('button', { name: 'Log' }).click()
    await page.waitForURL(/scale=log/)
    const plot = page.locator('.ca-history svg.ca-plot')
    const box = (await plot.boundingBox())!
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5)
    await page.locator('.ca-history .ca-tip').waitFor()
    await shot('nach-kauf-verlauf-light')
    await page.mouse.move(0, 0)

    // Ten competitors: the purchase matrix fits 1440 × 900 without scrolling.
    for (const [i, host] of Array.from({ length: 8 }, (_, n) => `wettbewerb${n + 1}.example`).entries())
      await admin.query(
        `INSERT INTO data.competitor(workspace_id,host,state,sources,label,created_at,updated_at,confirmed_at)
         VALUES($1,$2,'confirmed',ARRAY['manual'],NULL,$3,$3,$3)
         ON CONFLICT (workspace_id,host) DO UPDATE SET state='confirmed',confirmed_at=$3`,
        [site.fixture.a, host, Date.now() + i],
      )
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(base + '&zeit=30')
    await table.waitFor()
    assert.equal(await table.locator('tbody tr').count(), 11)
    await page
      .getByRole('button', { name: /^Marktdaten abrufen · / })
      .first()
      .click()
    const matrix = page.getByRole('dialog', { name: 'Marktdaten kaufen' })
    await matrix.waitFor()
    assert.equal(await matrix.locator('tbody tr').count(), 11)
    const fits = await matrix.evaluate((d) => {
      const grid = d.querySelector('.ca-buy-grid')!
      return d.scrollHeight <= d.clientHeight + 1 && grid.scrollHeight <= grid.clientHeight + 1
    })
    assert.ok(fits, 'the matrix scrolls')
    await matrix.getByText('vorhanden', { exact: false }).first().waitFor()
    if (shots) await page.screenshot({ path: `${shots}/kauf-matrix-10-light.png` })
    await page.getByRole('button', { name: 'Abbrechen' }).click()
    await page.setViewportSize({ width: 1440, height: 940 })
    await admin.query(`DELETE FROM data.competitor WHERE workspace_id=$1 AND host LIKE 'wettbewerb%'`, [
      site.fixture.a,
    ])

    // Empty pool: organic competitors from the market data go straight into the pool.
    await admin.query(
      "UPDATE data.competitor SET state='suggested',confirmed_at=NULL WHERE workspace_id=$1",
      [site.fixture.a],
    )
    await page.goto(base + '&zeit=30')
    const empty = page.locator('.ca-empty')
    await empty.getByRole('heading', { name: 'Organische Wettbewerber' }).waitFor()
    await shot('leerer-pool-light')
    const add = empty.getByRole('button', { name: /als Wettbewerber hinzufügen$/ }).first()
    if (await add.count()) {
      await add.click()
      await table.waitFor()
      assert.equal(await table.locator('tbody tr').count(), 2)
    }
  } finally {
    await admin.end()
  }
})

await test('hidden hosts on later pages stay hidden and a refused addition is explained', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    await save({ admin }, site.fixture.a, 'domainReport', 0, {
      delivery: 'purchase',
      report: {
        type: 'rivals',
        rows: [
          { domain: 'hidden.example', intersections: 10 },
          { domain: 'new.example', intersections: 9 },
        ],
      },
    })
    const pool = competitorPoolService(site.db)
    const { owner, a } = site.fixture
    await pool.change(owner, a, { domain: 'hidden.example', state: 'hidden' })
    for (let n = 1; n <= 10; n++) {
      await pool.change(owner, a, { domain: `aaa${n}.example`, state: 'hidden' })
    }
    const second = await pool.list(owner, a, { state: 'hidden', page: 2 })
    assert.ok(second.items.some(({ host }) => host === 'hidden.example'))
    await page.goto(site.origin + '/#/domains?site=' + site.fixture.a)
    const panel = page.locator('.ca-suggest')
    const add = panel.getByRole('button', { name: 'new.example als Wettbewerber hinzufügen' })
    await add.waitFor()
    assert.equal(await panel.getByText('hidden.example').count(), 0)
    await page.route('**/competitors/pool', (route) => route.abort(), { times: 1 })
    await add.click()
    await panel.getByRole('alert').waitFor()
  } finally {
    await admin.end()
  }
})

await test('growth, the log scale and missing traffic values keep zero separate from unknown', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const { owner, a } = site.fixture
  const domain = 'garten.example'
  const rival = rivals[0]!
  await competitorPoolService(site.db).change(owner, a, {
    domain: rival,
    source: 'analysis',
    state: 'confirmed',
  })
  await domainProfileService(site.db).open(owner, a, { domain, surface: 'competitors' })
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    const month = (n: number) => {
      const now = new Date()
      return iso(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n, 1))
    }
    for (const host of [domain, rival])
      await save({ admin }, a, 'domainReport', 0, {
        domain: host,
        delivery: 'purchase',
        report: {
          type: 'history',
          rows: (host === domain ? [0, 10, 1000] : [42]).map((traffic, i) => ({
            month: month(i - 3),
            organic: { traffic },
          })),
        },
      })
    await page.goto(site.origin + '/#/domains?site=' + a)
    const legend = page.locator('.ca-history-legend')
    await legend.getByText(/neu/).waitFor()
    assert.equal(await legend.locator('.ca-delta').last().innerText(), '–')
    await page.getByRole('group', { name: 'Achse' }).getByRole('button', { name: 'Log' }).click()
    const chart = page.locator('.ca-history svg.ca-plot')
    await chart.getByText('100', { exact: true }).waitFor()
    await chart.getByText('0', { exact: true }).waitFor()
    const values = page.locator('.ca-card').filter({ hasText: 'Organisch und bezahlt' })
    assert.equal(await values.locator('tbody .ca-num').first().innerText(), '–')
  } finally {
    await admin.end()
  }
})
