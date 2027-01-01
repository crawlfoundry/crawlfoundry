import { sample } from '@crawlfoundry/contracts/agent/ai-visibility'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { DocumentId, type SaveDocument } from '@crawlfoundry/contracts/documents'
import { changeQuestions, countAnswers, storeDocument, trashService } from '@crawlfoundry/core'
import type { Prepared } from './prepared.ts'

const code = 'the reason as a code of this server, never a sentence'
// Free texts nobody else can write (tests/capabilities/untrusted.test.ts), by capability and path.
export const plainTexts: Record<string, Record<string, string>> = {
  'ai_visibility.runs': { 'items.reason': code },
  'ai_visibility.run': { reason: code },
  'ai_visibility.run_cancel': { reason: code },
  'ai_visibility.check': { reason: code },
  'ai_visibility.check_export': {
    name: 'the file name this server builds',
    url: 'an address this server builds',
  },
}

const day = 86400000
const place = { market: 'DE', language: 'de' } as const

// One finished check of the organization as the worker leaves it behind, and its receipt.
export async function aiCheck(
  { admin, owner, site, org, customer }: Omit<Prepared, 'app'>,
  {
    number,
    state = 'complete',
    simulated = true,
    home = true,
    mentions = false,
  }: { number: number; state?: string; simulated?: boolean; home?: boolean; mentions?: boolean },
) {
  if (owner.kind !== 'session') throw new Error('Owner required')
  const at = Date.now() - day
  const kind = mentions ? 'mentions' : 'prompt'
  const scope = mentions
    ? { topic: 'Rosen', rows: 100 }
    : { question: 'Welche Gärtnerei in Berlin ist gut?', brand: sample.brand }
  const modules = mentions
    ? [{ module: 'storedAnswers', rows: 1 }]
    : [{ module: 'promptAnswers', rows: 2 }]
  // Only prompts belong to a site. Other checks inherit the customer from the order.
  const workspace = home && !mentions ? site : null
  const order = await admin.query<{ id: string }>(
    `INSERT INTO jobs.check_order(organization_id,workspace_id,customer_id,epoch,actor,kind,input,payer,channel,
       scope_key,price_version,eur_per_usd,external_usd,external_cents,maximum_cents,daily_cents,simulated,state,created_at,
       expires_at,accepted_at,settled_at,charged_cents)
     SELECT $1,$2,$3,epoch,$4,$7,'{}','operator','selfhost',repeat('a',64),1,1,1,100,0,
       CASE WHEN NOT $5::boolean THEN 100 END,$5::boolean,'settled',$6::bigint,$6::bigint+60000,$6::bigint,$6::bigint+60000,0
     FROM app.installation RETURNING id`,
    [org, workspace, home ? customer : null, owner.subject, simulated, at, kind],
  )
  const purchase = order.rows[0]?.id
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO data.domain_check(organization_id,workspace_id,number,kind,domain,market_key,scope,actor,state,simulated,
       created_at,finished_at,purchase_id)
     VALUES($1,$2,$3,$9,'garten.example','DE|de',$4,$5,$6::text,$7,$8::bigint,
       CASE WHEN $6::text<>'running' THEN $8::bigint+60000 END,$10) RETURNING id`,
    [
      ...[org, workspace, number, JSON.stringify({ ...scope, modules }), owner.subject],
      ...[state, simulated, at, kind, purchase],
    ],
  )
  const id = rows[0]?.id
  await admin.query('UPDATE jobs.check_order SET check_id=$1 WHERE id=$2 AND organization_id=$3', [
    id,
    purchase,
    org,
  ])
  if (state === 'running') return
  const date = new Date(at).toISOString().slice(0, 10)
  if (mentions) {
    const row = {
      question: 'Welche Rosen?',
      engine: 'google',
      answer: 'Wildrosen',
      volume: 35,
      months: [10, 35],
      monthKeys: ['2026-01', '2026-03'],
      sources: [{ url: 'https://blumen.example/rosen', domain: 'blumen.example' }],
    }
    const stored = { type: 'storedAnswers', total: 1, rows: [row] }
    await admin.query(
      `INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body)
       VALUES($1,'storedAnswers',1,$2,1,1,$3)`,
      [id, date, { kind: 'storedAnswers', domain: 'garten.example', date, stored }],
    )
    return
  }
  const source = { url: 'https://garten.example/rosen', domain: 'garten.example' }
  for (const [page, answer] of [
    {
      ...{ engine: 'chatgpt', model: 'gpt-5', at, sources: [source], searches: [] },
      ...{ answer: 'Oft genannt wird die Gärtnerei Beispiel.', names: [sample.brand, 'Beet & Blatt'] },
    },
    { engine: 'aiOverview', at, answer: null, sources: [], searches: [], names: [] },
  ].entries())
    await admin.query(
      `INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body)
       VALUES($1,'promptAnswers',$2,$3,1,2,$4)`,
      [id, page + 1, date, { kind: 'liveAnswer', domain: 'garten.example', date, answer }],
    )
}
// A bought answer. The purchase and the document share one ID.
export async function bought(
  { admin, owner, site }: Pick<Prepared, 'admin' | 'owner' | 'site'>,
  row: { id: string; prompt: string; provider: string; model: string; at: number; run?: string },
  body: { response: string; mentionRank?: number; citations?: string[]; sources?: string[] },
) {
  if (owner.kind !== 'session') throw new Error('Owner required')
  const { id, prompt, provider, model, at, run = null } = row
  await admin.query(
    `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,plan,actor,authority,provider,profile,model,maximum_cents,
       started_at,sent_at,finished_at)
     VALUES($1,$2,$3,CASE WHEN $7::uuid IS NULL THEN gen_random_uuid() END,$7,$4,repeat('a',64),$5,repeat('b',64),$8,0,$6,$6,$6)`,
    [id, site, prompt, owner.subject, provider, at, run, model],
  )
  await admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
     VALUES($1,$2,'answer',$3,$4,$5,$5,repeat('c',64))`,
    [
      ...[site, id, model],
      {
        ...{ kind: 'answer', prompt, model, observedAt: at },
        ...{ citations: [], sources: [], followUps: [], ...body },
      },
      at,
    ],
  )
}

