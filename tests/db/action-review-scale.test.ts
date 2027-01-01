// The evidence of the Action Center (action_evidence.sql) on a large website. A new reading
// looks at every open task, an import changes thousands of rows in one statement.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setup, type TestSystem } from '../setup.ts'
import { agents, content, taskWork } from '@crawlfoundry/database'
import { decideSuggestion, reviewSuggestions } from '@crawlfoundry/core'
import { taskBoard } from '@crawlfoundry/core/tasks'
import { agentServer, without } from '../agent.ts'
import { AuditId } from '@crawlfoundry/contracts/access'
import { DataSnapshot, Rule } from '@crawlfoundry/contracts/evidence'
import { assess, auditIssue, type Context } from '../../packages/core/src/action-evidence.ts'
import { moduleCommand, moduleQuery } from '../../packages/core/src/modules.ts'
import { gardenAudit, origin, report as searchReport, searchSource } from './content-fixture.ts'

const day = 86400000
const iso = (at: number) => new Date(at).toISOString().slice(0, 10)
const market = { market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' }

// Fifty tasks of every kind. Every fifth of a kind rests on a page or topic that is gone.
export async function openTasks(t: TestSystem, observed: number) {
  // Only the worker stores market reports. Simulate stored deliveries directly.
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await t.admin.query(
    `WITH facts AS (
       SELECT n,kind,CASE kind
         WHEN 'gap' THEN jsonb_build_object('keyword',CASE WHEN n%5=0 THEN 'fremd thema '||n ELSE 'beet sorte'||n END,
           'rival','rival.example','position',3,'volume',100,'url','https://rival.example/'||n)
         WHEN 'market' THEN jsonb_build_object('keyword',CASE WHEN n%5=0 THEN 'fremd thema '||n ELSE 'beet sorte'||n+1 END,
           'signal','position','position',7,'volume',200,'url','https://garten.example/beet-'||n+100)
         WHEN 'link' THEN jsonb_build_object('status',404,'links',12,
           'url','https://garten.example/'||CASE WHEN n%5=0 THEN 'beet-'||n+200 ELSE 'weg-'||n END)
         ELSE jsonb_build_object('spam',90,'links',20,'domain','spam'||n||'.example') END
         ||jsonb_build_object('source',kind) AS snapshot
       FROM generate_series(1,50) n CROSS JOIN unnest(ARRAY['gap','market','link','spam']) kind
     ), tasks AS (
       INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
       SELECT $1,$2,encode(sha256(convert_to(kind||n,'UTF8')),'hex'),$3::bigint+n FROM facts
       RETURNING id,fingerprint
     ) INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,document_id,snapshot)
       SELECT $1,x.id,f.kind,true,$3,data.expiry($3),'baseline',
         CASE WHEN f.kind IN ('gap','link') THEN $4::uuid END,f.snapshot
       FROM facts f JOIN tasks x ON x.fingerprint=encode(sha256(convert_to(f.kind||f.n,'UTF8')),'hex')`,
    [t.fixture.a, t.fixture.owner.subject, observed, await report(t, observed, [])],
  )
}

export async function report(t: TestSystem, at: number, rows: object[]) {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,'domainReport','Report',$3,$4,$5,$5)`,
    [
      t.fixture.a,
      id,
      JSON.stringify({
        ...{ kind: 'domainReport', domain: 'garten.example', date: iso(at), market },
        ...{ partial: false, source: 'Fixture', delivery: 'library' },
        report: { type: 'gap', rival: 'rival.example', rows },
      }),
      randomUUID().replaceAll('-', '').repeat(2),
      at,
    ],
  )
  return id
}

// 5,000 pages with the same facts as a real crawl. One in ten was reached through a redirect.
export async function largeSite(t: TestSystem) {
  const audit = await gardenAudit(t)
  await t.admin.query(
    `WITH added AS (
       INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,1,'/beet-'||n FROM generate_series(100,5099) n RETURNING id,path
     ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
       SELECT $1,$2,id,split_part(path,'-',2)::int,200,
         (SELECT facts FROM data.audit_page WHERE audit_id=$2 AND ordinal=0)
           ||jsonb_build_object('title','Beet Sorte'||(split_part(path,'-',2)::int-99))
           ||CASE WHEN split_part(path,'-',2)::int%10=3 THEN jsonb_build_object('relations',jsonb_build_object(
             'redirects',jsonb_build_array(jsonb_build_object('path',replace(path,'beet','alt'))))) ELSE '{}' END,
         '{}',0,0 FROM added`,
    [t.fixture.a, audit],
  )
  await t.admin.query(
    `INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at)
     VALUES($1,'rival.example','confirmed',ARRAY['manual'],1,1,1)`,
    [t.fixture.a],
  )
}

export async function timed(run: () => Promise<unknown>) {
  const start = performance.now()
  await run()
  return performance.now() - start
}

await test('the SQL review agrees with the card on old measurements and keyword subjects', async () => {
  await using t = await setup()
  const now = Date.now()
  const { rows } = await t.admin.query<{
    rule: string
    version: number
    held: boolean
    supported: boolean
  }>(
    `SELECT rule,version,data.action_unverified(rule,version) held,
       data.baseline_supported(jsonb_build_object('rule',rule,'normalization',1,'ruleVersion',version)) supported
     FROM unnest($1::text[]) rule CROSS JOIN generate_series(13,17) version`,
    [Rule.options],
  )
  const changed = new Set([
    'external_link_broken',
    'response_slow',
    'response_very_slow',
    'heading_missing',
    'heading_multiple',
    'heading_duplicate',
    'title_heading_same',
    'content_short',
    'content_thin',
    'content_script_only',
    'content_duplicate',
    'soft_404',
    'link_body_missing',
    'device_content_delta',
    'rendered_content_delta',
  ])
  for (const { rule, version, held, supported } of rows) {
    assert.equal(supported, version === 16 || (version === 15 && !changed.has(rule)), rule)
    assert.equal(held, !supported, rule)
    const skipped = ['noindex', 'link_noindex', 'content_thin'].includes(rule)
    assert.equal(
      auditIssue(Rule.parse(rule), now, held, now),
      skipped ? 'wrong_action' : held ? 'unverified' : undefined,
      rule,
    )
  }
  const context: Context = {
    now,
    domain: 'garten.example',
    country: 'DE',
    area: '',
    search: null,
    pages: new Map(),
    business: [],
    rivals: new Set(['rival example']),
  }
  for (const [keyword, key] of [
    ['backlinks check', 'gap:backlink check'],
    ['check backlinks', 'gap:backlink check'],
    ['custom bikes bikes', 'gap:bike custom'],
    ['custom bikes', 'gap:bike custom'],
    ['Bäume Glas', 'gap:baeume gla'],
    ['Bus Rad', 'gap:bus rad'],
    ['Œuvre série', 'gap:oeuvre serie'],
  ]) {
    const finding = DataSnapshot.parse({
      source: 'gap',
      rival: 'rival.example',
      url: 'https://rival.example/',
      keyword,
      position: 5,
      volume: 60,
    })
    const verdict = await assess(finding, now, context, true)
    assert.ok('key' in verdict)
    const result = await t.admin.query<{ subject: string }>('SELECT data.action_subject($1) subject', [
      finding,
    ])
    assert.equal(verdict.key, key)
    assert.equal(result.rows[0]?.subject, key)
  }
})

await test('a failed recommendation read restores the caller’s write binding', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  await moduleCommand('agents', t.app, owner, a, async (tx, s) => {
    const expected = await taskWork.reviewLock(tx, s)
    await assert.rejects(
      content.asRead(tx, async (part) => {
        await taskWork.suggestions(part, s)
        throw new Error('Interrupted read')
      }),
      /Interrupted read/,
    )
    assert.deepEqual(await taskWork.reviewLock(tx, s), expected)
  })
})

async function gapAudit(t: TestSystem) {
  const { a } = t.fixture
  await gardenAudit(t)
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await t.admin.query(
    `INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at)
     VALUES($1,'rival.example','confirmed',ARRAY['manual'],1,1,1)`,
    [a],
  )
}

await test('only an own page supports the gap throughout rejection, undo and planning', async () => {
  await using t = await setup()
  const { a, owner, reader } = t.fixture
  await gapAudit(t)
  await report(t, Date.now() - day, [
    { phrase: 'Rosen pflegen', position: 4, url: 'https://rival.example/rosen', stats: { volume: 80 } },
  ])
  const gap = async () =>
    (await reviewSuggestions(t.app, owner, a)).items.find(
      ({ statement }) => statement.code === 'reviewGap',
    )
  const card = await gap()
  assert.ok(card)
  assert.deepEqual(card.pages, [origin + '/rosen-pflege'])
  const choice = { kind: 'plan' as const, refs: [card.ref] }
  await assert.rejects(decideSuggestion(t.app, reader, a, choice), { code: 'forbidden' })
  await using server = await agentServer(t)
  const limited = await server.connect('api', { rights: without('actions', 'write') })
  const denied = await server.rest(limited, 'POST', `/api/v1/sites/${a}/suggestions/decision`, {
    choice,
  })
  assert.equal(denied.status, 403)
  const rejected = await decideSuggestion(t.app, owner, a, {
    kind: 'reject',
    ref: card.ref,
    reason: 'not_relevant',
  })
  assert.equal(rejected.status, 'saved')
  assert.equal(rejected.items.length, 1)
  const entry = rejected.items[0]
  assert.ok(entry?.decisionId && entry.reason === 'not_relevant')
  assert.equal(await gap(), undefined)
  assert.equal((await taskBoard(t.app, owner, a)).tasks.length, 0)
  await decideSuggestion(t.app, owner, a, { kind: 'undo', decisionId: entry.decisionId })
  assert.equal((await gap())?.ref, card.ref)
  const planned = await decideSuggestion(t.app, owner, a, choice)
  assert.equal(planned.status, 'saved')
  assert.equal(planned.items.length, 1)
  assert.equal((await taskBoard(t.app, owner, a)).tasks.length, 1)
})

await test('one dismissal covers all spellings until undo or a changed reading', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await gapAudit(t)
  const gaps = async () =>
    (await reviewSuggestions(t.app, owner, a)).items.filter((x) => x.statement.code === 'reviewGap')
  const at = Date.now() - 6 * day
  const rows = ['Rosen pflegen', 'pflegen Rosen', 'Rosen Rosen pflegen'].map((phrase, i) => ({
    phrase,
    position: 4,
    url: 'https://rival.example/rosen',
    stats: { volume: 80 - i },
  }))
  const reject = async (count: number) => {
    const cards = await gaps()
    assert.equal(cards.length, 1)
    const card = cards[0]!
    assert.equal(card.evidence.length, count)
    // Opening the tab again reuses what the server computed for the same finding.
    const stored = async () => {
      const { rows } = await t.admin.query<{ context: { proof?: string } | null }>(
        "SELECT context FROM data.suggestion_review WHERE workspace_id=$1 AND ref=$2 AND state='open'",
        [a, card.ref],
      )
      return rows
    }
    const first = await stored()
    assert.ok(first[0]?.context?.proof)
    await gaps()
    assert.deepEqual(await stored(), first)
    const saved = await decideSuggestion(t.app, owner, a, {
      kind: 'reject',
      ref: card.ref,
      reason: 'wrong_finding',
    })
    assert.equal(saved.items.length, 1)
    const decisionId = saved.items[0]?.decisionId
    assert.ok(decisionId)
    assert.deepEqual(await gaps(), [])
    return decisionId
  }
  for (const count of [2, 3]) {
    await report(t, at + count * day, rows.slice(0, count))
    const decisionId = await reject(count)
    await decideSuggestion(t.app, owner, a, { kind: 'undo', decisionId })
    assert.equal((await gaps()).length, 1)
  }
  await reject(3)
  await report(t, at + 4 * day, rows)
  assert.deepEqual(await gaps(), [])
  rows[1]!.position = 3
  await report(t, at + 5 * day, rows)
  const changed = await gaps()
  assert.equal(changed.length, 1)
  assert.equal(changed[0]?.evidence.length, 1)
  assert.deepEqual(changed[0]?.statement, { code: 'reviewGap', term: 'pflegen Rosen', volume: 79 })
})

await test('only rule set 16 supports external failures and repeated response times', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const audit = await gardenAudit(t, { '/': '<title>Beet</title>' })
  for (const rule of ['external_link_broken', 'response_slow', 'response_very_slow']) {
    await t.admin.query(
      'UPDATE data.audit_page SET issues=ARRAY[$3::text] WHERE workspace_id=$1 AND audit_id=$2',
      [a, audit, rule],
    )
    for (const version of [15, 16]) {
      await t.admin.query(
        "UPDATE data.audit SET rule_version=$3, stats=jsonb_set(stats,'{rules}',$4) WHERE workspace_id=$1 AND id=$2",
        [a, audit, version, { [rule]: 1 }],
      )
      const list = await reviewSuggestions(t.app, owner, a)
      assert.deepEqual(
        list.items.map((item) => item.statement),
        version === 15 ? [] : [{ code: 'reviewIssue', rule, pages: 1 }],
      )
      if (version === 15) assert.equal(list.needsAudit, true)
    }
  }
})

await test('only supported rules take the five places and large pages come first across templates', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const paths = Array.from(
    { length: 7 },
    (_, i) =>
      (i % 2 ? '/de' : '/en') +
      ['/form', '/form/rot', '/form/rot/kalt', '/beet'][Math.floor(i / 2)] +
      '/item',
  )
  const audit = await gardenAudit(t, {
    '/': paths.map((path) => '<a href="' + path + '">Seite</a>').join(''),
    ...Object.fromEntries(paths.map((path) => [path, '<h1>Beet</h1>'])),
  })
  const blocked = [
    'heading_missing',
    'heading_multiple',
    'heading_duplicate',
    'noindex',
    'content_duplicate',
  ]
  await t.admin.query(
    `UPDATE data.audit_page SET issues=CASE WHEN ordinal=0 THEN ARRAY['language_missing']
        ELSE $3::text[]||ARRAY['html_large'] END,
      facts=jsonb_set(facts,'{technical,bytes}',to_jsonb(501000+ordinal))
     WHERE workspace_id=$1 AND audit_id=$2`,
    [a, audit, blocked],
  )
  const version = async (v: number) => {
    const rules = Object.fromEntries([...blocked, 'html_large'].map((rule) => [rule, 7]))
    await t.admin.query(
      "UPDATE data.audit SET rule_version=$3, stats=jsonb_set(stats,'{rules}',$4) WHERE workspace_id=$1 AND id=$2",
      [a, audit, v, { ...rules, language_missing: 1 }],
    )
    return reviewSuggestions(t.app, owner, a)
  }
  const old = await version(13)
  assert.equal(old.needsAudit, true)
  assert.equal(
    old.items.some(({ statement }) => statement.code === 'reviewIssue'),
    false,
  )
  const last = await version(15)
  assert.equal(last.needsAudit, true)
  const issues = last.items.flatMap(({ statement: s }) => (s.code === 'reviewIssue' ? [s.rule] : []))
  assert.deepEqual(issues, ['html_large', 'language_missing'])
  const card = last.items.find(({ statement: s }) => s.code === 'reviewIssue' && s.rule === 'html_large')
  assert.ok(card)
  assert.deepEqual(card.statement, { code: 'reviewIssue', rule: 'html_large', pages: 7 })
  const ordered = await t.admin.query<{ path: string }>(
    `SELECT u.path FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=$1 AND u.id=p.url_id
     WHERE p.workspace_id=$1 AND p.audit_id=$2 ORDER BY p.ordinal DESC LIMIT 5`,
    [a, audit],
  )
  assert.deepEqual(
    card.pages,
    ordered.rows.map(({ path }) => path),
  )
  const result = await decideSuggestion(t.app, owner, a, { kind: 'plan', refs: [card.ref] })
  assert.equal(result.status, 'saved')
  assert.equal(result.items[0]?.pageCount, 7)
})

await test('133 matching descriptions including the homepage make one task, ignoring its index alias', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const audit = await gardenAudit(t, {
    '/': '<title>Beet</title><meta name="description" content="Beetpflege">',
  })
  await t.admin.query(
    `UPDATE data.audit_page SET issues=ARRAY['description_duplicate']
     WHERE workspace_id=$1 AND audit_id=$2`,
    [a, audit],
  )
  await t.admin.query(
    `WITH added AS (
       INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,1,CASE WHEN n=133 THEN '/index.html' ELSE '/beet-'||n END FROM generate_series(1,133) n
       RETURNING id,path
     ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
       SELECT $1,$2,id,row_number() OVER (ORDER BY path),200,
         (SELECT facts FROM data.audit_page WHERE workspace_id=$1 AND audit_id=$2 AND ordinal=0),
         ARRAY['description_duplicate'],0,0 FROM added`,
    [a, audit],
  )
  await t.admin.query(
    `UPDATE data.audit SET stats=jsonb_set(stats,'{rules}','{"description_duplicate":134}')
     WHERE workspace_id=$1 AND id=$2`,
    [a, audit],
  )
  const list = await reviewSuggestions(t.app, owner, a)
  assert.equal(list.items.length, 1)
  const [card] = list.items
  assert.ok(card)
  assert.deepEqual(card.statement, { code: 'reviewIssue', rule: 'description_duplicate', pages: 133 })
  const saved = await decideSuggestion(t.app, owner, a, { kind: 'plan', refs: [card.ref] })
  assert.equal(saved.status, 'saved')
  assert.equal(saved.items[0]?.pageCount, 133)
  assert.equal((await taskBoard(t.app, owner, a)).tasks.length, 1)
  const bound = await t.admin.query(
    'SELECT 1 FROM data.suggestion_review WHERE workspace_id=$1 AND package_id=$2',
    [a, saved.items[0]?.packageId],
  )
  assert.equal(bound.rowCount, 133)
  assert.deepEqual((await reviewSuggestions(t.app, owner, a)).items, [])
})

await test('duplicate text crosses folders while identical clipped prefixes stay separate', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const prefix = 'Rosen und Beete '.repeat(12)
  const entries = ['de', 'en', 'fr', 'blau', 'gelb'].flatMap((folder, i) => {
    const text = prefix + (i < 3 ? 'Beete pflegen' : folder)
    const lang = i < 3 ? folder : 'de'
    const html = `<html lang="${lang}"><head><meta name="description" content="${text}"></head></html>`
    return ['a', 'b'].map((name) => [`/${folder}/${name}`, html] as const)
  })
  const audit = await gardenAudit(t, {
    '/': entries.map(([path]) => `<a href="${path}">Beet</a>`).join(''),
    ...Object.fromEntries(entries),
  })
  await t.admin.query(
    `UPDATE data.audit SET stats=jsonb_set(stats,'{rules}','{"description_duplicate":10}')
     WHERE workspace_id=$1 AND id=$2`,
    [a, audit],
  )
  const { items } = await reviewSuggestions(t.app, owner, a)
  assert.deepEqual(
    items.map(({ statement: s }) => s.code === 'reviewIssue' && s.pages).sort(),
    [2, 2, 6],
  )
  const choice = { kind: 'plan' as const, refs: items.map((item) => item.ref) }
  await assert.rejects(decideSuggestion(t.app, t.fixture.other, a, choice), { code: 'not_found' })
  assert.deepEqual(await decideSuggestion(t.app, owner, t.fixture.b, choice), {
    status: 'current',
    items: [],
  })
  for (const folder of ['blau', 'gelb']) {
    const pair = items.find(({ pages }) => pages.includes('/' + folder + '/a'))
    assert.deepEqual(pair?.pages.toSorted(), ['/' + folder + '/a', '/' + folder + '/b'])
  }
  const saved = await decideSuggestion(t.app, owner, a, choice)
  assert.deepEqual(saved.items.map((row) => row.pageCount).sort(), [2, 2, 6])
})

// A crawl whose pages link to these targets. More found than listed: the audit stored only some.
async function linkedAudit(
  t: TestSystem,
  rule: string,
  pages: { path: string; targets: string[]; found: number }[],
) {
  const { a } = t.fixture
  const paths = pages.map(({ path }) => path)
  const audit = await gardenAudit(t, {
    '/': paths.map((path) => `<a href="${path}">Beet</a>`).join(''),
    ...Object.fromEntries(paths.map((path) => [path, '<title>Beet</title>'])),
  })
  for (const { path, targets, found } of pages) {
    const facts = {
      links: { redirected: found },
      external: {
        links: found,
        checked: found,
        broken: found,
        proof: targets.map((target) => ({
          url: 'https://other.example' + target,
          state: 'broken',
          status: 404,
        })),
      },
    }
    await t.admin.query(
      `WITH changed AS (
         UPDATE data.audit_page p SET issues=ARRAY[$4::text],facts=p.facts||$5::jsonb
         FROM data.url_ref u WHERE p.workspace_id=$1 AND p.audit_id=$2
           AND u.workspace_id=$1 AND p.url_id=u.id AND u.path=$3 RETURNING p.ordinal
       ) INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount,requested,extra)
         SELECT $1,$2,ordinal,0,'content',$6,$7,$8 FROM changed`,
      [
        a,
        audit,
        path,
        rule,
        facts,
        targets.length,
        targets[0],
        targets[1] ? JSON.stringify([{ requested: targets[1], flags: 0, anchor: null }]) : null,
      ],
    )
  }
  await t.admin.query(
    "UPDATE data.audit SET stats=jsonb_set(stats,'{rules}',$3) WHERE workspace_id=$1 AND id=$2",
    [a, audit, { [rule]: paths.length }],
  )
}

for (const rule of ['link_redirect', 'external_link_broken']) {
  await test(`${rule} includes every source and groups pages with the same destinations`, async () => {
    await using t = await setup()
    const { a, owner } = t.fixture
    const paths = ['/eins', '/zwei', '/drei', '/vier', '/fuenf', '/sechs', '/sieben', '/acht']
    const pages = paths.map((path, i) => {
      const targets = i >= 4 ? ['/alt', '/mehr'] : [i < 2 ? '/alt' : '/alt-' + i]
      // The last two pages have more targets than the audit stored.
      return { path, targets, found: i > 5 ? 9 : targets.length }
    })
    await linkedAudit(t, rule, pages)
    const { items } = await reviewSuggestions(t.app, owner, a)
    assert.equal(items.length, 5)
    assert.deepEqual(items.flatMap((item) => item.pages).sort(), paths.toSorted())
    const groups = items.map((item) => item.pages.toSorted()).filter((pages) => pages.length > 1)
    assert.deepEqual(groups.sort(), [
      ['/acht', '/sieben'],
      ['/eins', '/zwei'],
      ['/fuenf', '/sechs'],
    ])
    const saved = await decideSuggestion(t.app, owner, a, {
      kind: 'plan',
      refs: items.map((item) => item.ref),
    })
    assert.equal(saved.status, 'saved')
    assert.deepEqual(saved.items.map((row) => row.pageCount ?? 1).sort(), [1, 1, 2, 2, 2])
    assert.deepEqual((await reviewSuggestions(t.app, owner, a)).items, [])
  })

  await test(`${rule} shows pages found after the group with open targets was declined`, async () => {
    await using t = await setup()
    const { a, owner } = t.fixture
    const open = (path: string) => ({ path, targets: ['/alt'], found: 9 })
    await linkedAudit(t, rule, ['/eins', '/zwei'].map(open))
    const [group] = (await reviewSuggestions(t.app, owner, a)).items
    assert.deepEqual(group?.pages.toSorted(), ['/eins', '/zwei'])
    await decideSuggestion(t.app, owner, a, { kind: 'reject', ref: group.ref, reason: 'not_relevant' })
    assert.deepEqual((await reviewSuggestions(t.app, owner, a)).items, [])
    await linkedAudit(t, rule, ['/eins', '/zwei', '/drei'].map(open))
    const { items } = await reviewSuggestions(t.app, owner, a)
    assert.deepEqual(
      items.map((item) => item.pages),
      [['/drei']],
    )
  })
}

async function task(t: TestSystem, at: number) {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.work_package(workspace_id,id,creator,fingerprint,created_at)
     VALUES($1,$2,$3,repeat(replace($2::uuid::text,'-',''),2),$4)`,
    [t.fixture.a, id, t.fixture.owner.subject, at],
  )
  return id
}

