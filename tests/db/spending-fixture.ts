// Finished jobs and bookings at chosen times. The real paths only write "now",
// which cannot show day bounds, a clock change or a month of history.
import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'

type Place = { organization: string; workspace: string; customer: string; epoch: string; actor: string }
type Origin = { client?: string; planned?: boolean; actor?: string }
let number = 1000
const stamp = (letter: string) => letter.repeat(64)
export const at = (iso: string) => Date.parse(iso)

const guarded = [
  'app.workspace',
  'jobs.operation',
  'jobs.keyword_order',
  'jobs.market_order',
  'billing.ledger_event',
  'data.visibility_run',
  'data.work_package',
  'app.organization_event',
]
// Admission rules and append-only guards apply to live jobs, not to this history.
export async function past<T>(db: Client, write: () => Promise<T>) {
  await db.query('BEGIN')
  try {
    for (const table of guarded) await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    const result = await write()
    for (const table of guarded) await db.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

export function history(db: Client, place: Place) {
  // A job reserves, then captures and returns the rest. Without "end" it is held.
  async function book(
    source: string,
    id: string,
    start: number,
    maximum: number,
    end?: number,
    cents = maximum,
  ) {
    const reserve = randomUUID()
    const add = (kind: string, amount: number, time: number, link: string | null, key = randomUUID()) =>
      db.query(
        `INSERT INTO billing.ledger_event(id,organization_id,kind,link,source,source_id,cents,at,price_version,beneficiary)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          key,
          place.organization,
          kind,
          link,
          source,
          id,
          amount,
          time,
          // The settlement repeats the price version and the person of the reservation.
          1,
          place.actor,
        ],
      )
    await add('reserve', maximum, start, null, reserve)
    if (!end) return
    if (cents) await add('capture', cents, end, reserve)
    if (cents < maximum) await add('return', maximum - cents, end, reserve)
  }
  async function audit(
    input: { start: number; end?: number; cents?: number; status?: string; pages?: number } & Origin,
  ) {
    const id = randomUUID()
    const status = input.status ?? (input.end ? 'completed' : 'running')
    await db.query(
      `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,started_at,status,
         result_id,price,price_version,access_revision,number,grant_id,grant_client,grant_kind,cancel_requested_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,1,'fixture',$11,$12,$13,$14,$15)`,
      [
        id,
        place.organization,
        place.workspace,
        place.customer,
        input.actor ?? place.actor,
        { pageLimit: input.pages ?? 25 },
        input.start,
        status,
        randomUUID(),
        input.cents ?? 0,
        ++number,
        input.client ? randomUUID() : null,
        input.client ?? null,
        input.client ? 'mcp' : null,
        status === 'cancelled' ? input.start : null,
      ],
    )
    const lines = [['reserve', input.start], ...(input.end ? [['capture', input.end]] : [])]
    for (const [entry, time] of lines)
      await db.query(
        'INSERT INTO billing.journal(workspace_id,operation_id,entry,amount,created_at) VALUES($1,$2,$3,$4,$5)',
        [place.workspace, id, entry, input.cents ?? 0, time],
      )
    if (input.cents) await book('audit', id, input.start, input.cents, input.end)
    return id
  }
  // Each fee is one ticket of the supplier, "missing" ones brought no answer.
  async function keywords(
    input: {
      start: number
      end?: number
      state?: string
      kind?: string
      fees?: string[]
      missing?: string[]
      unconfirmed?: boolean
      cents?: number
      planned?: string
    } & Omit<Origin, 'planned'>,
  ) {
    const id = randomUUID()
    const direct = input.fees || input.missing || input.unconfirmed
    const tickets = [...(input.fees ?? []), ...(input.missing ?? [])].map((costUsd) => ({
      id: randomUUID(),
      taskId: randomUUID(),
      tag: stamp('a'),
      costUsd,
    }))
    const count = Math.max(1, tickets.length)
    await db.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
         modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,accepted_at,sent_at,tags,
         generation,settled_at,charged,delivered,receipt,automation_schedule_id,scheduled_at,grant_id,grant_client,grant_kind,
         cancelled_at,cancelled_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,1,2,$14::bigint,$14::bigint+300000,$14::bigint,$14::bigint,'[]',1,$15,$16,0,$17,
         $18,$19,$20,$21,$22,$23,$24)`,
      [
        id,
        place.workspace,
        place.organization,
        place.customer,
        place.epoch,
        input.actor ?? place.actor,
        input.planned ? null : stamp('a'),
        stamp('b'),
        stamp('c'),
        stamp('d'),
        {
          quote: {
            kind: input.kind ?? 'metrics',
            channel: direct ? 'selfhost' : 'cloud',
            simulated: !direct,
            items: Array.from({ length: count }, () => ({ id: randomUUID() })),
          },
          rates: direct ? { direct: {}, eurPerUsd: '0.95' } : {},
        },
        input.state ?? (input.end ? 'completed' : 'running'),
        input.cents ?? 0,
        input.start,
        input.end ?? null,
        input.end ? (input.cents ?? 0) : null,
        tickets.length
          ? {
              costUsd: '1',
              tickets,
              statuses: tickets.map((ticket, i) => ({
                id: ticket.id,
                state: i < (input.fees?.length ?? 0) ? 'complete' : 'failed',
              })),
            }
          : {},
        input.planned ?? null,
        input.planned ? input.start : null,
        input.client ? randomUUID() : null,
        input.client ?? null,
        input.client ? 'api' : null,
        input.state === 'cancelled' ? input.end : null,
        input.state === 'cancelled' ? place.actor : null,
      ],
    )
    if (input.cents) await book('keyword', id, input.start, input.cents, input.end)
    return id
  }
  async function market(
    input: {
      start: number
      end?: number
      state?: string
      kind?: string
      usd?: string
      cents?: number
    } & Omit<Origin, 'planned'>,
  ) {
    const id = randomUUID()
    const state = input.state ?? (input.end ? 'complete' : 'checking')
    await db.query(
      `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
         modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,created_at,expires_at,accepted_at,sent_at,
         settled_at,generation,charged,document_id,receipt)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,1,$16::bigint,$16::bigint+300000,$16::bigint,$16::bigint,$17,1,$18,$19,$20)`,
      [
        id,
        place.workspace,
        place.organization,
        place.customer,
        place.epoch,
        input.actor ?? place.actor,
        stamp('a'),
        stamp('b'),
        stamp('c'),
        stamp('d'),
        id.replaceAll('-', '').repeat(2),
        {
          simulated: input.cents !== undefined,
          rows: 100,
          selection: { domain: 'rival.example' },
          pricing: {},
        },
        input.kind ?? 'domainSnapshot',
        state,
        input.cents ?? 5,
        input.start,
        input.end ?? null,
        input.end ? (input.cents ?? 5) : null,
        state === 'complete' ? randomUUID() : null,
        input.usd ? { externalUsd: input.usd } : null,
      ],
    )
    if (input.cents) await book('market', id, input.start, input.cents, input.end)
    return id
  }
  async function query(
    input: {
      start: number
      end?: number
      failure?: string
      provider?: string
      usd?: string
      cents?: number
      planned?: boolean
    } & Origin,
  ) {
    const id = randomUUID()
    await db.query(
      `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,plan,actor,authority,profile,model,provider,started_at,
         finished_at,failure,maximum_cents,charged_cents,price_version,sent_at,actual_usd)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'Overview',$9,$10::bigint,$11,$12,$13,$14,$15,$10::bigint,$16)`,
      [
        id,
        place.workspace,
        randomUUID(),
        input.planned ? null : randomUUID(),
        input.planned ? randomUUID() : null,
        input.actor ?? place.actor,
        stamp('a'),
        stamp('b'),
        input.provider ?? 'google_ai_overview',
        input.start,
        input.end ?? null,
        input.failure ?? null,
        input.cents ?? 0,
        input.end ? (input.cents ?? 0) : null,
        input.cents ? 1 : null,
        input.usd ?? null,
      ],
    )
    if (input.cents) await book('visibility', id, input.start, input.cents, input.end)
    return id
  }
  // A run of the AI schedule that the installation paid at its own supplier account: one answer, one failure.
  async function ownRun(start: number, end: number) {
    const id = randomUUID()
    await db.query(
      `INSERT INTO jobs.visibility_batch(id,source,organization_id,workspace_id,actor,request,payer,price_version,markup,
         state,maximum_cents,budget_micros,cost_cents,measured_at,finished_at)
       VALUES($1,'schedule',$2,$3,$4,$5,'operator',1,1,'settled',2,20000,1,$6,$7)`,
      [id, place.organization, place.workspace, place.actor, randomUUID(), start, end],
    )
    const answers = [
      await query({ start, end, usd: '0.004', planned: true }),
      await query({ start, end, usd: '0.002', planned: true, failure: 'invalid' }),
    ]
    await db.query('UPDATE data.visibility_run SET plan=$1 WHERE id=ANY($2)', [id, answers])
    await db.query(
      `INSERT INTO jobs.visibility_ask(run_id,prompt,provider,model,supplier,state,maximum_micros,actual_micros,touched_at)
       SELECT plan,prompt,provider,model,'dataforseo',CASE WHEN failure IS NULL THEN 'delivered' ELSE 'failed' END,
         10000,0,$2::bigint FROM data.visibility_run WHERE plan=$1`,
      [id, end],
    )
    return id
  }
  return { book, audit, keywords, market, query, ownRun }
}