export async function earlierAnswer(
  { admin, site, org, customer }: Prepared,
  id: string,
  response: string,
  links: string[] = [],
) {
  const local = {
    ...{ provider: 'local', label: 'Local', model: 'local', state: 'completed', response },
    ...{
      citations: links,
      sources: links.slice(1),
      followUps: [],
      brands: [],
      mentioned: false,
      cited: false,
    },
    ...{ maximumCents: 0, chargedCents: 0, actualUsd: null },
  }
  await admin.query(
    `INSERT INTO data.visibility_exploration
     (id,workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,
      providers,maximum_cents,charged_cents,state,results,created_at)
     VALUES ($1,$2,$3,$4,'test',gen_random_uuid(),'Rosen?','Garten','DE','de','[]',0,0,'completed',$5,$6)`,
    [
      id,
      site,
      org,
      customer,
      JSON.stringify([
        local,
        {
          ...local,
          provider: 'google_ai_mode',
          response: 'Withheld',
          citations: ['https://hidden.example/'],
        },
      ]),
      Date.now(),
    ],
  )
}

export const labId = 'a0000000-0000-4000-8000-00000000c341'

// A completed check with pasted text and no dependency on a supplier or worker.
export async function labRows({ admin, owner, site, org, customer }: Prepared, count = 1) {
  if (owner.kind !== 'session') throw new Error('Owner required')
  const question = 'Wann blühen die Wildrosen?'
  const page = 'https://garten.example/rosen'
  const quote = 'Das hängt bei Wildrosen von der Sorte ab.'
  const input = { question: { text: question }, own: { kind: 'text', text: quote }, target: page }
  const sources = {
    root: 'https://garten.example',
    answers: {},
    words: [],
    searches: [],
    readings: [],
    pages: [{ key: page, url: page, own: true }],
    target: page,
  }
  const at = Date.now()
  const ref = { page, from: 0, to: quote.length }
  const result = {
    found: {
      state: 'unmeasured',
      measured: 0,
      found: 0,
      answers: { cited: 0, of: 0 },
      searches: [{ search: 0, state: 'unmeasured', position: null, depth: 0 }],
      next: 'measure',
    },
    fit: [{ search: 0, place: 1, selected: true, state: 'partial' }],
    proof: [
      { ...ref, id: 'p1', version: 'v1', own: true, quote, at, search: 0, rank: 1, selected: true },
    ],
    gaps: [{ kind: 'unclear', search: 0, here: { ...ref, passage: 'p1', text: quote }, there: null }],
    skipped: [],
  }
  await admin.query(
    `INSERT INTO data.answer_lab(workspace_id,organization_id,customer_id,id,number,request,actor,revision,
      question,target,market,language,device,rule,request_hash,input,sources,result,state,created_at,expires_at,removed)
     SELECT $1,$2,$3,CASE WHEN n=1 THEN $4::uuid ELSE gen_random_uuid() END,app.next_number($1,'answer_lab'),k,$5,1,$6,$7,'DE','de','desktop',
      1,repeat('e',64),$8::jsonb||jsonb_build_object('request',k),$9,$10,'ready',$11::bigint-n,$11::bigint+3600000,false
     FROM (SELECT n,gen_random_uuid() k FROM generate_series(1,$12::int) n) series`,
    [site, org, customer, labId, owner.subject, question, page, input, sources, result, at, count],
  )
}