async function taskDecision(t: TestSystem, id: string) {
  const { rows } = await t.admin.query<{ decision: string | null }>(
    'SELECT decision FROM data.work_package WHERE workspace_id=$1 AND id=$2',
    [t.fixture.a, id],
  )
  assert.ok(rows[0])
  return rows[0].decision
}

async function currentEpoch(t: TestSystem) {
  await t.admin.query(
    "SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',policy,false) FROM app.installation",
    [t.epoch],
  )
}

await test('invalid tasks do not displace a verified second-page opportunity', async () => {
  await using t = await setup()
  const { a } = t.fixture
  const path = '/keyword-datenbank'
  const keyword = 'keyword datenbanken'
  const url = origin + path
  const now = Date.now()
  const checkedAt = now - day
  await gardenAudit(t, { '/': '<a href="' + path + '">Liste</a>', [path]: '<h1>Keyword-Datenbank</h1>' })
  const pair = { name: keyword, page: url, clicks: 0, impressions: 120, position: 14, previous: null }
  const search = { ...searchReport, partial: true, totals: 'direct' as const, queryPages: [pair] }
  await searchSource(t, search)
  await currentEpoch(t)
  const context: Context = {
    now,
    domain: 'garten.example',
    area: '',
    search,
    business: [],
    rivals: new Set(),
    pages: new Map([
      [path, { path, topic: 'keyword datenbank', status: 200, merge: false, blocked: false }],
    ]),
  }
  const readings = ['anderes thema', keyword, keyword].map((word) =>
    DataSnapshot.parse({
      source: 'market',
      keyword: word,
      signal: 'pageTwo',
      url,
      volume: 90,
      position: 14,
    }),
  )
  for (const [i, finding] of readings.entries()) {
    const id = await task(t, checkedAt + i)
    await t.admin.query(
      `INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,snapshot)
       VALUES($1,$2,'market',true,$3,data.expiry($3),'baseline',$4)`,
      [a, id, checkedAt, finding],
    )
  }
  const review = async () =>
    (
      await t.admin.query<{ reason: string | null }>(
        `SELECT r.reason FROM data.action_reviews($1,billing.now_ms()) r
     JOIN data.work_package p ON p.workspace_id=$1 AND p.id=r.task ORDER BY p.created_at`,
        [a],
      )
    ).rows.map((row) => row.reason)
  assert.deepEqual(await review(), ['topic', null, 'duplicate'])
  assert.ok('key' in (await assess(readings[1]!, checkedAt, context)))
  pair.position = 10
  await t.admin.query('UPDATE data.measurement_source SET snapshot=$2 WHERE workspace_id=$1', [
    a,
    search,
  ])
  assert.deepEqual(await review(), ['topic', 'no_clicks', 'no_clicks'])
  assert.deepEqual(await assess(readings[1]!, checkedAt, context), { reason: 'no_clicks' })
})

