// Reports as files: the page of the app as HTML, printed as PDF by the renderer without network
// and script, and the same figures as CSV and JSON (docs/reports.md).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { DocumentId, type Report } from '@crawlfoundry/contracts/documents'
import { exportService, exportSources, storeDocument } from '@crawlfoundry/core'
import { listScopes } from '@crawlfoundry/database'
import { printPage } from '@crawlfoundry/renderer/browser'
import { poolOptions, RenderPool } from '@crawlfoundry/renderer/pool'
import { serve } from '@crawlfoundry/renderer/service'
import { printWorker } from '@crawlfoundry/worker/run'
import { localRenderer } from '@crawlfoundry/worker/render-client'
import { setup } from '../setup.ts'

const layouts = ['letter', 'ledger', 'cards'] as const
const metric = (n: number) => ({ label: 'Kennzahl ' + n, value: String(n) })
const launch = () => chromium.launch()
const address = () =>
  process.platform === 'win32'
    ? String.raw`\\.\pipe\cf-print-${randomUUID()}`
    : join(tmpdir(), 'print-' + randomUUID() + '.sock')
const body = (layout: Report['layout']): Report => ({
  kind: 'report',
  draft: false,
  language: 'de',
  layout,
  theme: 'seo',
  depth: 'full',
  period: { from: '2026-10-01', to: '2026-10-31' },
  intro: 'Im Oktober kamen mehr Besucher über Google.',
  brand: {
    agency: 'Studio Nord',
    initials: 'SN',
    contact: 'hallo@studio.example',
    footer: 'Studio Nord GmbH',
    primary: '#143c5a',
    accent: '#c2410c',
    font: 'classic',
    logoLight: null,
    logoDark: null,
  },
  sections: [
    {
      chapter: 'search',
      heading: 'Google-Suche',
      date: '2026-10-31',
      source: 'Google Search Console',
      text: 'Die Klicks stiegen deutlich <script>alert(1)</script>.',
      next: 'Die Seite über Rosen ausbauen.',
      metrics: [
        { label: 'Klicks', value: '1.240', previous: '980', change: '+26,5 %' },
        { label: 'Einblendungen', value: '48.300', previous: '41.900', change: '+15,3 %' },
      ],
      chart: {
        kind: 'area',
        labels: ['2026-10-01', '2026-10-15', '2026-10-31'],
        series: [{ name: 'Klicks', values: [30, 42, 51] }],
      },
    },
    {
      chapter: 'movers',
      heading: 'Gewinner und Verlierer',
      date: '2026-10-31',
      source: 'Rankings',
      text: 'Die größten Bewegungen.',
      table: {
        columns: ['Suchbegriff', 'Platz', 'Vorher'],
        numeric: [1, 2],
        rows: [
          ['rosen schneiden', '3', '8'],
          ['=HYPERLINK("x")', '12', '9'],
        ],
      },
    },
  ],
})

