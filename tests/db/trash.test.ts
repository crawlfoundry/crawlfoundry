// Things deleted inside a website or an organization: trash, restoring and the deletion after 30 days.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { trashService } from '@crawlfoundry/core'
import { emptyTrash } from '@crawlfoundry/core/worker'
import { logOutput } from '@crawlfoundry/core/log'
import { trashDays } from '@crawlfoundry/contracts/trash'
import { trash } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'

// What an area adds: its functions and one row. Keyword lists of a website and, for the
// organization, a table of the test.
async function areas(t: TestSystem) {
  await t.admin.query(`
    CREATE FUNCTION data.trash_find_sample(w uuid,item text) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS
     $$ SELECT name FROM data.keyword_list WHERE workspace_id=w AND id::text=item $$;
    CREATE FUNCTION data.trash_erase_sample(w uuid,item text) RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS
     $$ DELETE FROM data.keyword_list WHERE workspace_id=w AND id::text=item $$;
    CREATE FUNCTION data.trash_restore_sample(w uuid,item text) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS
     $$ SELECT 'duplicate' FROM data.keyword_list WHERE workspace_id=w AND name='blocked' AND id::text=item $$;
    INSERT INTO app.trash_kind(kind,level,feature,find,erase,restore) VALUES
     ('keywords.sample','site','keywords','data.trash_find_sample','data.trash_erase_sample','data.trash_restore_sample');
    CREATE TABLE app.test_template(id uuid PRIMARY KEY,organization_id uuid NOT NULL,name text NOT NULL);
    CREATE FUNCTION app.trash_find_template(team uuid,item text) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS
     $$ SELECT name FROM app.test_template WHERE organization_id=team AND id::text=item $$;
    CREATE FUNCTION app.trash_erase_template(team uuid,item text) RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS
     $$ DELETE FROM app.test_template WHERE organization_id=team AND id::text=item $$;
    CREATE FUNCTION app.trash_park_template(team uuid,item text) RETURNS text LANGUAGE sql SET search_path=pg_catalog,pg_temp AS
     $$ UPDATE app.test_template SET name=name||' (resting)' WHERE id::text=item RETURNING CASE WHEN name LIKE 'used%' THEN 'conflict' END $$;
    INSERT INTO app.trash_kind(kind,level,find,erase,park) VALUES
     ('sample.template','organization','app.trash_find_template','app.trash_erase_template','app.trash_park_template')`)
}
const list = async (t: TestSystem, site: string, name: string) => {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.keyword_list(id,workspace_id,name,mode,created_at,updated_at) VALUES($1,$2,$3,'manual',1,1)`,
    [id, site, name],
  )
  return id
}
const kind = 'keywords.sample'
const code = (code: string) => ({ code })

await test('a deleted list waits, is left out by queries and can be restored', async () => {
  await using t = await setup()
  await areas(t)
  const svc = trashService(t.app)
  const { a, b, owner, other } = t.fixture
  const one = await list(t, a, 'Brand')
  const two = await list(t, a, 'Shop')
  const done = await svc.put(owner, a, { kind, items: [two, one, one] })
  assert.deepEqual(done.map((e) => e.label).sort(), ['Brand', 'Shop'])
  assert.equal(done[0]!.expiresAt - done[0]!.at, trashDays * 86_400_000)
  // Deleting again answers the same entry.
  assert.deepEqual(await svc.put(owner, a, { kind, items: [one] }), [done.find((e) => e.item === one)])
  const seen = await t.admin.query(
    'SELECT app.in_trash($1,$2,$3) AS here,app.in_trash($4,$2,$3) AS there,cardinality(app.trashed($1,$2)) AS n',
    [a, kind, one, b],
  )
  assert.deepEqual(seen.rows, [{ here: true, there: false, n: 2 }])
  const first = await svc.list(owner, a, { limit: 1 })
  const second = await svc.list(owner, a, { limit: 1, cursor: first.nextCursor! })
  assert.deepEqual([...first.items, ...second.items].map((e) => e.label).sort(), ['Brand', 'Shop'])
  assert.equal(second.nextCursor, null)
  assert.equal((await svc.list(owner, b)).items.length, 0)
  assert.equal((await svc.list(owner, a, { kinds: ['sample.template'] })).items.length, 0)
  const entry = done.find((e) => e.item === one)!
  // Neither another website nor another organization reaches it.
  await assert.rejects(svc.restore(owner, b, { ids: [entry.id] }), code('not_found'))
  await assert.rejects(svc.restore(other, a, { ids: [entry.id] }), code('not_found'))
  await assert.rejects(svc.list(other, a), code('not_found'))
  assert.deepEqual(await svc.restore(owner, a, { ids: [entry.id] }), [entry])
  assert.deepEqual(
    (await svc.list(owner, a)).items.map((e) => e.item),
    [two],
  )
})

await test('foreign, unknown and refused things change nothing', async () => {
  await using t = await setup()
  await areas(t)
  const svc = trashService(t.app)
  const { a, b, org, owner } = t.fixture
  const mine = await list(t, a, 'Brand')
  const foreign = await list(t, b, 'Elsewhere')
  await assert.rejects(svc.put(owner, a, { kind, items: [mine, foreign] }), code('not_found'))
  await assert.rejects(svc.put(owner, a, { kind: 'sample.template', items: [mine] }), code('forbidden'))
  await assert.rejects(svc.put(owner, a, { kind: 'no.kind', items: [mine] }), code('forbidden'))
  assert.equal((await svc.list(owner, a)).items.length, 0)
  const blocked = await list(t, a, 'blocked')
  const [entry] = await svc.put(owner, a, { kind, items: [blocked] })
  await assert.rejects(svc.restore(owner, a, { ids: [entry!.id] }), code('duplicate'))
  assert.equal((await svc.list(owner, a)).items.length, 1)
  // A reader may look but not delete.
  await t.admin.query(
    "UPDATE app.membership SET role='member',level='read',scope='all' WHERE user_id=$1",
    [owner.subject],
  )
  assert.equal((await svc.list(owner, a)).items.length, 1)
  await assert.rejects(svc.put(owner, a, { kind, items: [mine] }), code('forbidden'))
  await assert.rejects(svc.restore(owner, a, { ids: [entry!.id] }), code('forbidden'))
  // Switching the module off hides its trash.
  await t.admin.query("UPDATE app.organization SET disabled_modules='{keywords}' WHERE id=$1", [org])
  assert.equal((await svc.list(owner, a)).items.length, 0)
})

await test('an organization has its own trash with a refusal and a side effect', async () => {
  await using t = await setup()
  await areas(t)
  const svc = trashService(t.app).organization
  const { org, foreignOrg, owner, other } = t.fixture
  const [free, used] = [randomUUID(), randomUUID()]
  await t.admin.query("INSERT INTO app.test_template VALUES($1,$3,'Monthly'),($2,$3,'used weekly')", [
    free,
    used,
    org,
  ])
  const template = 'sample.template'
  await assert.rejects(svc.put(owner, org, { kind: template, items: [used] }), code('conflict'))
  await assert.rejects(svc.put(other, org, { kind: template, items: [free] }), code('forbidden'))
  await assert.rejects(svc.put(owner, foreignOrg, { kind: template, items: [free] }), code('forbidden'))
  const [entry] = await svc.put(owner, org, { kind: template, items: [free] })
  assert.equal(entry!.label, 'Monthly')
  assert.deepEqual(
    (await t.admin.query<{ name: string }>('SELECT name FROM app.test_template ORDER BY name')).rows,
    [{ name: 'Monthly (resting)' }, { name: 'used weekly' }],
  )
  assert.equal((await svc.list(owner, org)).items.length, 1)
  assert.equal((await svc.list(other, org)).items.length, 0)
  await assert.rejects(svc.restore(other, org, { ids: [entry!.id] }), code('forbidden'))
  assert.equal((await svc.restore(owner, org, { ids: [entry!.id] })).length, 1)
})

await test('the worker deletes after 30 days, keeps the rest and survives a failing kind', async () => {
  await using t = await setup()
  await areas(t)
  const svc = trashService(t.app)
  const { a, owner } = t.fixture
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())
  const [old, fresh, broken] = [
    await list(t, a, 'Old'),
    await list(t, a, 'Fresh'),
    await list(t, a, 'Broken'),
  ]
  await svc.put(owner, a, { kind, items: [old, fresh, broken] })
  assert.deepEqual(await trash.empty(worker), { erased: 0, failed: [] })
  await t.admin.query('UPDATE app.trash_entry SET expires_at=1 WHERE item=ANY($1)', [[old, broken]])
  await t.admin.query(`CREATE FUNCTION data.refuse_test() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN IF OLD.name='Broken' THEN RAISE foreign_key_violation; END IF; RETURN OLD; END $$;
    CREATE TRIGGER refuse_test BEFORE DELETE ON data.keyword_list FOR EACH ROW EXECUTE FUNCTION data.refuse_test()`)
  const write = logOutput.write
  const lines: string[] = []
  logOutput.write = (line) => void lines.push(line)
  try {
    await emptyTrash(worker)
  } finally {
    logOutput.write = write
  }
  assert.match(lines.join(''), /"event":"trash\.erase_failed","code":"23503","kind":"keywords\.sample"/)
  const left = await t.admin.query<{ name: string }>('SELECT name FROM data.keyword_list ORDER BY name')
  assert.deepEqual(
    left.rows.map((r) => r.name),
    ['Broken', 'Fresh'],
  )
  assert.equal((await svc.list(owner, a)).items.length, 2)
  // The failed one is tried again a day later, not every minute.
  assert.deepEqual(await trash.empty(worker), { erased: 0, failed: [] })
  // A decision from before a restored backup starts its 30 days again.
  await t.admin.query('UPDATE app.trash_entry SET expires_at=1,epoch=$1', [randomUUID()])
  assert.deepEqual(await trash.empty(worker), { erased: 0, failed: [] })
  await assert.rejects(
    t.app.read(owner, (tx) => tx.execute('SELECT app.empty_trash(1)')),
    code('forbidden'),
  )
})

await test('every registered kind names functions that exist', async () => {
  await using t = await setup()
  const { rows } = await t.admin.query(
    `SELECT kind,fn FROM app.trash_kind k CROSS JOIN LATERAL unnest(ARRAY[k.find,k.erase,k.park,k.restore]) fn
     WHERE fn IS NOT NULL AND to_regprocedure(fn||'(uuid,text)') IS NULL`,
  )
  assert.deepEqual(rows, [])
})