await test('an older full audit survives a capped sample and settles a missing duplicate baseline', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const original = await gardenAudit(t, { '/': '<h1>Start</h1>' })
  const whole = await gardenAudit(t)
  const subset = await gardenAudit(t, { '/': '<h1>Start</h1>' })
  const at = Date.now() - 12 * day
  await t.admin.query(
    `UPDATE data.audit SET checked_at=CASE WHEN id=$2 THEN $4::bigint ELSE $4::bigint-1 END
     WHERE workspace_id=$1 AND id IN ($2,$3)`,
    [a, whole, original, at],
  )
  await t.admin.query('UPDATE data.audit SET page_limit=pages_checked WHERE workspace_id=$1 AND id=$2', [
    a,
    subset,
  ])
  const basis = await moduleQuery('content', t.app, owner, a, AuditId.nullable(), content.basis)
  assert.equal(basis, whole)
  const id = await task(t, at - 1)
  await t.admin.query(
    `INSERT INTO data.evidence(workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,position)
     SELECT $1,$2,$3,$4,data.expiry($4),true,'baseline',
       jsonb_build_object('rule','heading_duplicate','count',1,'urlId',u.id,'fromUrlId',v.id),0
     FROM data.url_ref u JOIN data.url_ref v ON v.workspace_id=u.workspace_id AND v.host=0 AND v.path='/'
     WHERE u.workspace_id=$1 AND u.host=0 AND u.path='/rosen-pflege'`,
    [a, id, original, at - 1],
  )
  const decision = async (audit: string) => {
    await t.admin.query('SELECT data.review_actions($1,$2)', [a, audit])
    return taskDecision(t, id)
  }
  assert.equal(await decision(subset), null)
  assert.equal(await decision(whole), 'declined')
})

