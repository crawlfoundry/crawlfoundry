// The pages AI answers link to, the files made of them and the competitors behind the groups.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CitationQuery } from '@crawlfoundry/contracts/visibility-citations'
import {
  adoptRivals,
  changeModule,
  exportCitations,
  getModules,
  policy,
  readAnswerExport,
  readCitationQuestions,
  readCitations,
  readVisibilitySummary,
} from '@crawlfoundry/core'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { openDatabase } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { visibilityRows } from './visibility-rows.ts'

const period = { from: '2026-12-01', to: '2026-12-21' }
const time = Date.parse('2026-12-08T10:00:00Z')

await test('links of AI answers as pages, websites and files', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other, apiKey } = t.fixture
  const rows = visibilityRows(t)
  const watched = await rows.question(a, 'Wer bietet Hochbeete an?')
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
  const run = await rows.run(a, 'settled', time)
  const first = {
    response: 'GartenHaus und Grünwerk.',
    citations: [
      'https://garten.example/a',
      'https://garten.example/b',
      'https://shop.gruenwerk.example/x',
    ],
  }
  const second = {
    response: 'Vielleicht.',
    citations: ['https://garten.example/a', 'https://lexikon.example/c'],
    sources: ['https://lexikon.example/gelesen'],
  }
  const openai = await rows.answer(a, watched, 'openai', time, first, run)
  const gemini = await rows.answer(a, watched, 'gemini', time + 1000, second, run)
  await rows.ask(run, watched, 'openai', time, 'delivered', openai)
  await rows.ask(run, watched, 'gemini', time + 1000, 'delivered', gemini)
  await rows.ask(run, watched, 'anthropic', time + 2000, 'failed')
  await rows.ask(run, watched, 'perplexity', time + 3000, 'unresolved')
  await rows.count()
  const list = (query: Partial<CitationQuery> = {}, actor = owner, site = a) =>
    readCitations(t.app, actor, site, { period, ...query })

  await suite.test('one answer counts once for each page and each website', async () => {
    const pages = await list()
    assert.deepEqual(
      pages.rows.map((row) => [row.item, row.domain, row.owner, row.answers, row.questions]),
      [
        ['garten.example/a', 'garten.example', 'own', 2, 1],
        ['garten.example/b', 'garten.example', 'own', 1, 1],
        ['lexikon.example/c', 'lexikon.example', 'other', 1, 1],
        ['shop.gruenwerk.example/x', 'gruenwerk.example', 'rival', 1, 1],
      ],
    )
    assert.deepEqual(pages.rows[0]?.sources, { openai: 1, gemini: 1 })
    assert.deepEqual([pages.answers, pages.total, pages.measurements], [2, 4, 1])
    assert.deepEqual(pages.counts, { own: 2, rival: 1, other: 1 })
    assert.deepEqual(
      Object.values(pages.groups).map((group) => group.answers),
      [2, 1, 1],
    )
    const domains = await list({ view: 'domains' })
    assert.deepEqual(
      domains.rows.map((row) => [row.item, row.answers]),
      [
        ['garten.example', 2],
        ['gruenwerk.example', 1],
        ['lexikon.example', 1],
      ],
    )
  })
  await suite.test('filters narrow the list and keep the counts of the groups', async () => {
    const own = await list({ owner: 'own' })
    assert.deepEqual([own.total, own.counts.other], [2, 1])
    const found = await list({ text: 'LEXIKON' })
    assert.deepEqual([found.total, found.counts], [1, { own: 0, rival: 0, other: 1 }])
    // A placeholder of a pattern is text like any other.
    assert.equal((await list({ text: '%' })).total, 0)
    const one = await list({ source: 'gemini' })
    assert.deepEqual([one.answers, one.total], [1, 2])
    // The choice of an assistant keeps the others to choose from.
    assert.deepEqual(one.sources.map((row) => row.provider).sort(), ['gemini', 'openai'])
    assert.deepEqual(
      (await list({ kind: 'read' })).rows.map((row) => row.item),
      ['lexikon.example/gelesen'],
    )
    // Only the first answer names the brand.
    const missed = await list({ mentioned: false })
    assert.deepEqual(
      [missed.answers, missed.rows.map((row) => row.item)],
      [1, ['garten.example/a', 'lexikon.example/c']],
    )
    assert.equal((await list({ mentioned: true })).total, 3)
    const sorted = await list({ sort: 'by:gemini', size: 10, page: 1 })
    assert.deepEqual(
      sorted.rows.slice(0, 2).map((row) => row.item),
      ['garten.example/a', 'lexikon.example/c'],
    )
  })
  await suite.test('a page names the questions behind it', async () => {
    const detail = await readCitationQuestions(t.app, owner, a, {
      period,
      view: 'pages',
      item: 'garten.example/a',
    })
    assert.equal(detail.url, 'https://garten.example/a')
    assert.equal(detail.total, 1)
    assert.partialDeepStrictEqual(detail.questions[0], {
      prompt: watched,
      text: 'Wer bietet Hochbeete an?',
      answers: 2,
      of: 2,
      sources: ['gemini', 'openai'],
      answer: gemini,
    })
    const missed = await readCitationQuestions(t.app, owner, a, {
      ...{ period, view: 'pages', item: 'garten.example/a', mentioned: false },
    })
    assert.partialDeepStrictEqual(missed.questions, [{ answers: 1, of: 1, sources: ['gemini'] }])
    await assert.rejects(
      readCitationQuestions(t.app, owner, a, { period, view: 'pages', item: 'fremd.example/a' }),
    )
  })
  await suite.test('the file holds the whole list or only the chosen rows', async () => {
    const all = await exportCitations(t.app, owner, a, { period })
    assert.deepEqual([all.allowed, all.rows.length], [true, 4])
    const some = await exportCitations(t.app, owner, a, { period, items: ['garten.example/b'] })
    assert.deepEqual(
      some.rows.map((row) => row.item),
      ['garten.example/b'],
    )
  })
  await suite.test('an installation with its own account may export answers of Google', async () => {
    const at = time + 5000
    await rows.answer(a, watched, 'google_ai_overview', at, second)
    await rows.count()
    const file = await exportCitations(t.app, owner, a, { period, origin: 'search' })
    assert.deepEqual([file.allowed, file.rows.length], [true, 2])
    assert.equal((await list({ origin: 'search' })).answers, 1)
    // The other origin is not affected.
    assert.equal((await exportCitations(t.app, owner, a, { period, origin: 'api' })).allowed, true)
  })
  await suite.test('the answers as a file name what is missing and why', async () => {
    const page = await readAnswerExport(t.app, owner, a, { page: 1 })
    const by = new Map(page.rows.map((row) => [row.provider, row]))
    assert.equal(page.total, 5)
    assert.partialDeepStrictEqual(by.get('openai'), {
      id: openai,
      question: 'Wer bietet Hochbeete an?',
      state: 'delivered',
      reason: null,
      mentioned: true,
      brands: ['GartenHaus', 'Grünwerk'],
      cited: first.citations,
      read: [],
      response: first.response,
    })
    assert.partialDeepStrictEqual(by.get('gemini'), {
      mentioned: false,
      brands: [],
      read: second.sources,
    })
    // A failed question can keep the id of its purchase. Only its state says that no answer exists.
    const failed = by.get('anthropic')
    assert.notEqual(failed?.state, 'delivered')
    // Nothing is known about an answer that never came. That is not a "no".
    for (const [provider, state] of [
      ['anthropic', 'failed'],
      ['perplexity', 'unresolved'],
    ] as const)
      assert.partialDeepStrictEqual(by.get(provider), {
        state,
        reason: 'unavailable',
        mentioned: null,
        brands: null,
        cited: null,
        response: null,
      })
    const chosen = await readAnswerExport(t.app, owner, a, { page: 1, source: 'gemini' })
    assert.equal(chosen.total, 1)
    // A moment before all of them, so later answers cannot shift the pages.
    assert.equal((await readAnswerExport(t.app, owner, a, { page: 1, upto: time - 1 })).total, 0)
    assert.equal((await readAnswerExport(t.app, owner, b, { page: 1, prompts: [watched] })).total, 0)
  })
  await suite.test('strangers and people without the website read nothing', async () => {
    assert.equal((await list({}, reader)).total, 4)
    assert.equal((await list({}, owner, b)).total, 0)
    for (const [actor, site] of [
      [reader, b],
      [other, a],
      [apiKey.identity, a],
    ] as const) {
      await assert.rejects(readCitations(t.app, actor, site, { period }))
      await assert.rejects(exportCitations(t.app, actor, site, { period }))
      await assert.rejects(readAnswerExport(t.app, actor, site, { page: 1 }))
      await assert.rejects(
        readCitationQuestions(t.app, actor, site, { period, view: 'domains', item: 'garten.example' }),
      )
    }
  })
  await suite.test('confirmed domains are taken over once and with permission only', async () => {
    const offer = async () => (await readVisibilitySummary(t.app, owner, a, { period })).share.offer
    const pool = competitorPoolService(t.app)
    await pool.change(owner, a, { domain: 'beet.example', state: 'confirmed' })
    assert.deepEqual(await offer(), ['beet.example'])
    const domains = ['beet.example']
    await assert.rejects(adoptRivals(t.app, reader, a, { domains }), { code: 'forbidden' })
    await assert.rejects(adoptRivals(t.app, other, a, { domains }))
    await assert.rejects(adoptRivals(t.app, owner, a, { domains: ['fremd.example'] }), {
      code: 'conflict',
    })
    assert.equal((await adoptRivals(t.app, owner, a, { domains })).added, 1)
    assert.equal((await adoptRivals(t.app, owner, a, { domains })).added, 0)
    assert.deepEqual(await offer(), [])
  })
  await suite.test('without the module no competitor is named', async () => {
    await rows.count()
    const { organizationVersion } = await getModules(t.app, owner, a)
    const change = { feature: 'competition', level: 'organization', enabled: false } as const
    await changeModule(t.app, owner, a, { ...change, version: organizationVersion })
    const found = await list({ origin: 'api' })
    assert.deepEqual([found.reason, found.offer, found.counts.rival], ['module', [], 0])
    const { share } = await readVisibilitySummary(t.app, owner, a, { period, origin: 'api' })
    assert.deepEqual([share.reason, share.brands.length, share.brands[0]?.share], ['module', 1, null])
    const file = await readAnswerExport(t.app, owner, a, { page: 1, source: 'openai' })
    assert.doesNotMatch(JSON.stringify(file.rows[0]?.brands), /gr(ü|ue)nwerk/i)
    await assert.rejects(adoptRivals(t.app, owner, a, { domains: ['beet.example'] }))
  })
  // The last case, because the first connection belongs to the mode from before.
  await suite.test('with Connect answers of Google hold back the whole file', async () => {
    await t.admin.query('ALTER TABLE app.installation DISABLE TRIGGER service_mode_fixed')
    try {
      await t.admin.query("UPDATE app.installation SET service_mode='connect-local'")
    } finally {
      await t.admin.query('ALTER TABLE app.installation ENABLE TRIGGER service_mode_fixed')
    }
    await using resources = new AsyncDisposableStack()
    const app = await openDatabase({
      url: t.urls.app,
      role: 'app',
      epoch: t.epoch,
      policy,
      serviceMode: 'connect-local',
    })
    resources.defer(() => app.close())
    const held = await exportCitations(app, owner, a, { period, origin: 'search' })
    assert.deepEqual([held.allowed, held.answers, held.rows], [false, 1, []])
    // The other origin is not affected.
    const free = await exportCitations(app, owner, a, { period, origin: 'api' })
    assert.deepEqual([free.allowed, free.rows.length], [true, 4])
  })
})
