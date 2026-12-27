import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sample } from '@crawlfoundry/contracts/agent/content-api'
import { BriefId } from '@crawlfoundry/contracts/agent/content'
import { createBrief, trashService } from '@crawlfoundry/core'
import type { PlainTexts, Prepared } from './prepared.ts'

const shipped = 'the SEO reference, which is part of the release'
export const plainTexts: PlainTexts = {
  'content.check': { 'rules.topic': shipped, 'rules.statement': shipped },
}

// A finished crawl. Two pages have something to improve and names the examples use, the
// others fill a usual answer.
export async function prepare({ admin, app, owner, site }: Prepared) {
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
