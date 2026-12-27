import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, type SaveDocument } from '@crawlfoundry/contracts/documents'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { countAnswers, storeDocument } from '@crawlfoundry/core'
import type { setup } from '../setup.ts'

type Test = Pick<Awaited<ReturnType<typeof setup>>, 'app' | 'admin' | 'fixture'>
export type Text = { response: string; mentionRank?: number; citations?: string[]; sources?: string[] }
type State = 'waiting' | 'delivered' | 'failed' | 'unresolved'

// Questions, answers and runs as the worker leaves them behind, without asking a provider.
export function visibilityRows(t: Test) {
  const { org, owner } = t.fixture
  const store = async (site: WorkspaceId, title: string, body: SaveDocument['body']) => {
    const id = DocumentId.parse(randomUUID())
    await storeDocument(t.app, owner, site, { id, version: null, maximumCents: 0, title, body })
    return id
  }
  return {
    // Older than every answer, which proves that its text was the one that was asked.
    async question(site: WorkspaceId, text: string, tracked = true) {
      const body = { text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked } as const
      const id = await store(site, text, { kind: 'prompt', ...body })
      await t.admin.query('UPDATE data.document SET created_at=1,updated_at=1 WHERE id=$1', [id])
      return id
    },
    competitor: (site: WorkspaceId, domain: string, brand?: string) =>
      store(site, brand ?? domain, {
        kind: 'competitor',
        domain,
        market: 'DE',
        note: null,
        ...(brand && { brand }),
      }),
    // The purchase and the document share one id. It belongs to a run or to a request of its own, never to both.
    async answer(
      site: WorkspaceId,
      prompt: string,
      provider: VisibilityProvider,
      time: number,
      text: Text,
      run: string | null = null,
      model: string = provider,
    ) {
      const id = DocumentId.parse(randomUUID())
      await t.admin.query(
        `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,plan,actor,authority,provider,profile,
           model,maximum_cents,started_at,sent_at,finished_at)
         VALUES ($1,$2,$3,CASE WHEN $7::uuid IS NULL THEN gen_random_uuid() END,$7,$4,repeat('a',64),$5,repeat('b',64),$8,0,$6,$6,$6)`,
        [id, site, prompt, owner.subject, provider, time, run, model],
      )
      const body = {
        kind: 'answer',
        prompt,
        model,
        observedAt: time,
        citations: [],
        sources: [],
        followUps: [],
        ...text,
      }
      await t.admin.query(
        `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
         VALUES ($1,$2,'answer',$3,$4,$5,$5,repeat('c',64))`,
        [site, id, model, body, time],
      )
      return id
    },
    // By hand, or as the schedule leaves it after it was deleted: without its automation run.
    async run(
      site: WorkspaceId,
      state: 'running' | 'settled',
      time: number,
      source: 'manual' | 'schedule' = 'manual',
    ) {
      const { rows } = await t.admin.query<{ id: string }>(
        `INSERT INTO jobs.visibility_batch(source,organization_id,workspace_id,actor,request,payer,price_version,
           markup,state,budget_micros,maximum_cents,cost_cents,measured_at,finished_at)
         VALUES ($6,$1,$2,$3,gen_random_uuid(),'operator',1,1,$4,0,0,CASE WHEN $4='settled' THEN 0 END,$5,
           CASE WHEN $4='settled' THEN $5::bigint END) RETURNING id`,
        [org, site, owner.subject, state, time, source],
      )
      const id = rows[0]?.id
      if (!id) throw new Error('The run was not stored')
      return id
    },
    // What a run knows about one question at one provider. An answer names the model that was asked.
    ask: (
      run: string,
      prompt: string,
      provider: VisibilityProvider,
      time: number,
      state: State,
      answer: string | null = null,
      reason = 'unavailable',
    ) =>
      t.admin.query(
        `INSERT INTO jobs.visibility_ask(run_id,prompt,provider,model,state,maximum_micros,actual_micros,
           answer_run_id,reason,supplier,touched_at)
         VALUES ($1,$2,$3,coalesce((SELECT r.model FROM data.visibility_run r WHERE r.id=$6),$3),$4,0,$5,$6,$7,$3,$8)`,
        [
          run,
          prompt,
          provider,
          state,
          state === 'unresolved' || state === 'waiting' ? null : 0,
          answer,
          state === 'delivered' || state === 'waiting' ? null : reason,
          time,
        ],
      ),
    count: () => countAnswers(t.app, new AbortController().signal),
  }
}
export type Cell = [prompt: string, provider: VisibilityProvider, text: Text | null]
// A finished run with its answers. Without a text the request failed.
export async function measured(
  rows: ReturnType<typeof visibilityRows>,
  site: WorkspaceId,
  time: number,
  cells: Cell[],
) {
  const run = await rows.run(site, 'settled', time)
  for (const [prompt, provider, text] of cells) {
    const answer = text && (await rows.answer(site, prompt, provider, time, text, run))
    await rows.ask(run, prompt, provider, time, answer ? 'delivered' : 'failed', answer)
  }
  return run
}