await test('direct totals can settle a task only with its previous readings and live binding', async () => {
  await using t = await setup()
  const { a } = t.fixture
  const at = Date.now() - day
  await searchSource(t)
  await currentEpoch(t)
  const id = await task(t, at)
  await t.admin.query(
    `INSERT INTO data.search_evidence(workspace_id,package_id,baseline,checked_at,expires_at,binding,snapshot)
     SELECT $1,$2,true,$3,data.expiry($3),data.search_binding(m),
       jsonb_build_object('criterion','clicks','url',$4::text,'period',m.snapshot#>'{previous,period}')
     FROM data.measurement_source m WHERE m.workspace_id=$1 AND m.feature='googleSearch'`,
    [a, id, at, origin + '/rosen-sorten'],
  )
  const fetchedAt = Date.now() - 10_000
  const update = async (limited: string[]) => {
    await t.admin.query(
      `UPDATE data.measurement_source SET fetched_at=$2,snapshot=$3 WHERE workspace_id=$1 AND feature='googleSearch'`,
      [a, fetchedAt - limited.length, { ...searchReport, partial: true, totals: 'direct', limited }],
    )
    return taskDecision(t, id)
  }
  assert.equal(await update(['previous']), null)
  assert.equal(await update([]), 'declined')
})

await test('the update reviews a site once and leaves ongoing work without a new step', async () => {
  await using t = await setup()
  const { a } = t.fixture
  const at = Date.now() - 40 * day
  const add = async () => {
    const id = await task(t, at)
    await t.admin.query(
      `INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,snapshot)
       VALUES($1,$2,'market',true,$3,data.expiry($3),'baseline','{"source":"market","keyword":"erde sieben"}')`,
      [a, id, at],
    )
    return id
  }
  const first = await add()
  const active = await add()
  await t.admin.query("UPDATE data.work_package SET priority='high' WHERE workspace_id=$1 AND id=$2", [
    a,
    active,
  ])
  await t.admin.query('UPDATE app.workspace SET actions_reviewed=false WHERE id=$1', [a])
  const worker = await t.worker()
  try {
    await worker.process(agents.reviewActions)
    await add()
    await worker.process(agents.reviewActions)
  } finally {
    await worker.close()
  }
  const { rows } = await t.admin.query(
    `SELECT p.id,p.decision FROM data.work_package p JOIN data.task_step s ON s.workspace_id=p.workspace_id
     AND s.package_id=p.id AND s.actor='source:recheck' WHERE p.workspace_id=$1`,
    [a],
  )
  assert.deepEqual(rows, [{ id: first, decision: 'declined' }])
})

