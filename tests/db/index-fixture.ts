import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { sql } from 'drizzle-orm'
import type { TestSystem } from '../setup.ts'

type System = Pick<TestSystem, 'admin' | 'app' | 'epoch'>
type Rows = Pick<TestSystem, 'admin'> & { epoch: string }

// Search Console of one website, connected with the account of one member.
export async function connectSearch(t: Rows, site: WorkspaceId, user: string, target?: string) {
  const account = randomUUID()
  const source = randomUUID()
  await t.admin.query(
    `INSERT INTO app.google_account(id,organization_id,epoch,incarnation,user_id,provider,label,shared,sealed,created_at)
     SELECT $1,m.organization_id,$2,m.incarnation,m.user_id,'gsc','Search',false,repeat('y',48),1
     FROM app.membership m JOIN app.workspace w ON w.organization_id=m.organization_id WHERE w.id=$3 AND m.user_id=$4`,
    [account, t.epoch, site, user],
  )
  await t.admin.query(
    `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,provider,target,
       label,sealed,fingerprint,created_at)
     SELECT id,organization_id,customer_id,'googleSearch',$2,$3,'gsc',coalesce($4,'sc-domain:'||domain),'Search',
       repeat('x',48),$5,1 FROM app.workspace WHERE id=$1`,
    [site, source, t.epoch, target ?? null, source.replaceAll('-', '').repeat(2)],
  )
  await t.admin.query('INSERT INTO data.google_binding(source,account) VALUES($1,$2)', [source, account])
  return source
}

// The watch as a manager starts it, with a list as the worker and Google deliver it.
export async function watchPages(
  t: Rows,
  site: WorkspaceId,
  source: string,
  paths: readonly string[],
  at = Date.now(),
) {
  const { rows } = await t.admin.query<{ id: string }>(
    `INSERT INTO data.index_monitor(workspace_id,source,property,started_at,round_at,searched_at)
     SELECT $1,id,data.index_property(target),$3,$3,$3 FROM data.measurement_source WHERE id=$2 RETURNING id`,
    [site, source, at],
  )
  const id = Number(rows[0]?.id)
  await t.admin.query(
    `INSERT INTO data.index_page(monitor,path,origins,turn,due_at,clicks)
     SELECT $1,p,1,3,$3::bigint-1000,cardinality($2::text[])-n FROM unnest($2::text[]) WITH ORDINALITY x(p,n)`,
    [id, paths, at],
  )
  return id
}

export async function authority(t: System, source: string) {
  await t.admin.query('BEGIN')
  try {
    await t.admin.query(
      "SELECT set_config('cf.epoch',$1,true),set_config('cf.policy',policy,true) FROM app.installation",
      [t.epoch],
    )
    const { rows } = await t.admin.query<{ stamp: string | null }>(
      'SELECT data.index_authority($1) AS stamp',
      [source],
    )
    return rows[0]?.stamp ?? null
  } finally {
    await t.admin.query('ROLLBACK')
  }
}

// Answers of Google for chosen pages through the function the web server uses, without waiting for
// their turn. Null is a failed request.
export async function answer(
  t: System,
  monitor: number,
  states: Record<string, number | null>,
  at?: number,
) {
  const lease = randomUUID()
  const { rows } = await t.admin.query<{ source: string }>(
    'UPDATE data.index_monitor SET lease=$2,leased_at=1 WHERE id=$1 RETURNING source',
    [monitor, lease],
  )
  const stamp = await authority(t, rows[0]?.source ?? '')
  const found = await t.admin.query<{ id: string; path: string }>(
    'SELECT id,path FROM data.index_page WHERE monitor=$1 AND path=ANY($2)',
    [monitor, Object.keys(states)],
  )
  const items = found.rows.map(({ id, path }) => ({ id: Number(id), state: states[path] }))
  assert.equal(items.length, Object.keys(states).length)
  const done = await t.app.entry((tx) =>
    tx.execute(
      sql`SELECT data.finish_index_batch(${monitor},${lease},${stamp},${JSON.stringify(items)}::jsonb,NULL,${at ?? null}::bigint) AS ok`,
    ),
  )
  assert.equal(done.rows[0]?.ok, true)
}
