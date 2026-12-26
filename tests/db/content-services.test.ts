import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { ContentDecision, RuleHint } from '@crawlfoundry/contracts/agent/content'
import { UrlId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  briefMarkdown,
  careList,
  changeModule,
  checkAddress,
  checkText,
  contentOverlaps,
  contentPage,
  contentPages,
  createBrief,
  decideContent,
  exportService,
  exportSources,
  linksForText,
  linkSuggestions,
  listBriefs,
  prepareBrief,
  readBrief,
  storeDocument,
  trashService,
} from '@crawlfoundry/core'
import { readCompanyPage } from '@crawlfoundry/core/company-brief'
import { work } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { fetchPages, gardenAudit, origin, searchSource } from './content-fixture.ts'

const noRules = (): RuleHint[] => []

await test('the content services answer from stored data, keep decisions and stay in the website', async (suite) => {
  await using t = await setup()
  const { app: db } = t
  const { a, b, owner, reader, other } = t.fixture

  await suite.test('without an audit everything is named as missing and nothing is zero', async () => {
    const list = await contentPages(db, owner, a, {})
    assert.deepEqual([list.audit, list.search, list.total], [null, null, 0])
    assert.deepEqual(list.missing, [
      { part: 'audit', reason: 'not_measured' },
      { part: 'search', reason: 'not_connected' },
    ])
    const { body } = await prepareBrief(db, owner, a, { keyword: 'rosen pflegen' })
    assert.ok(body.open.includes('run_audit') && body.open.includes('connect_search'))
    assert.ok(body.open.includes('fetch_results') && body.open.includes('confirm_company'))
    assert.equal(body.results, null)
  })

  const auditId = await gardenAudit(t)
  await suite.test('without search readings the pages still have an assessment', async () => {
    const list = await contentPages(db, owner, a, { sort: 'path' })
    assert.equal(list.audit?.auditId, auditId)
    assert.deepEqual(
      list.items.map(({ path, status, search }) => [path, status, search]),
      [
        ['/', 200, null],
        ['/alt', 404, null],
        ['/balkon', 200, null],
        ['/rosen-pflege', 200, null],
        ['/rosen-sorten', 200, null],
      ],
    )
    assert.deepEqual(list.missing, [{ part: 'search', reason: 'not_connected' }])
  })

  await searchSource(t)
  const list = await contentPages(db, owner, a, {})
  const row = (path: string) => {
    const found = list.items.find((item) => item.path === path)
    assert.ok(found, path)
    return found
  }
  const [care, sorts, balcony, old] = ['/rosen-pflege', '/rosen-sorten', '/balkon', '/alt'].map(row)

  await suite.test(
    'the inventory shows clicks with their change and filters on the server',
    async () => {
      assert.equal(list.items[0]?.path, '/rosen-pflege')
      assert.deepEqual(care!.search, {
        ...{ clicks: 40, impressions: 900, position: 6, trend: 'down' },
        previous: { clicks: 70, impressions: 950, position: 4 },
      })
      assert.equal(old!.kind, 'error')
      assert.equal(row('/').kind, 'home')
      const falling = await contentPages(db, owner, a, { trend: 'down' })
      assert.deepEqual(
        falling.items.map(({ path }) => path),
        ['/rosen-pflege'],
      )
      const broken = await contentPages(db, reader, a, { state: 'errors' })
      assert.deepEqual([broken.total, broken.items[0]?.path], [1, '/alt'])
      const second = await contentPages(db, owner, a, { sort: 'path', limit: 2, offset: 2 })
      assert.deepEqual(
        [second.total, second.items.map(({ path }) => path)],
        [5, ['/balkon', '/rosen-pflege']],
      )
      assert.equal((await contentPages(db, owner, a, { search: 'balkon mit' })).total, 1)
    },
  )

  await suite.test('one page opens by ID and by address with queries, checks and links', async () => {
    const { page } = await contentPage(db, reader, a, { url: 'https://www.garten.example/rosen-pflege' })
    assert.equal(page.pageId, care!.pageId)
    assert.deepEqual(
      page.queries.map(({ query, others }) => [query, others]),
      [
        ['rosen pflegen', [origin + '/rosen-sorten']],
        ['rosen schneiden', []],
      ],
    )
    assert.deepEqual(
      [page.links.from.map(({ url }) => url), page.links.to.map(({ url }) => url)],
      [[origin + '/'], [origin + '/']],
    )
    assert.equal(page.checks.find(({ check }) => check === 'title')?.passed, true)
    assert.equal(page.depth, 1)
    assert.deepEqual((await contentPage(db, owner, a, { pageId: care!.pageId })).page, page)
    await assert.rejects(contentPage(db, owner, a, { url: origin + '/fehlt' }), { code: 'not_found' })
    await assert.rejects(contentPage(db, owner, b, { pageId: care!.pageId }), { code: 'not_found' })
  })

  await suite.test('the care list starts with what costs most and names the reason', async () => {
    const { items } = await careList(db, owner, a, {})
    assert.deepEqual(
      items.slice(0, 3).map(({ path, care }) => [path, care.action, care.urgency]),
      [
        ['/alt', 'redirect', 'high'],
        // It links to the broken page.
        ['/', 'refresh', 'high'],
        ['/rosen-pflege', 'merge', 'medium'],
      ],
    )
    assert.deepEqual(
      items.slice(1, 3).map(({ care }) => care.reason),
      ['link_broken', 'shared_queries'],
    )
    assert.ok(items.every(({ care }) => care.action !== 'leave'))
    assert.equal((await careList(db, owner, a, { minClicks: 10, action: 'merge' })).total, 1)
  })

  await suite.test('overlaps name the pages and which one leads', async () => {
    const { items } = await contentOverlaps(db, owner, a, {})
    assert.deepEqual(
      items.map(({ query, impressions, clicks, leader, changed, pages }) => ({
        ...{ query, impressions, clicks, leader, changed, pages: pages.length },
      })),
      [
        {
          ...{ query: 'rosen pflegen', impressions: 490, clicks: 22, changed: false, pages: 2 },
          leader: origin + '/rosen-pflege',
        },
      ],
    )
    assert.equal((await contentOverlaps(db, owner, a, { minImpressions: 500 })).total, 0)
  })

  await suite.test('a decision leaves a page out until its day and can be taken back', async () => {
    const until = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
    const choice = { target: 'page' as const, ids: [care!.pageId], decision: 'leave' as const }
    await assert.rejects(decideContent(db, reader, a, choice), { code: 'forbidden' })
    await assert.rejects(decideContent(db, other, a, choice), { code: 'not_found' })
    await assert.rejects(decideContent(db, owner, b, choice), { code: 'not_found' })
    await assert.rejects(decideContent(db, owner, a, { ...choice, until: '2020-01-01' }), {
      code: 'invalid_request',
    })
    await decideContent(db, owner, a, { ...choice, until, reason: 'Relaunch' })
    const paths = async (decided = false) =>
      (await careList(db, owner, a, { decided })).items.map(({ path }) => path)
    assert.ok(!(await paths()).includes('/rosen-pflege'))
    assert.ok((await paths(true)).includes('/rosen-pflege'))
    const { decision } = (await contentPage(db, owner, a, { pageId: care!.pageId })).page
    assert.deepEqual([decision?.reason, decision?.until, decision?.by], ['Relaunch', until, 'person'])
    await t.admin.query("UPDATE data.content_decision SET until='2020-01-01'")
    assert.ok((await paths()).includes('/rosen-pflege'))
    await decideContent(db, owner, a, { ...choice, decision: 'open' })
    assert.equal((await t.admin.query('SELECT FROM data.content_decision')).rowCount, 0)
    // One unknown page and nothing is stored.
    await assert.rejects(
      decideContent(db, owner, a, { ...choice, ids: [old!.pageId, UrlId.parse(randomUUID())] }),
      { code: 'not_found' },
    )
    assert.equal((await t.admin.query('SELECT FROM data.content_decision')).rowCount, 0)
  })

  await suite.test(
    'link suggestions use real queries, skip existing links and stay rejected',
    async () => {
      const incoming = await linkSuggestions(db, owner, a, { page: { pageId: care!.pageId } })
      const [first] = incoming.items
      assert.deepEqual(
        [first?.source.pageId, first?.target.pageId, first?.anchor, first?.reason],
        [sorts!.pageId, care!.pageId, 'rosen pflegen', 'same_query'],
      )
      // The home page links there already, and nobody links to a broken page.
      assert.ok(incoming.items.every(({ source }) => source.url !== origin + '/'))
      assert.equal((await linkSuggestions(db, owner, a, { page: { pageId: old!.pageId } })).total, 0)
      const outgoing = await linkSuggestions(db, owner, a, {
        page: { url: '/balkon' },
        direction: 'outgoing',
      })
      assert.ok(outgoing.items.some(({ target }) => target.pageId === sorts!.pageId))
      const top = await linkSuggestions(db, owner, a, {})
      assert.ok(top.items.some(({ suggestionId }) => suggestionId === first!.suggestionId))

      const ids = incoming.items.map(({ suggestionId }) => suggestionId)
      const reject: ContentDecision = {
        ...{ target: 'link', ids, decision: 'rejected', reason: 'Passt nicht' },
      }
      await decideContent(db, owner, a, reject)
      assert.equal((await linkSuggestions(db, owner, a, { page: { pageId: care!.pageId } })).total, 0)
      const rejected = await linkSuggestions(db, owner, a, { state: 'rejected' })
      assert.equal(rejected.total, ids.length)
      assert.equal(rejected.items[0]?.decision?.reason, 'Passt nicht')
      await decideContent(db, owner, a, { target: 'link', ids: [ids[0]!], decision: 'done' })
      const done = await linkSuggestions(db, owner, a, { state: 'done' })
      // No audit has run since, so nobody knows yet whether the link is there.
      assert.deepEqual([done.total, done.items[0]?.found], [1, null])
      await t.admin.query('UPDATE data.content_decision SET decided_at=1')
      assert.equal((await linkSuggestions(db, owner, a, { state: 'done' })).items[0]?.found, false)
    },
  )

  await suite.test('a new text gets links with the place in the text', async () => {
    const text = [
      'Wer Freude an Blüten hat, fängt klein an.',
      'Beim Rosen Schneiden hilft eine scharfe Schere. [Rosen Sorten](/rosen-sorten) gibt es viele.',
    ].join('\n\n')
    const { outgoing, incoming } = await linksForText(db, reader, a, {
      text,
      title: 'Rosen pflegen im Winter',
    })
    assert.deepEqual(
      outgoing.map(({ target, anchor, place }) => [target.pageId, anchor, place.paragraph, place.quote]),
      [[care!.pageId, 'Rosen Schneiden', 2, 'Beim Rosen Schneiden hilft eine scharfe Schere.']],
    )
    assert.deepEqual(
      incoming.filter(({ reason }) => reason === 'same_query').map(({ source }) => source.pageId),
      [care!.pageId, sorts!.pageId],
    )
  })

  const note = (title: string, content: string, reviewed: boolean) =>
    storeDocument(db, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      title,
      maximumCents: 0,
      body: {
        ...{ kind: 'note', category: 'fact', chamber: 'client', content, reviewed },
        ...{ origin: null, tags: [] },
      },
    })
  await suite.test('a text is compared with confirmed facts only', async () => {
    await storeDocument(db, owner, a, {
      ...{ id: DocumentId.parse(randomUUID()), version: null, title: 'Profil', maximumCents: 0 },
      body: {
        ...{ kind: 'profile', brand: 'Garten Beispiel', audience: 'Privatkunden', tone: null },
        offer: 'Wir pflegen Gärten seit 1998.',
      },
    })
    const team = await note('Team', 'Unser Team besteht aus 12 Gärtnern.', true)
    await note('Entwurf', 'Unser Team besteht aus 40 Gärtnern.', false)
    const text =
      'Das Team von GartenBeispiel hat 15 Gärtner. Wir pflegen Gärten seit 1998.\n\nMehr dazu bald.'
    const result = await checkText(db, reader, a, { text, title: 'Team', keyword: 'Team' }, noRules)
    assert.equal(result.facts, 2)
    assert.deepEqual(
      result.conflicts.map(({ kind, paragraph, fact }) => [kind, paragraph, fact.title]),
      [
        ['number', 1, 'Team'],
        ['brand', 1, 'Profil'],
      ],
    )
    assert.equal(result.conflicts[0]?.fact.documentId, team.id)
    assert.deepEqual(
      result.unproven.map(({ paragraph }) => paragraph),
      [1],
    )
    assert.equal(result.checks.find(({ check }) => check === 'keyword_in_title')?.passed, true)
    assert.ok(result.unmeasured.includes('sentences'))
    assert.equal(result.passed, result.checks.filter(({ passed }) => passed).length)
  })

  await suite.test(
    'an address is read through the fetch service and only from the own website',
    async () => {
      // Names ending in .example never leave the test network, so the site gets a public one.
      const site = 'https://garten.auditfixture'
      await t.admin.query('UPDATE app.workspace SET origin=$2 WHERE id=$1', [a, site])
      await assert.rejects(checkAddress(db, owner, a, { url: site + '/balkon' }, noRules), {
        code: 'not_configured',
      })
      const worker = await t.worker()
      await work.markSiteCrawl(worker, true)
      const stop = new AbortController()
      const loop = (async () => {
        while (!stop.signal.aborted)
          if (!(await readCompanyPage(worker, fetchPages, stop.signal))) await delay(50)
      })()
      try {
        await assert.rejects(
          checkAddress(db, owner, a, { url: 'https://andere.auditfixture/' }, noRules),
          {
            code: 'invalid_request',
          },
        )
        await assert.rejects(checkAddress(db, reader, a, { url: site + '/balkon' }, noRules), {
          code: 'forbidden',
        })
        const failed: string[][] = []
        const result = await checkAddress(db, owner, a, { url: site + '/balkon' }, (checks) => {
          failed.push(checks)
          return []
        })
        assert.equal(result.address?.title, 'Balkon mit Rosen gestalten')
        assert.equal(result.checks.filter(({ check }) => check === 'title').length, 1)
        assert.ok(result.findings.includes('canonical_missing'))
        assert.equal(failed.length, 1)
      } finally {
        stop.abort()
        await loop
        await worker.close()
        await t.admin.query('UPDATE app.workspace SET origin=$2 WHERE id=$1', [a, origin])
      }
    },
  )

  await suite.test('a briefing gathers stored data, never changes and moves to the trash', async () => {
    const stored = await createBrief(db, owner, a, { keyword: 'Rosen pflegen' })
    const { body, briefId } = stored
    assert.deepEqual(
      body.overlaps.map(({ url }) => url),
      [origin + '/rosen-pflege', origin + '/rosen-sorten'],
    )
    assert.ok(body.facts.some(({ category, text }) => category === 'offer' && text.includes('1998')))
    assert.ok(!body.facts.some(({ title }) => title === 'Entwurf'))
    assert.ok(body.open.includes('review_facts') && body.open.includes('choose_page'))
    assert.ok(body.missing.some(({ part, reason }) => part === 'results' && reason === 'not_measured'))
    assert.ok(body.sources.every(({ at }) => at > 0))
    const text = briefMarkdown(body, 'de')
    assert.match(text, /^# Briefing: Rosen pflegen\n/)
    assert.match(text, /- \[ \] Suchergebnisse abrufen/)
    // The file is for the author: words of the app, and no goals of the client.
    const own = { title: 'Ziel', documentId: briefId as never, origin: null, at: Date.now() }
    const forAuthor = briefMarkdown(
      {
        ...body,
        intent: { value: 'informational', source: 'manual', purchased: false, at: Date.now() },
        facts: [
          { ...own, category: 'goal', text: '500 Klicks mehr im Monat' },
          { ...own, category: 'brand', text: 'Gärtnerei seit 1998' },
        ],
      },
      'de',
    )
    assert.match(forAuthor, /Suchabsicht: Wissen \(/)
    assert.match(forAuthor, /\(Marke, /)
    assert.doesNotMatch(forAuthor, /informational|brand|500 Klicks/)
    assert.deepEqual(await readBrief(db, reader, a, briefId), stored)
    await assert.rejects(createBrief(db, reader, a, { keyword: 'Rosen' }), { code: 'forbidden' })
    await assert.rejects(readBrief(db, other, a, briefId), { code: 'not_found' })
    await assert.rejects(readBrief(db, owner, b, briefId), { code: 'not_found' })
    assert.equal((await listBriefs(db, owner, a, { keyword: 'ROSEN' })).total, 1)

    const trash = trashService(db)
    const kept = await trash.put(owner, a, { kind: 'content.brief', items: [briefId] })
    assert.equal((await listBriefs(db, owner, a, {})).total, 0)
    await assert.rejects(readBrief(db, owner, a, briefId), { code: 'not_found' })
    const entry = (await trash.list(owner, a, { kinds: ['content.brief'] })).items[0]
    assert.ok(entry && kept)
    await trash.restore(owner, a, { ids: [entry.id] })
    assert.deepEqual(await readBrief(db, owner, a, briefId), stored)
  })

  await suite.test('the lists become files with the same filters', async () => {
    const files = exportService(db, exportSources(db))
    const file = await files.create(reader, a, {
      kind: 'content.pages',
      format: 'csv',
      filter: { trend: 'down' },
    })
    assert.equal(file.rows, 1)
    let text = ''
    for await (const part of (await files.open(reader, a, file.id)).body)
      text += Buffer.from(part).toString('utf8')
    assert.match(text, /garten\.example\/rosen-pflege/)
    for (const kind of ['content.care', 'content.overlaps', 'content.links'])
      assert.ok((await files.create(owner, a, { kind, format: 'json' })).rows > 0, kind)
    await assert.rejects(files.create(owner, a, { kind: 'content.pages', filter: { falsch: 1 } }), {
      code: 'invalid_request',
    })
  })

  await suite.test('closed areas are named, a closed content area answers nothing', async () => {
    assert.ok(balcony)
    const close = async (feature: 'googleSearch' | 'content', version: number) => {
      await changeModule(db, owner, a, { feature, level: 'organization', enabled: false, version })
    }
    await close('googleSearch', 0)
    const closed = await contentPages(db, owner, a, {})
    assert.deepEqual([closed.search, closed.total], [null, 5])
    assert.deepEqual(closed.missing, [{ part: 'search', reason: 'no_right' }])
    await close('content', 1)
    await assert.rejects(contentPages(db, owner, a, {}), { code: 'forbidden' })
    await assert.rejects(
      decideContent(db, owner, a, { target: 'page', ids: [care!.pageId], decision: 'leave' }),
      { code: 'forbidden' },
    )
  })
})