const reasons = (t: TestSystem) =>
  t.admin.query<{ source: string; result: string; n: number }>(
    `SELECT e.source,s.result,count(*)::int AS n FROM data.task_step s
     JOIN data.data_evidence e ON e.workspace_id=s.workspace_id AND e.package_id=s.package_id AND e.baseline
     WHERE s.workspace_id=$1 AND s.actor='source:recheck' GROUP BY 1,2 ORDER BY 1,2`,
    [t.fixture.a],
  )

await test('a new report reviews 200 open tasks against 5,000 pages in one pass', async (ctx) => {
  await using t = await setup()
  await largeSite(t)
  const observed = Date.now() - 2 * day
  await openTasks(t, observed)
  const elapsed = await timed(() => report(t, Date.now(), []))
  ctx.diagnostic(`review: ${elapsed.toFixed(0)} ms`)
  assert.deepEqual((await reasons(t)).rows, [
    { source: 'gap', result: 'new_report', n: 50 },
    { source: 'link', result: 'page_changed', n: 10 },
    { source: 'market', result: 'topic', n: 10 },
    // All suspicious links belong to one task.
    { source: 'spam', result: 'duplicate', n: 49 },
  ])
  assert.ok(elapsed < 5000, `the review took ${elapsed.toFixed(0)} ms`)
})