export async function prepare(t: Prepared) {
  await earlierAnswer(t, sample.exploration, 'Rosen blühen im Sommer.')
  const { admin, app, owner, site, org } = t
  if (owner.kind !== 'session') throw new Error('Owner required')
  const store = (id: string, title: string, body: SaveDocument['body']) =>
    storeDocument(app, owner, site, {
      ...{ id: DocumentId.parse(id), title, version: null, maximumCents: 0, body },
    })
  for (const [id, text, tracked] of [
    [sample.prompt, 'Welche Gärtnerei in Berlin ist gut?', true],
    [sample.other, 'Wo kaufe ich Rosen in Berlin?', true],
    [sample.edited, 'Wer schneidet Hecken in Berlin?', false],
    [sample.spare, 'Was kostet Rollrasen?', false],
    [sample.deleted, 'Wann pflanzt man Tulpen?', false],
  ] as const) {
    await store(id, text, { kind: 'prompt', text, brand: sample.brand, ...place, tracked })
    // Older than every answer, which proves that its text was the one that was asked.
    await admin.query('UPDATE data.document SET created_at=1,updated_at=1 WHERE id=$1', [id])
  }
  const topics = [
    [sample.prompt, sample.topic],
    [sample.other, 'Alt'],
  ] as const
  for (const [id, topic] of topics)
    await changeQuestions(app, owner, site, {
      ...{ action: 'topic', prompts: [DocumentId.parse(id)], topic },
    })
  const now = Date.now()
  const run = async (id: string, state: 'settled' | 'running') =>
    admin.query(
      `INSERT INTO jobs.visibility_batch(id,source,organization_id,workspace_id,actor,request,payer,price_version,markup,state,
         budget_micros,maximum_cents,cost_cents,measured_at,finished_at)
       VALUES($1,'manual',$2,$3,$4,gen_random_uuid(),'operator',1,1,$5::text,1000,1,CASE WHEN $5::text='settled' THEN 0 END,$6::bigint,
         CASE WHEN $5::text='settled' THEN $6::bigint END)`,
      [id, org, site, owner.subject, state, now - 2 * day],
    )
  await run(sample.run, 'settled')
  await run(sample.openRun, 'running')
  const good = {
    response: 'Empfohlen wird die Gärtnerei Beispiel in Berlin. Auch Beet & Blatt wird oft genannt.',
    ...{ mentionRank: 1, citations: ['https://garten.example/rosen', 'https://ratgeber.example/a'] },
  }
  const answers = [
    [sample.answer, sample.prompt, 'openai', 'gpt-5', 2, good],
    [
      'a0000000-0000-4000-8000-00000000c314',
      sample.prompt,
      'gemini',
      'gemini-3',
      2,
      { response: 'Keine Ahnung.' },
    ],
    [
      'a0000000-0000-4000-8000-00000000c315',
      sample.other,
      'openai',
      'gpt-5',
      2,
      { response: 'Im Baumarkt.' },
    ],
    [
      'a0000000-0000-4000-8000-00000000c316',
      sample.prompt,
      'openai',
      'gpt-5',
      20,
      { response: 'Schwer zu sagen.' },
    ],
  ] as const
  for (const [id, prompt, provider, model, age, body] of answers) {
    const at = now - age * day
    const own = age === 2 ? { run: sample.run } : {}
    await bought(
      t,
      { id, prompt, provider, model, at, ...own },
      { ...body, citations: [...('citations' in body ? body.citations : [])] },
    )
    if (age === 2)
      await admin.query(
        `INSERT INTO jobs.visibility_ask(run_id,prompt,provider,model,state,maximum_micros,actual_micros,answer_run_id,supplier,touched_at)
         VALUES($1,$2,$3,$4,'delivered',0,0,$5,$3,$6)`,
        [sample.run, prompt, provider, model, id, at],
      )
  }
  await admin.query(
    `INSERT INTO jobs.visibility_ask(run_id,prompt,provider,supplier,model,state,maximum_micros,touched_at)
     VALUES($1,$2,'openai','openai','gpt-5','waiting',100,$3)`,
    [sample.openRun, sample.prompt, now],
  )
  for (const [id, age] of [
    [sample.spareAnswer, 3],
    [sample.deletedAnswer, 4],
  ] as const)
    await store(id, 'ChatGPT', {
      ...{ kind: 'answer', prompt: DocumentId.parse(sample.other), model: 'ChatGPT' },
      ...{ observedAt: now - age * day, response: 'Im Gartenmarkt ' + id.slice(-3) + '.' },
      ...{ citations: [], sources: [], followUps: [] },
    })
  for (const [id, domain, brand] of [
    [sample.competitor, 'beet.example', 'Beet & Blatt'],
    [sample.spareCompetitor, 'alt.example', 'Alt'],
    [sample.deletedCompetitor, 'weg.example', 'Weg'],
  ] as const)
    await store(id, brand, { kind: 'competitor', domain, market: 'DE', note: null, brand })
  await admin.query(
    `INSERT INTO data.competitor(workspace_id,host,state,sources,keywords,shared,created_at,updated_at,confirmed_at)
     VALUES($1,'blumen.example','confirmed','{analysis}',10,4,$2,$2,$2) ON CONFLICT DO NOTHING`,
    [site, now],
  )
  await countAnswers(app, new AbortController().signal)
  const trash = trashService(app)
  for (const [kind, item] of [
    ['question', sample.deleted],
    ['answer', sample.deletedAnswer],
    ['competitor', sample.deletedCompetitor],
  ] as const)
    await trash.put(owner, site, { kind: 'ai_visibility.' + kind, items: [item] })

  for (const number of [sample.check, sample.spareCheck, sample.deletedCheck])
    await aiCheck(t, { number })
  await aiCheck(t, { number: sample.topicCheck, mentions: true })
  await aiCheck(t, { number: sample.runningCheck, state: 'running' })
  await trash.organization.put(owner, org as OrganizationId, {
    ...{ kind: 'ai_visibility.check', items: [String(sample.deletedCheck)] },
  })
}
