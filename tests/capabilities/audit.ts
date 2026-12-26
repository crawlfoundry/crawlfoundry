import assert from 'node:assert/strict'
import { sample } from '@crawlfoundry/contracts/agent/audit-api'
import { SaveException } from '@crawlfoundry/contracts/audit-preferences'
import { ruleVersion } from '@crawlfoundry/contracts/evidence'
import {
  cancelAudit,
  changeAuditPreferences,
  saveAuditExceptions,
  startSiteCrawl,
} from '@crawlfoundry/core'
import type { PlainTexts, Prepared } from './prepared.ts'

// Two finished runs, a waiting one, a profile and an exception. A start with a known
// request answers with its run, so the examples need no crawler.
const domain = 'garten.auditfixture'
const tables = [
  'jobs.operation',
  'data.audit',
  'data.url_ref',
  'data.audit_page',
  'data.audit_exception',
]
const facts = {
  ...{ noindex: false, canonicals: 1, headings: 1, descriptions: 1 },
  ...{ language: true, missingAlt: 0, internalLinks: 0 },
}
const [day, runs] = [86400000, [sample.before, sample.audit]]

const [rules, advice] = ['the rules of this product', 'advice of this product']
const ruleTexts = (path: string) =>
  Object.fromEntries(['title', 'what', 'why', 'fix'].map((name) => [path + name, rules]))
const page = {
  ...{ 'sections.findings.items.title': rules, 'sections.findings.items.fix': rules },
  'sections.behavior.advice': advice,
}
export const plainTexts: PlainTexts = {
  'audit.overview': {
    ...{ 'better.title': rules, 'worse.title': rules, 'fixFirst.title': rules, 'fixFirst.fix': rules },
  },
  'audit.performance': { 'performance.lab.browser': 'the browser of this installation' },
  'audit.findings': { 'items.title': rules },
  'audit.finding_pages': ruleTexts('rule.'),
  'audit.rules': ruleTexts('items.'),
  'audit.rule': ruleTexts(''),
  'audit.page': page,
  'audit.page_by_id': page,
  'audit.page_resources': page,
  'audit.page_history': page,
}

export async function prepare({ admin, app, owner, site }: Prepared) {
  assert.equal(owner.kind, 'session')
  const {
    rows: [before],
  } = await admin.query<{ domain: string }>('SELECT domain FROM app.workspace WHERE id=$1', [site])
  // Other areas may have stored data by now, and then the domain is protected.
  const rename = async (name: string | undefined) => {
    await admin.query('ALTER TABLE app.workspace DISABLE TRIGGER USER')
    await admin.query('UPDATE app.workspace SET domain=$2,offline=true WHERE id=$1', [site, name])
    await admin.query('ALTER TABLE app.workspace ENABLE TRIGGER USER')
  }
  await rename(domain)
  await admin.query(
    `INSERT INTO app.service_check(name,ready,seen) VALUES('site_crawl',true,floor(extract(epoch FROM clock_timestamp())*1000))
     ON CONFLICT(name) DO UPDATE SET ready=true,seen=EXCLUDED.seen`,
  )
  for (const [request, plan] of [
    [sample.run, { pageLimit: 25, rendering: 'auto' }],
    [sample.recheck, { pageLimit: 1, crawl: 'list', urls: ['/'] }],
  ] as const) {
    const { operationId } = await startSiteCrawl(app, owner, site, request, plan as never)
    await cancelAudit(app, owner, site, operationId, { confirmed: true })
  }
  await rename(before?.domain)

  for (const name of tables) await admin.query(`ALTER TABLE ${name} DISABLE TRIGGER USER`)
  const operation = (id: string, status: string, result: string, number: number) =>
    admin.query(
      `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,result_id,price_version,access_revision,number)
       SELECT $1,organization_id,id,customer_id,$3,'{"mode":"http","pageLimit":25}',$4,$5,$6,1,'stamp',$7 FROM app.workspace WHERE id=$2`,
      [id, site, owner.subject, Date.now(), status, result, number],
    )
  await operation(sample.run, 'queued', crypto.randomUUID(), 803)
  const pages = [
    [sample.page, '/werkzeug', 'Werkzeug für den Garten'],
    [sample.other, '/werkzeug/spaten', null],
  ] as const
  for (const [id, path] of pages)
    await admin.query(
      'INSERT INTO data.url_ref(workspace_id,id,normalization,path) VALUES($1,$2,1,$3)',
      [...[site, id, path]],
    )
  for (const [index, audit] of runs.entries()) {
    const job = crypto.randomUUID()
    await operation(job, 'completed', audit, 801 + index)
    await admin.query(
      `INSERT INTO data.audit(id,workspace_id,operation_id,checked_at,domain,revision,page_limit,pages_checked,finding_count,coverage,source,next_action,number,rule_version,normalization)
       SELECT $1,id,$2,$4,domain,revision+1,25,2,1,'complete','http','review_findings',$5,$6,1 FROM app.workspace WHERE id=$3`,
      [audit, job, site, Date.now() - (3 - index) * day, 801 + index, ruleVersion],
    )
    await admin.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [site])
    for (const [ordinal, [id, , title]] of pages.entries())
      await admin.query(
        `INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
         VALUES($1,$2,$3,$4,200,$5,$6,0,0)`,
        [
          ...[site, audit, id, ordinal],
          JSON.stringify({ ...facts, title, titles: title ? 1 : 0 }),
          title ? [] : ['title_missing'],
        ],
      )
  }
  const entry = SaveException.parse({ rule: 'title_missing', scope: 'site', reason: 'Kommt später.' })
  const { ids } = await saveAuditExceptions(app, owner, site, { exceptions: [entry] })
  await admin.query('UPDATE data.audit_exception SET id=$2 WHERE id=$1', [ids[0], sample.exception])
  for (const name of tables) await admin.query(`ALTER TABLE ${name} ENABLE TRIGGER USER`)
  await changeAuditPreferences(app, owner, site, (saved) => ({
    ...saved,
    profiles: [{ name: sample.profile, pageLimit: 100 }],
  }))
}