await test('an import of 10,000 domain entries looks only at those behind an open task', async (ctx) => {
  await using t = await setup()
  const observed = Date.now() - 2 * day
  await openTasks(t, observed)
  const { rows } = await t.admin.query<{ profile_id: string; id: string }>(
    'SELECT profile_id,id FROM data.domain_observation WHERE workspace_id=$1',
    [t.fixture.a],
  )
  const [origin] = rows
  assert.ok(origin)
  await t.admin.query(
    `INSERT INTO data.domain_entity(profile_id,kind,market_key,scope,key,first_seen,last_seen,seen_count,
       last_observation_id,state,value)
     SELECT $1,'referrer','global','','spam'||n||'.example',$3,$3,1,$2,'current','{"links":20,"spam":90}'
     FROM generate_series(1,10000) n`,
    [origin.profile_id, origin.id, iso(Date.now())],
  )
  const change = (links: string) =>
    timed(() =>
      t.admin.query('UPDATE data.domain_entity SET value=value||$2::jsonb WHERE profile_id=$1', [
        origin.profile_id,
        links,
      ]),
    )
  const same = await change('{"links":30}')
  const done = () =>
    t.admin.query(
      `SELECT count(*)::int AS n FROM data.work_package WHERE workspace_id=$1 AND decided_by='source:recheck'`,
      [t.fixture.a],
    )
  assert.deepEqual((await done()).rows, [{ n: 0 }])
  const fewer = await change('{"links":5}')
  ctx.diagnostic(`unchanged: ${same.toFixed(0)} ms, retired: ${fewer.toFixed(0)} ms`)
  assert.deepEqual((await done()).rows, [{ n: 50 }])
  assert.ok(same < 2000 && fewer < 4000, `the import took ${same.toFixed(0)} and ${fewer.toFixed(0)} ms`)
})
