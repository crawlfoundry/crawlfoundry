import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { linkInsightService } from '@crawlfoundry/core/link-insights'
import { setup } from '../setup.ts'
import { buy, date, linking } from './market-lists-fixture.ts'

const link = (domain: string) => ({
  from: 'https://' + domain + '/post',
  to: 'https://garten.example/rosen',
  anchor: 'Rosen',
  follow: true,
  first: date(60),
  lost: null,
})

async function changes(of: 'domains' | 'links', last: string) {
  await using t = await setup()
  const { owner, a } = t.fixture
  const first = Array.from({ length: 1000 }, (_, i) => 'n' + i + '.de')
  const size = { partial: true, total: 1001 }
  const lists = [
    [31, 'news.de'],
    [1, last],
  ] as const
  for (const [ago, tail] of lists) {
    const delivery = randomUUID()
    for (const [index, hosts] of [first, [tail]].entries()) {
      const body =
        of === 'domains'
          ? linking(
              hosts.map((domain) => ({ domain, links: 1 })),
              size,
            )
          : { delivery: 'purchase', globalLinks: true, links: hosts.map(link), ...size }
      const { id } = await buy(t, a, of === 'domains' ? 'linkReport' : 'marketLinks', ago, body)
      // As after adoption, the two documents belong to one delivery.
      await t.admin.query(
        `UPDATE data.domain_observation SET delivery=$2,page=$3
         WHERE workspace_id=$1 AND document_id=$4`,
        [a, delivery, index + 1, id],
      )
    }
  }
  const result = await linkInsightService(t.app).changes(owner, a, {
    of,
    from: date(31),
    to: date(1),
    state: 'lost',
  })
  assert.deepEqual(result.earlier, { day: date(31), rows: 1001, whole: true })
  assert.ok(result.later)
  assert.equal(result.later.day, date(1))
  return {
    rows: result.later.rows,
    whole: result.later.whole,
    reason: result.unknown,
    lost: result.rows.map((row) => row.domain),
  }
}

for (const [of, unit] of [
  ['domains', 'Domains'],
  ['links', 'Links'],
] as const) {
  await test('Überlappende Seiten bei ' + unit, async () => {
    assert.deepEqual(
      await changes(of, 'n999.de'),
      { rows: 1000, whole: false, reason: 'later_partial', lost: [] },
      'Nur 1.000 von 1.001 ' + unit + ' sind belegt. Für news.de ist kein Verlust nachgewiesen',
    )
  })

  await test('Vollständige Liste bei ' + unit, async () => {
    assert.deepEqual(
      await changes(of, 'andere.de'),
      { rows: 1001, whole: true, reason: null, lost: ['news.de'] },
      'Bei vollständigen Listen muss der echte Verlust von news.de sichtbar bleiben',
    )
  })
}

async function imported(domains: string[]) {
  await using t = await setup()
  const { owner, a } = t.fixture
  const service = backlinkService(t.app)
  const sites = domains.map((domain) => ({ domain, pages: 17, targets: null }))
  const input = { date: date(1), sites, links: [], pages: [] }
  const preview = await service.importSearch(owner, a, { ...input, preview: true })
  await service.importSearch(owner, a, { ...input, preview: false })
  const saved = await service.merged(owner, a, { text: 'news.de' })
  assert.equal(saved.rows[0]?.domain, 'news.de')
  assert.equal(saved.rows[0]?.linksFrom, 'search')
  return [preview.sample[0]?.pages, saved.rows[0]?.links]
}

await test('Identische Zeilen im selben Bericht', async () => {
  assert.deepEqual(
    await imported(['news.de', 'news.de']),
    [17, 17],
    'Die Vorschau und die gespeicherte Quelle müssen dieselben 17 Seiten nur einmal zählen',
  )
})

await test('Verschiedene Subdomains zählen jeweils mit', async () => {
  assert.deepEqual(await imported(['a.news.de', 'b.news.de']), [34, 34])
})
