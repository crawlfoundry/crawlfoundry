import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sample } from '@crawlfoundry/contracts/agent/content-api'
import { BriefId } from '@crawlfoundry/contracts/agent/content'
import { createBrief, trashService } from '@crawlfoundry/core'
import type { PlainTexts, Prepared } from './prepared.ts'

const shipped = 'the SEO reference, which is part of the release'
export const plainTexts: PlainTexts = {
  'content.comparison_start': { 'approval.url': 'server link', reason: 'purchase reason' },
  'content.comparison_retry': { 'approval.url': 'server link', reason: 'purchase reason' },
  'content.comparison_page': { 'approval.url': 'server link', reason: 'purchase reason' },
  'content.check': { 'rules.topic': shipped, 'rules.statement': shipped },
}

export const comparisonId = 'a0000000-0000-4000-8000-00000000c396'

export async function comparisonRows(
  { admin, owner, site }: Pick<Prepared, 'admin' | 'owner' | 'site'>,
  count = 1,
) {
  assert.equal(owner.kind, 'session')
  const now = Date.now()
  const own = { url: 'https://garten.example/haus', title: 'Gartenhaus', place: null, how: 'chosen' }
  const result = {
    version: 1,
    asOf: now,
    own,
    intent: { kind: 'mixed', counts: { offer: 2, guide: 0, home: 0, other: 0 } },
    answers: [],
    sources: [
      {
        id: 's1',
        role: 'result',
        host: 'shop.example',
        url: 'https://shop.example/haus',
        title: 'Angebot',
        place: 1,
        provider: null,
        kind: 'offer',
        state: 'ready',
        reason: null,
        whole: true,
        at: now,
      },
      // A question that does not name the search needs a second site that answers it.
      {
        id: 's2',
        role: 'result',
        host: 'holz.example',
        url: 'https://holz.example/preise',
        title: 'Preise',
        place: 2,
        provider: null,
        kind: 'offer',
        state: 'ready',
        reason: null,
        whole: true,
        at: now,
      },
    ],
    topics: [
      {
        id: 'price',
        question: 'Was kostet das Haus?',
        type: 'price',
        cells: [
          {
            source: 's1',
            level: 'answered',
            quote: { source: 's1', start: 0, end: 7, text: '25 Euro' },
          },
          {
            source: 's2',
            level: 'answered',
            quote: { source: 's2', start: 0, end: 7, text: '28 Euro' },
          },
        ],
      },
    ],
    drafts: [{ topic: 'price', parts: [{ gap: 'amount', label: 'dein Preis' }] }],
  }
  await admin.query(
    `INSERT INTO data.content_comparison(workspace_id,organization_id,customer_id,id,number,request,
       created_by,actor,stamp,buyer_hash,epoch,generation,started_at,phrase,phrase_key,market,language,
       device,assistants,own,state,method,result,entries,created_at,finished_at,expires_at)
     SELECT w.id,w.organization_id,w.customer_id,CASE WHEN n=1 THEN $2::uuid ELSE gen_random_uuid() END,
       app.next_number(w.id,'comparison'),gen_random_uuid(),$3,$3,'stamp','private-buyer',i.epoch,
       gen_random_uuid(),$4,'=SUM(A1)','gartenhaus','DE','de','desktop','[]',$5,'partial','words',
       $6,'{"amount":"30 Euro"}',$4,$4,$4::bigint+3600000
     FROM app.workspace w CROSS JOIN app.installation i CROSS JOIN generate_series(1,$7) n
     WHERE w.id=$1`,
    [site, comparisonId, owner.subject, now, own, result, count],
  )
}

// A finished crawl. Two pages have something to improve and names the examples use, the
// others fill a usual answer.
export async function prepare({ admin, app, owner, site }: Prepared) {
  await comparisonRows({ admin, owner, site })
  const [operation, audit] = [randomUUID(), randomUUID()]
  assert.equal(owner.kind, 'session')
  const tables = ['jobs.operation', 'data.audit', 'data.url_ref', 'data.audit_page']
  for (const name of tables) await admin.query(`ALTER TABLE ${name} DISABLE TRIGGER USER`)
  await admin.query(
    `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,result_id,price_version,access_revision,number)
     SELECT $1,organization_id,id,customer_id,$4,'{}',1,'completed',$2,1,'stamp',900 FROM app.workspace WHERE id=$3`,
    [operation, audit, site, owner.subject],
  )
  await admin.query(
    `INSERT INTO data.audit(id,workspace_id,operation_id,checked_at,domain,revision,page_limit,pages_checked,finding_count,coverage,source,next_action,number)
     SELECT $1,id,$2,$4,domain,revision+1,100,43,82,'complete','http','review_findings',900 FROM app.workspace WHERE id=$3`,
    [audit, operation, site, Date.now()],
  )
  await admin.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [site])
  const pages: [id: string, path: string, title: string, issues: string[]][] = [
    [randomUUID(), '/', 'Gartenbau Beispiel', []],
    [sample.page, '/rosen', 'Rosen richtig pflegen', ['description_missing']],
    [sample.other, '/balkon', 'Balkon mit Rosen gestalten', ['title_missing']],
    ...Array.from({ length: 40 }, (_, n): (typeof pages)[number] => [
      randomUUID(),
      `/ratgeber/stauden-im-halbschatten-pflegen-${n}`,
      `Stauden im Halbschatten pflegen, Teil ${n}: Anleitung für Hobbygärtner`,
      ['description_missing', 'canonical_missing'],
    ]),
  ]
  for (const [ordinal, [id, path, title, issues]] of pages.entries()) {
    await admin.query(
      'INSERT INTO data.url_ref(workspace_id,id,normalization,path) VALUES($1,$2,1,$3)',
      [...[site, id, path]],
    )
    await admin.query(
      `INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
       VALUES($1,$2,$3,$4,200,$5,$6,0,0)`,
      [
        site,
        audit,
        id,
        ordinal,
        JSON.stringify({
          title,
          titles: 1,
          noindex: false,
          canonicals: 1,
          headings: 1,
          content: {
            words: 420,
            sentences: 30,
            paragraphs: 9,
            longestParagraph: 70,
            subheadings: 3,
            lists: 1,
          },
        }),
        issues,
      ],
    )
  }
  // What the crawl read from the text of one page: figures without a source, so it has a next step.
  await admin.query(`UPDATE data.audit_page SET content_score=$3 WHERE audit_id=$1 AND url_id=$2`, [
    audit,
    sample.page,
    JSON.stringify(['0123456789abcdef', 'de', 40, 4, 1, 'rosen pflegen', null, 1]),
  ])
  for (const name of tables) await admin.query(`ALTER TABLE ${name} ENABLE TRIGGER USER`)
  for (const id of [sample.brief, sample.deleted])
    await createBrief(app, owner, site, { keyword: 'rosen pflegen' }, BriefId.parse(id))
  await trashService(app).put(owner, site, { kind: 'content.brief', items: [sample.deleted] })
}