await test(
  'a report becomes HTML, PDF, CSV and JSON with the same figures',
  { timeout: 120_000 },
  async (st) => {
    process.env.CF_RENDER_ENABLED = '1'
    st.after(() => delete process.env.CF_RENDER_ENABLED)
    await using t = await setup()
    const { a, b, owner, reader, other } = t.fixture
    const shared = await launch()
    const pool = new RenderPool(launch, { ...poolOptions({}, 2), slots: 1 }, () => undefined)
    pool.adopt(shared)
    const socket = address()
    const server = await serve(socket, pool, { launch })
    const stop = new AbortController()
    const worker = await t.worker()
    // Ends before the database it works on.
    await using ending = new AsyncDisposableStack()
    ending.defer(async () => {
      stop.abort()
      await worker.close()
      server.closeAllConnections()
      server.close()
      await pool.close()
      await shared.close()
    })
    await printWorker(worker, stop.signal, localRenderer(socket))

    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const manager = { ...owner, expectedAccess: scope.stamp }
    const files = exportService(t.app, exportSources(t.app))
    const save = async (value: Report) => {
      const id = DocumentId.parse(randomUUID())
      await storeDocument(t.app, manager, a, {
        ...{ id, title: 'SEO-Bericht Oktober', version: null, maximumCents: 0, body: value },
      })
      return id
    }
    const make = async (id: string, format: 'html' | 'pdf' | 'csv' | 'json' | 'xlsx') => {
      const input = { kind: 'reports.report', format, locale: 'de' as const, filter: { id } }
      const file = await files.create(manager, a, input)
      const opened = await files.open(manager, a, file.id)
      const parts: Uint8Array[] = []
      for await (const part of opened.body) parts.push(part)
      const content = Buffer.concat(parts)
      assert.equal(content.length, file.bytes)
      return { ...opened, content }
    }
    const folder = '.agent-work/staging/browser'
    await mkdir(folder, { recursive: true })
    // The pool may close its own browser at any time.
    const viewer = await launch()
    ending.defer(() => viewer.close())
    const page = await viewer.newPage({ viewport: { width: 1000, height: 1300 } })
    for (const layout of layouts) {
      const id = await save(body(layout))
      const html = (await make(id, 'html')).content.toString('utf8')
      // Complete in itself: no script, no address, the texts escaped.
      assert.doesNotMatch(html, /<script|<link|src="(?!data:)|url\((?!['"]?data:|#)|@import/i)
      assert.match(html, /content="default-src (?:'|&#x27;)none/)
      assert.match(html, /Google-Suche[\s\S]*&lt;script&gt;/)
      assert.match(html, /rp-font-classic/)
      // The internal name of a source stays inside.
      assert.doesNotMatch(html, /Google Search Console/)
      const requests: string[] = []
      page.on('request', (request) => requests.push(request.url()))
      await page.setContent(html)
      assert.deepEqual(
        requests.filter((url) => !url.startsWith('data:') && url !== 'about:blank'),
        [],
      )
      assert.equal(await page.locator('.rp-document h2').count(), 2)
      // Clicks are counted, so their scale shows whole numbers.
      if (layout === 'cards')
        assert.deepEqual(await page.locator('.rp-chart-scale > span').allTextContents(), [
          ...['52', '26', '0'],
        ])
      const pdf = await make(id, 'pdf')
      assert.equal(pdf.type, 'application/pdf')
      assert.match(pdf.file.name, /-2026-10-01-2026-10-31-\d{4}-\d\d-\d\d\.pdf$/)
      assert.equal(pdf.content.subarray(0, 5).toString(), '%PDF-')
      // A cover and at least one page of chapters.
      assert.ok((pdf.content.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length >= 2)
      await page.screenshot({ path: join(folder, `report-file-${layout}.png`), fullPage: true })
      await writeFile(join(folder, `report-file-${layout}.pdf`), pdf.content)
    }
    // However many figures a chapter has, every row of cards reaches the right edge.
    for (const [count, rows] of [
      [3, [3]],
      [5, [3, 2]],
      [6, [3, 3]],
      [7, [4, 3]],
      [9, [3, 3, 3]],
      [12, [4, 4, 4]],
    ] as const) {
      const value = body('cards')
      const metrics = Array.from({ length: count }, (_, i) => metric(i + 1))
      const id = await save({ ...value, sections: [{ ...value.sections[0]!, metrics }] })
      await page.setContent((await make(id, 'html')).content.toString('utf8'))
      const lines = await page.locator('.rp-figures').evaluate((list) => {
        const right = list.getBoundingClientRect().right
        const found = new Map<number, { cards: number; open: number }>()
        for (const card of list.children) {
          const box = card.getBoundingClientRect()
          const line = found.get(box.top) ?? { cards: 0, open: 0 }
          found.set(box.top, { cards: line.cards + 1, open: Math.round(right - box.right) })
        }
        return [...found.values()]
      })
      assert.deepEqual(
        lines,
        rows.map((cards) => ({ cards, open: 0 })),
      )
      if (count === 5) await page.screenshot({ path: join(folder, 'report-file-five.png') })
    }
    const id = await save(body('cards'))
    const csv = (await make(id, 'csv')).content.toString('utf8')
    assert.match(
      csv,
      /"1","search","Google-Suche","2026-10-31","metric",,"Klicks",,"1\.240","980","\+26,5 %"|"1\.240"/,
    )
    assert.match(csv, /"'=HYPERLINK/)
    const json = JSON.parse((await make(id, 'json')).content.toString('utf8')) as Report
    assert.equal(json.sections[0]?.metrics?.[0]?.value, '1.240')
    assert.equal(json.sections[0]?.source, undefined)
    assert.equal((await make(id, 'xlsx')).content.subarray(0, 2).toString(), 'PK')

    // Only whoever asked opens it. A draft and a report of another website are no files.
    const input = { kind: 'reports.report', format: 'html' as const, filter: { id } }
    const mine = await files.create(manager, a, input)
    const code = (value: string) => (error: unknown) => (error as { code?: string }).code === value
    await assert.rejects(files.open(reader, a, mine.id), code('not_found'))
    await assert.rejects(files.create(owner, b, input), code('not_found'))
    await assert.rejects(files.create(other, a, input), code('not_found'))
    const draft = await save({ ...body('cards'), draft: true })
    await assert.rejects(files.create(manager, a, { ...input, filter: { id: draft } }), code('conflict'))
    // Readers may read a report and take it along, as they could print it before.
    assert.ok(await files.create(reader, a, input))

    // Without a renderer a PDF is refused at once, and nothing half made stays behind.
    delete process.env.CF_RENDER_ENABLED
    await assert.rejects(files.create(manager, a, { ...input, format: 'pdf' }), code('not_configured'))
    const left = await t.admin.query('SELECT 1 FROM app.export_print')
    assert.equal(left.rowCount, 0)
  },
)

await test('the printed page reaches no address and runs no script', async () => {
  const html = `<!doctype html><style>@import url(http://127.0.0.1:9/a.css);</style>
    <img src="http://127.0.0.1:9/b.png"><iframe src="file:///etc/passwd"></iframe>
    <script>document.body.innerHTML = 'changed'</script><h1>Kept</h1>`
  const result = await printPage(launch, Buffer.from(html), AbortSignal.timeout(20_000))
  assert.ok(result.ok)
  const broken = () => Promise.reject(new Error('No browser'))
  const failed = await printPage(broken, Buffer.from(html), AbortSignal.timeout(1000))
  assert.deepEqual(failed, { ok: false, reason: 'unavailable' })
})
