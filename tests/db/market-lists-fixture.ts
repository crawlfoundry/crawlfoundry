import { createHash, randomUUID } from 'node:crypto'
import type { TestSystem } from '../setup.ts'
import { marketReceipt } from './market-channel-fixture.ts'

// Saved market lists as a delivery leaves them, for the tests of the domain, competitor and
// backlink views.
export const day = 86400000
export const date = (ago: number) => new Date(Date.now() - ago * day).toISOString().slice(0, 10)
export const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const
const hex = () => createHash('sha256').update(randomUUID()).digest('hex')
export async function save(
  t: Pick<TestSystem, 'admin'>,
  site: string,
  kind: string,
  ago: number,
  body: object,
  id: string = randomUUID(),
) {
  const at = Date.now() - ago * day
  const value = {
    ...{ kind, domain: 'garten.example', date: date(ago), market, origin: 'snapshot' },
    ...{ partial: false, source: 'Fixture', ...body },
  }
  const parsed: Record<string, unknown> = value
  // A report has no origin of its own.
  if ('report' in body) delete parsed.origin
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,$3,'Fixture',$4,$5,$6,$6)`,
    [site, id, kind, JSON.stringify(parsed), hex(), at],
  )
  await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
  await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
  return id
}
export const keyword = (
  phrase: string,
  position: number,
  traffic: number,
  { host = 'garten.example', volume = traffic * 10, path = '/' + phrase, ...rest } = {},
) => ({
  phrase,
  organic: [{ position, url: `https://${host}${path.replaceAll(' ', '-')}` }],
  stats: {
    ...{ volume, difficulty: 20, competition: null, cpc: null },
    ...{ intent: 'commercial', trend: [] },
  },
  traffic,
  ...rest,
})
export const ranked = (rows: object[], extra: object = {}) => ({
  ...{ delivery: 'purchase', depth: 100, order: 'traffic', total: rows.length, rows },
  ...extra,
})
export const gap = (rival: string, rows: [phrase: string, position: number, volume: number][]) => ({
  delivery: 'purchase',
  report: {
    ...{ type: 'gap', rival },
    rows: rows.map(([phrase, position, volume]) => ({
      ...{ phrase, position, url: `https://${rival}/${phrase.replaceAll(' ', '-')}` },
      stats: { volume, difficulty: 30, competition: null, cpc: null, intent: null, trend: [] },
    })),
  },
})

export async function epochOf({ admin }: Pick<TestSystem, 'admin'>) {
  const { rows } = await admin.query<{ epoch: TestSystem['epoch'] }>(
    'SELECT epoch FROM app.installation',
  )
  if (!rows[0]) throw new Error('No installation')
  return rows[0].epoch
}
// A saved list with the receipt of its purchase. A simulated purchase may leave the app on every
// way, a real one only with an agreement for it.
export async function buy(
  t: Pick<TestSystem, 'admin'>,
  site: string,
  kind: string,
  ago: number,
  body: object,
  { id, simulated = true }: { id?: string; simulated?: boolean } = {},
) {
  const saved = await save(t, site, kind, ago, body, id)
  const account = await marketReceipt({ ...t, epoch: await epochOf(t) }, site, saved, simulated)
  return { id: saved, account }
}
export const linking = (rows: object[], extra: object = {}) => ({
  ...{ delivery: 'purchase', total: rows.length },
  report: { type: 'referrers', rows },
  ...extra,
})
// The link check of another domain with one bought list. customer: whose programs may see it.
export async function linkCheck(
  t: Pick<TestSystem, 'admin'>,
  {
    org,
    number,
    actor,
    customer = null,
    state = 'complete',
    simulated = true,
    domain = 'fremd.example',
  }: {
    org: string
    number: number
    actor: string
    customer?: string | null
    state?: 'complete' | 'running'
    simulated?: boolean
    domain?: string
  },
) {
  const [id, order, account] = [randomUUID(), randomUUID(), hex()]
  const at = Date.now()
  const done = state === 'running' ? null : at
  const rows = ['zeitung.example', 'magazin.example', 'verein.example'].map((name, i) => ({
    ...{ domain: name, links: 5 - i, rank: 400 - i * 100, spam: 2 },
  }))
  await t.admin.query(
    `INSERT INTO data.domain_check(id,organization_id,number,kind,domain,market_key,scope,actor,state,simulated,created_at,finished_at)
     VALUES($1,$2,$3,'links',$4,'global','{"modules":[{"module":"referrers","rows":100}]}',$5,$6,$7,$8,$9)`,
    [id, org, number, domain, actor, state, simulated, at, done],
  )
  const body = { kind: 'linkReport', domain, date: date(0), market, partial: false, source: 'Fixture' }
  await t.admin.query(
    `INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body)
     VALUES($1,'referrers',1,$2,$3,$3,$4)`,
    [id, date(0), rows.length, { ...body, ...linking(rows) }],
  )
  await t.admin.query(
    `INSERT INTO jobs.check_order(id,organization_id,check_id,epoch,actor,kind,input,payer,channel,scope_key,price_version,
       eur_per_usd,external_usd,external_cents,maximum_cents,simulated,state,created_at,expires_at,accepted_at,settled_at,charged_cents)
     VALUES($1,$2,$3,$4,$5,'links','{}','wallet','cloud',$6,1,0.95,0.02,2,3,$7,$10,$8,$9,$8,$11,$12)`,
    [
      ...[order, org, id, await epochOf(t), actor, account, simulated, at, at + 60000],
      ...(done ? ['settled', at, 3] : ['accepted', null, null]),
    ],
  )
  await t.admin.query(
    `INSERT INTO jobs.check_call(order_id,module,step,maximum_usd,sent_at,state,actual_usd,closed_at)
     VALUES($1,'referrers',1,0.02,$2,'stored',0.02,$2)`,
    [order, at],
  )
  await t.admin.query('UPDATE data.domain_check SET customer_id=$2,purchase_id=$3 WHERE id=$1', [
    ...[id, customer, order],
  ])
  return { id, number, account }
}

// Tasks that come from links belong to the Action Center, which opens with a migration of its own
// (actions_opening.sql). Where that one ran, this changes nothing.
export const openActions = ({ admin }: Pick<TestSystem, 'admin'>) =>
  admin.query(`
    INSERT INTO app.grant_opening(area,need,feature) VALUES('actions','write',''),('actions','write','agents')
    ON CONFLICT DO NOTHING;
    DO $$ DECLARE source text:=pg_get_functiondef('jobs.task_holder()'::regprocedure); BEGIN
     IF position('isfinite' IN source)=0 THEN
      EXECUTE replace(source,'floor(extract(epoch FROM g.expires_at)*1000)::bigint',
       'CASE WHEN isfinite(g.expires_at) THEN floor(extract(epoch FROM g.expires_at)*1000)::bigint END');
     END IF;
    END $$`)
