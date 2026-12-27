import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AnalysisRun, StatementKey } from '@crawlfoundry/contracts/website-knowledge'
import { startAudit } from '@crawlfoundry/core'
import {
  analysisService,
  analysisStatus,
  listStatements,
  processKnowledge,
  readKnowledgePages,
} from '@crawlfoundry/core/website-knowledge'
import { processAudit } from '@crawlfoundry/core/worker'
import { work, type Database, type Principal } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { standard } from '../setup.ts'
import { briefSystem } from './company-brief-fixture.ts'

type System = { app: Database; worker: Database; admin: Client; owner: Principal; a: WorkspaceId }
type Item = { page: number; area: string; text: string; quote: string }
export const key = ({ id, version, field }: StatementKey) => ({ id, version, field })

// A checked website whose pages the test writes itself, and a model that repeats their first line.
export async function analysing({ app, worker, admin, owner, a }: System) {
  const { options, play, sent, key: secret } = await briefSystem({ app, worker, admin, owner })
  const { operationId } = await startAudit(app, owner, a, randomUUID(), standard)
  await processAudit(worker, sampleSource, operationId)
  await admin.query("UPDATE app.workspace SET origin='https://garten.auditfixture' WHERE id=$1", [a])
  const html = new Map<string, string>()
  // The most important page first. A page can carry other facts, a query is a page of its own.
  async function pages(
    list: string[],
    change: Record<string, { status?: number; facts?: object }> = {},
  ) {
    await work.markSiteCrawl(worker, true)
    for (const path of list) if (!html.has(path)) html.set(path, `<p>Satz von ${path}.</p>`)
    await admin.query('DELETE FROM data.audit_page WHERE workspace_id=$1', [a])
    await admin.query(
      `INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,(SELECT max(normalization) FROM data.url_ref WHERE workspace_id=$1),p FROM unnest($2::text[]) p
       WHERE NOT EXISTS(SELECT FROM data.url_ref u WHERE u.workspace_id=$1 AND u.path=p)`,
      [a, list],
    )
    await admin.query(
      `INSERT INTO data.audit_page(workspace_id,audit_id,ordinal,url_id,status,facts,issues,incoming)
       SELECT $1,(SELECT id FROM data.audit WHERE workspace_id=$1 ORDER BY checked_at DESC LIMIT 1),t.n-1,
         (SELECT id FROM data.url_ref u WHERE u.workspace_id=$1 AND u.path=t.p LIMIT 1),
         coalesce(($3::jsonb->t.p->>'status')::integer,200),coalesce($3::jsonb->t.p->'facts','{}'),'{}',(1000-t.n)::integer
       FROM unnest($2::text[]) WITH ORDINALITY t(p,n)`,
      [a, list, JSON.stringify(change)],
    )
  }
  // What the model got, per call and page.
  const read = (body: string) => {
    const { messages } = JSON.parse(body) as { messages: { content: string }[] }
    const content = messages[1]!.content
    const data = content.slice(content.indexOf('['), content.lastIndexOf(']') + 1)
    return JSON.parse(data) as { page: number; text: string }[]
  }
  const model = {
    cost: 0.001 as number | null,
    items: (texts: { page: number; text: string }[]): Item[] =>
      texts.flatMap(({ page, text }) => {
        const quote = text.split('\n')[0]!
        return quote ? [{ page, area: 'offer', text: quote, quote }] : []
      }),
    content: undefined as string | undefined,
  }
  play.reply = () => {
    const content = model.content ?? JSON.stringify({ items: model.items(read(sent.at(-1)!)) })
    return Promise.resolve(
      JSON.stringify({
        id: 'gen-local',
        choices: [{ message: { content } }],
        ...(model.cost !== null && {
          usage: { prompt_tokens: 32, completion_tokens: 10, cost: model.cost },
        }),
      }),
    )
  }
  const answers = play.reply
  const service = analysisService(app, options.hub)
  const quote = async (person: Principal = owner) => {
    const { offer, status } = await service.preview(person, a, {})
    assert.equal(status, 'ready')
    assert.ok(offer)
    return offer
  }
  const start = async (person: Principal = owner) => {
    const { previewId, maximumCents } = await quote(person)
    const { run } = await service.start(person, a, { previewId, maximumCents, confirmed: true })
    return run ?? assert.fail()
  }
  const status = async (id?: string): Promise<AnalysisRun> =>
    (await analysisStatus(app, owner, a, id ? { id } : {})).run ?? assert.fail()
  const stop = new AbortController()
  const fetched: string[] = []
  const reads = () =>
    readKnowledgePages(
      worker,
      async (job, _, permit) => {
        assert.equal(job.binding?.workspaceId, a)
        assert.equal(job.origin, 'https://garten.auditfixture')
        assert.ok(await permit?.())
        fetched.push(job.path)
        const page = html.get(job.path)
        if (page === undefined) return { ok: false, reason: 'unreachable' }
        return { ok: true, path: job.path, status: 200, redirects: 0, html: page }
      },
      stop.signal,
    )
  const pass = () => processKnowledge(app, options, stop.signal)
  // One group: the server waits while the worker reads.
  async function group(during?: () => Promise<unknown>) {
    let busy = true
    const done = pass().finally(() => (busy = false))
    while (busy) if (!(await reads())) await Promise.all([delay(15), during?.()])
    await done
  }
  // The same beside a server that takes groups on its own.
  async function until(done: (run: AnalysisRun) => boolean) {
    for (let i = 0; i < 400; i++) {
      const now = await status()
      if (done(now)) return now
      const working = pass()
      for (let n = 0; n < 3; n++) if (!(await reads())) await delay(15)
      await working
    }
    return assert.fail('The analysis did not get there')
  }
  async function run(person: Principal = owner) {
    const { id } = await start(person)
    for (let i = 0; i < 12; i++) {
      const now = await status(id)
      if (!['queued', 'running', 'cancelling'].includes(now.state)) return now
      await group()
    }
    return assert.fail('The analysis did not end')
  }
  const list = async (filter: Parameters<typeof listStatements>[3] = {}) =>
    (await listStatements(app, owner, a, { limit: 100, ...filter })).items
  // Lets the lease of the server run out, as after a crash.
  const expire = () =>
    admin.query('UPDATE jobs.knowledge_analysis SET lease_until=1 WHERE lease_until>1')
  return {
    ...{ options, play, answers, sent, secret, html, pages, read, model, service, quote, start },
    ...{ status, stop, fetched, reads, pass, group, until, run, list, expire },
  }
}
