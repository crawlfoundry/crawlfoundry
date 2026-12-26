// Two runs of one website: what programs read about their differences, every external link
// and everything known about one page.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  auditComparedLinks,
  auditComparedPages,
  auditComparison,
  auditExternalLinks,
  auditLinks,
  auditOverview,
  pageDetails,
} from '@crawlfoundry/core'
import { listScopes } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { exportRows } from './export-rows.ts'
import { twoRuns } from './two-runs-fixture.ts'

const refused = (code: string) => (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === code

await test('programs compare two runs and read every external link and one page', async (suite) => {
  await using t = await setup()
  const worker = await t.worker()
  const { a, c, other } = t.fixture
  try {
    const { first, second } = await twoRuns(t, worker)
    const [scope] = await t.app.read(t.fixture.owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const owner = { ...t.fixture.owner, expectedAccess: scope.stamp }

    await suite.test('metrics, findings, pages and links', async () => {
      const value = await auditComparison(t.app, owner, a, {})
      assert.deepEqual([value.before.auditId, value.after.auditId], [first, second])
      const pages = value.metrics.find((row) => row.metric === 'pages')
      assert.deepEqual([pages?.before, pages?.after, pages?.difference], [31, 30, -1])
      const health = (await auditOverview(t.app, owner, a, { audit: second })).health.score
      assert.equal(value.metrics.find((row) => row.metric === 'health')?.after, health)
      const rules = await auditComparedPages(t.app, owner, a, { limit: 500 })
      assert.ok(rules.kind === 'rules')
      const missing = rules.items.find((row) => row.rule === 'title_missing')
      assert.deepEqual([missing?.new, missing?.fixed], [1, 0])
      const affected = await auditComparedPages(t.app, owner, a, { rule: 'title_missing', state: 'new' })
      assert.ok(affected.kind === 'pages')
      assert.deepEqual(
        affected.items.map((row) => row.path),
        ['/artikel/5'],
      )
      const links = await auditComparedLinks(t.app, owner, a, { before: String(value.before.number) })
      assert.equal(links.counts.removed, 2)
      await assert.rejects(auditComparison(t.app, other, a, {}), refused('not_found'))
      await assert.rejects(
        auditComparison(t.app, owner, a, { before: second, after: first }),
        refused('invalid_request'),
      )
    })

    await suite.test('every external link with its status and pages', async () => {
      const list = await auditExternalLinks(t.app, owner, a, {})
      assert.ok(list.kind === 'addresses')
      assert.deepEqual(
        list.items.map(({ url, state, status, pages }) => [url, state, status, pages]),
        [
          ['https://weg.linkziel.auditfixture/alt', 'broken', 404, 1],
          ['https://verband.linkziel.auditfixture/', 'ok', 200, 30],
        ],
      )
      assert.deepEqual(
        list.items[0]?.examples.map((page) => page.path),
        ['/artikel/3'],
      )
      assert.deepEqual([list.domains, list.states.broken, list.states.ok], [2, 1, 1])
      const pages = await auditExternalLinks(t.app, owner, a, {
        url: 'https://verband.linkziel.auditfixture/',
        limit: 20,
        offset: 20,
      })
      assert.ok(pages.kind === 'pages')
      assert.deepEqual([pages.total, pages.items.length, pages.next], [30, 10, null])
      for (const [query, total] of [
        [{ domain: 'linkziel.auditfixture' }, 2],
        [{ domain: 'verband.linkziel.auditfixture' }, 1],
        [{ domain: 'ziel.auditfixture' }, 0],
        [{ state: 'broken' }, 1],
        [{ status: 200, search: 'VERBAND' }, 1],
      ] as const) {
        const found = await auditExternalLinks(t.app, owner, a, query)
        assert.ok(found.kind === 'addresses')
        assert.equal(found.total, total)
      }
      // The address was stored without its query.
      const { rows } = await t.admin.query<{ doc: string }>(
        'SELECT external::text AS doc FROM data.audit_link_run WHERE audit_id=$1',
        [second],
      )
      assert.doesNotMatch(rows[0]?.doc ?? '?', /\?/)
      await assert.rejects(auditExternalLinks(t.app, other, c, { audit: second }), refused('not_found'))
    })

    await suite.test('one page in sections of choice', async () => {
      const short = await pageDetails(t.app, owner, a, {
        url: 'https://www.garten.auditfixture/artikel/5/',
      })
      assert.equal(short.page.path, '/artikel/5')
      assert.deepEqual(Object.keys(short.sections), ['summary', 'findings'])
      const finding = short.sections.findings?.find((row) => row.rule === 'title_missing')
      assert.deepEqual([finding?.since?.auditId, finding?.excepted], [second, false])

      const full = await pageDetails(t.app, owner, a, {
        pageId: short.page.urlId,
        locale: 'de',
        include: [
          ...([
            'indexing',
            'meta',
            'content',
            'links_in',
            'links_out',
            'link_checks',
            'external_links',
          ] as const),
          ...(['resources', 'redirects', 'structured_data', 'technical', 'render', 'devices'] as const),
          ...(['performance', 'route', 'history', 'search', 'index', 'visitors', 'behavior'] as const),
        ],
      })
      const { sections } = full
      assert.ok(sections.meta && 'title' in sections.meta)
      assert.equal(sections.meta.descriptions, 1)
      assert.ok(sections.links_in && 'total' in sections.links_in)
      assert.deepEqual(sections.links_in.items.map((link) => link.source.path).toSorted(), [
        '/artikel/3',
        '/artikel/4',
      ])
      assert.equal(sections.history?.length, 1)
      assert.equal(sections.history?.[0]?.run.auditId, first)
      assert.ok(sections.history?.[0]?.differs?.includes('title'))
      // Nothing is connected, only these sections say so.
      for (const name of ['search', 'index', 'visitors', 'behavior'] as const)
        assert.deepEqual(sections[name], { missing: 'not_connected', source: null })
      await assert.rejects(pageDetails(t.app, owner, a, { url: '/fehlt' }), refused('not_found'))
      await assert.rejects(pageDetails(t.app, other, a, { url: '/' }), refused('not_found'))
    })

    await suite.test('the lists of a run as files', async () => {
      const rows = (kind: string, filter = {}) => exportRows(t, owner, a, kind, filter)
      const pages = await rows('audit.pages')
      assert.equal(pages.length, 30)
      assert.partialDeepStrictEqual(
        pages.find(({ path }) => path === '/artikel/5'),
        {
          ...{ status: 200, title: null, language: 'de' },
        },
      )
      assert.equal((await rows('audit.pages', { audit: first })).length, 31)
      const { findings } = await auditOverview(t.app, owner, a, {})
      const found = await rows('audit.findings')
      assert.equal(found.length, findings.errors + findings.warnings + findings.notices)
      const errors = await rows('audit.findings', { severity: 'error' })
      assert.equal(errors.length, findings.errors)
      const missing = found.filter(({ rule }) => rule === 'title_missing')
      assert.deepEqual(
        missing.map(({ path, excepted }) => [path, excepted]),
        [['/artikel/5', 'no']],
      )
      const links = await rows('audit.links', { url: '/artikel/5', direction: 'in' })
      assert.deepEqual(links.map(({ source }) => source).toSorted(), ['/artikel/3', '/artikel/4'])
      // A later window starts right after the one before, for every kind of link.
      for (const rel of ['all', 'nofollow', 'weak', 'broken'] as const) {
        const all = await auditLinks(t.app, owner, a, { rel, limit: 500 })
        const walked = []
        for (let offset: number | null = 0; offset !== null;) {
          const part: Awaited<ReturnType<typeof auditLinks>> = await auditLinks(t.app, owner, a, {
            ...{ rel, limit: 7, offset },
          })
          walked.push(...part.items)
          offset = part.next
        }
        assert.deepEqual(walked, all.items)
        const past = await auditLinks(t.app, owner, a, { rel, limit: 7, offset: 7000 })
        assert.deepEqual([past.total, past.items], [all.total, []])
      }
      // Without a page the file walks the run and still holds the rows of the list.
      for (const filter of [{}, { placement: 'content' }, { rel: 'nofollow' }] as const) {
        const list = await auditLinks(t.app, owner, a, { ...filter, limit: 500 })
        assert.deepEqual(
          (await rows('audit.links', filter))
            .map((row) => [row.source, row.target, row.anchor])
            .toSorted(),
          list.items.map((row) => [row.source.path, row.target.path, row.anchor]).toSorted(),
        )
      }
      assert.deepEqual(
        (await rows('audit.external_links')).map((row) => [row.url, row.status, row.pages, row.example]),
        [
          ['https://weg.linkziel.auditfixture/alt', 404, 1, '/artikel/3'],
          ['https://verband.linkziel.auditfixture/', 200, 30, '/'],
        ],
      )
      await assert.rejects(exportRows(t, other, a, 'audit.pages'), refused('not_found'))
      await assert.rejects(rows('audit.pages', { sort: 'x' }), refused('invalid_request'))
    })

    await suite.test('single links and external links leave together', async () => {
      await t.admin.query(
        `UPDATE data.audit_link_run SET links_removed_at=1,external=NULL WHERE audit_id=$1`,
        [second],
      )
      await assert.rejects(auditExternalLinks(t.app, owner, a, {}), refused('detail_expired'))
      const page = await pageDetails(t.app, owner, a, { url: '/', include: ['summary', 'links_out'] })
      assert.deepEqual(page.sections.links_out, { missing: 'expired' })
      assert.ok(page.sections.summary?.outgoing)
    })
  } finally {
    await worker.close()
  }
})
