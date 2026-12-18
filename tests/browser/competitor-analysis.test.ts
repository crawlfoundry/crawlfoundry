// The competitor analysis (W4) in the browser against the real server and database:
// overview of the pool, topics, keywords, the duel and the paid market modules.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import {
  AnyLinkReportDocument,
  DomainReportDocument,
  LinkReportDocument,
} from '@crawlfoundry/contracts/market-reports'
import { Answer } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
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
          partial: false,
          source: 'Synthetischer Test',
          delivery: 'purchase',
          total: 6,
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
    answers: { total: number }
  }
  assert.deepEqual(
    analysis.hosts.map((h) => h.host),
    ['garten.example', ...rivals],
  )
  assert.equal(analysis.hosts[0]!.own, true)
  assert.equal(analysis.topics.length, 4)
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
  await page.goto(base + '&zeit=30')
  const table = page.locator('.ca-compare')
  await table.waitFor()
  await page.locator('.ca-multiples .ca-multiple').first().waitFor()
  const rows = table.locator('tbody tr')
  assert.equal(await rows.count(), 5)
  assert.match((await rows.first().textContent()) ?? '', /garten\.example.*du/)
  await page.getByText('Marktdaten · Stand', { exact: false }).waitFor()
  await shot('ueberblick-1M-light')
  await page.goto(base + '&zeit=90')
  await table.waitFor()
  await page.locator('.ca-multiples .ca-multiple').first().waitFor()
  await shot('ueberblick-3M-light')
  // Euro values, authority on 0 to 100 and the link gap of both fetched rivals.
  await table.getByText(/€/).first().waitFor()
  await table.getByText('mittel', { exact: true }).first().waitFor()
  const gap = page.locator('.ca-gap-table')
  await gap.getByText('gartenblog.example').waitFor()
  assert.equal(await gap.locator('tbody tr').count(), 6)
  // The domain opens its detail with the stored market modules.
  await page.getByRole('button', { name: 'Details zu ' + rivals[0] + ' öffnen' }).click()
  const detail = page.getByRole('dialog', { name: rivals[0]! })
  await detail.getByText('Link-Kennzahlen').waitFor()
  await detail.getByRole('button', { name: 'Keyword-Vergleich öffnen' }).waitFor()
  if (shots) await page.screenshot({ path: `${shots}/detail-light.png` })
  await page.keyboard.press('Escape')
  await detail.waitFor({ state: 'hidden' })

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
  await shot('duell-light')

  // Topics and keywords.
  await page.goto(base + '&zeit=90')
  await table.waitFor()
  await page
    .getByRole('tab', { name: 'Themen' })
    .or(page.getByRole('link', { name: 'Themen' }))
    .first()
    .click()
  await page.locator('.ca-topics table').waitFor()
  await page.locator('.ca-keywords').waitFor()
  await page.getByRole('button', { name: 'Rosen', exact: true }).click()
  await page.waitForURL(/theme=Rosen/)
  await page.locator('.ca-keywords table tbody tr').first().waitFor()
  await shot('themen-light')
  await page.getByRole('button', { name: 'Rosen', exact: true }).click()
  await page.waitForURL((url) => !url.href.includes('theme=Rosen'))
  await page
    .getByRole('tab', { name: 'Keywords' })
    .or(page.getByRole('link', { name: 'Keywords' }))
    .first()
    .click()
  await page.locator('.ca-keywords table tbody tr').first().waitFor()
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
  await page.evaluate(() => localStorage.setItem('cf.theme', 'dark'))
  await page.goto(base + '&zeit=90')
  await page.reload()
  await page.locator('html[data-theme=dark]').waitFor()
  await table.waitFor()
  await page.locator('.ca-multiples .ca-multiple').first().waitFor()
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
  await page.evaluate(() => localStorage.setItem('cf.theme', 'light'))
  await page.reload()

  // Without competitors in the pool the empty state names the price of market data.
  const reset = new Client({ connectionString: site.urls.migrate })
  await reset.connect()
  try {
    await reset.query(
      "UPDATE data.competitor SET state='suggested',confirmed_at=NULL WHERE workspace_id=$1",
      [site.fixture.a],
    )
  } finally {
    await reset.end()
  }
  await page.goto(base + '&zeit=30')
  await page
    .locator('.ca-empty')
    .getByText(/Marktdaten kosten .* je Domain/)
    .waitFor()
  await shot('leer-light')
})
