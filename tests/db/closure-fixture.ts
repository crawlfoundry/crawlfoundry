// Shared helpers of the closure tests.
import { randomUUID } from 'node:crypto'
import { startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import type { TestSystem } from '../setup.ts'

// The first setup of an installation names its operator.
export const operator = (t: TestSystem, id: string) =>
  t.admin.query('UPDATE app.installation SET operator_id=$1', [id])
const schemas = "('app','auth','billing','data','jobs')"
const tablesOf = `SELECT n.nspname||'.'||c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p') AND n.nspname IN ${schemas}`
export async function gaps(t: TestSystem) {
  const rows = async (text: string) =>
    (await t.admin.query<{ name: string }>(text)).rows.map((r) => r.name)
  return {
    // A new table without a rule or a rule without a table.
    missing: await rows(`${tablesOf} AND n.nspname||'.'||c.relname NOT IN
      (SELECT relation FROM app.erasure_rule UNION SELECT unnest(ARRAY['app.closure','app.erasure_rule'])) ORDER BY 1`),
    stale: await rows(
      `SELECT relation AS name FROM app.erasure_rule WHERE relation NOT IN (${tablesOf})`,
    ),
    // A column with an owner the rule does not name.
    ignored: await rows(`SELECT r.relation||'.'||a.attname AS name FROM app.erasure_rule r
      JOIN pg_attribute a ON a.attrelid=app.relation_name(r.relation)::regclass AND NOT a.attisdropped
      WHERE r.mode='shared' AND a.attname IN ('workspace_id','organization_id','customer_id','user_id')
        OR r.mode='erase' AND (a.attname='workspace_id' AND r.site IS NULL OR a.attname='organization_id' AND r.organization IS NULL)`),
    // Cascade only counts when the database really does it.
    loose: await rows(`WITH RECURSIVE gone(oid) AS (
        SELECT app.relation_name(relation)::regclass::oid FROM app.erasure_rule WHERE mode='erase'
        UNION SELECT k.conrelid FROM pg_constraint k JOIN gone g ON g.oid=k.confrelid WHERE k.contype='f' AND k.confdeltype='c')
      SELECT relation AS name FROM app.erasure_rule WHERE mode='cascade' AND app.relation_name(relation)::regclass::oid NOT IN (SELECT oid FROM gone)`),
    // The deletion follows position. A reference to an earlier table holds it, unless it cascades or empties.
    early: await rows(`SELECT c.relation||' > '||p.relation AS name FROM pg_constraint k
      JOIN app.erasure_rule c ON k.conrelid=app.relation_name(c.relation)::regclass JOIN app.erasure_rule p ON k.confrelid=app.relation_name(p.relation)::regclass
      WHERE k.contype='f' AND k.confdeltype IN ('a','r') AND k.conrelid<>k.confrelid AND p.mode='erase' AND (c.mode='keep' OR c.mode='erase' AND c.position>p.position)`),
  }
}
export const none = { missing: [], stale: [], ignored: [], loose: [], early: [] }

// Every row of every table as text. Finds remains in jsonb too, without knowing the columns.
export async function traces(t: TestSystem, words: string[]) {
  const tables = (await t.admin.query<{ name: string }>(tablesOf)).rows
  const found = await t.admin.query<{ name: string; word: string; n: string }>(
    tables
      .map(({ name }) => {
        const [schema, table] = name.split('.')
        return `SELECT '${name}' AS name,word,count(*) AS n FROM "${schema}"."${table}" x JOIN unnest($1::text[]) word ON strpos(x::text,word)>0 GROUP BY word`
      })
      .join(' UNION ALL '),
    [words],
  )
  return found.rows.map((r) => `${r.name} ${r.word} ${r.n}`).sort()
}
export async function erase(t: TestSystem, id: string, size = 500, limit = 5000) {
  const seen: string[] = []
  for (let n = 0; n < limit; n++) {
    const { rows } = await t.admin.query<{ v: { state: string; relation?: string; blocks?: string[] } }>(
      'SELECT app.erase_step($1,$2) AS v',
      [id, size],
    )
    const v = rows[0]!.v
    if (v.relation) seen.push(v.relation)
    if (v.state !== 'erasing') return { ...v, seen }
  }
  return { state: 'limit', seen }
}
// The final deletion is switched off in the product. Only a test database switches it on.
export const switchOn = (t: TestSystem) =>
  t.admin.query(
    'CREATE OR REPLACE FUNCTION app.erasure_open() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT true $$',
  )
export const blocks = async (t: TestSystem, kind: string, target: string) =>
  (await t.admin.query<{ v: string[] }>('SELECT app.closure_blocks($1,$2) AS v', [kind, target]))
    .rows[0]!.v
export const due = async (
  t: TestSystem,
  kind: string,
  target: string,
  org: string,
  actor: string,
  parent?: string,
) => {
  const id = randomUUID()
  await switchOn(t)
  await t.admin.query(
    `INSERT INTO app.closure(id,kind,target,organization_id,parent,state,actor,epoch,at,due_at)
    VALUES($1,$2,$3,$4,$5,'scheduled',$6,$7,1,2)`,
    [id, kind, target, org, parent ?? null, actor, t.epoch],
  )
  return id
}
export async function fill(t: TestSystem) {
  const { a, b, owner } = t.fixture
  const worker = await t.worker()
  try {
    for (const site of [a, b]) {
      await authorizedHttps(t, t.admin, worker, site)
      const word = site === a ? 'KANARIENVOGEL' : 'BLAUMEISE'
      const source = samples(undefined, ({ path }) =>
        Promise.resolve({
          ok: true,
          path,
          redirects: 0,
          status: 200,
          html: `<html lang="de"><title>${word} ${path}</title><h1>${word}</h1><nav><a href="/b">B</a><a href="/c">C</a></nav>`,
        }),
      )
      const job = await startAudit(t.app, owner, site, randomUUID(), { mode: 'http', pageLimit: 25 })
      await processAudit(worker, source, job.operationId)
    }
  } finally {
    await worker.close()
  }
}
export const snapshot = async (t: TestSystem, site: string) => {
  const { rows } = await t.admin.query<{ relation: string }>(
    `SELECT relation FROM app.erasure_rule WHERE site='workspace_id=$1' ORDER BY 1`,
  )
  const result: Record<string, string> = {}
  for (const { relation } of rows) {
    const [s, n] = relation.split('.')
    const r = await t.admin.query<{ d: string }>(
      `SELECT count(*)||':'||coalesce(md5(string_agg(x::text,'|' ORDER BY x::text)),'') AS d FROM "${s}"."${n}" x WHERE workspace_id=$1`,
      [site],
    )
    result[relation] = r.rows[0]!.d
  }
  return result
}
// Plans every rule as a statement without running it.
export async function broken(t: TestSystem) {
  const { rows } = await t.admin.query<{
    relation: string
    mode: string
    site: string | null
    organization: string | null
    person: string | null
    redact: Record<string, string>
  }>('SELECT * FROM app.erasure_rule ORDER BY position')
  const found: string[] = []
  for (const r of rows)
    for (const [kind, match] of Object.entries({
      site: r.site,
      organization: r.organization,
      person: r.person,
    })) {
      if (!match || r.mode === 'cascade' || r.mode === 'shared') continue
      const name = r.relation
        .split('.')
        .map((x) => `"${x}"`)
        .join('.')
      const where = kind === 'person' ? match : match.replaceAll('$1', '$1::uuid')
      const set = Object.entries(r.redact)
        .map(([k, v]) => `"${k}"=${v}`)
        .join(',')
      const text =
        r.mode === 'erase'
          ? `DELETE FROM ${name} t WHERE ${where}`
          : set
            ? `UPDATE ${name} t SET ${set} WHERE ${where}`
            : `SELECT FROM ${name} t WHERE ${where}`
      try {
        await t.admin.query('EXPLAIN ' + text, [randomUUID()])
      } catch (error) {
        found.push(`${r.relation} ${kind}: ${(error as Error).message}`)
      }
      // An emptied required column would only fail with real data.
      const required = await t.admin.query<{ attname: string }>(
        'SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnotnull AND attname=ANY($2)',
        [name, Object.keys(r.redact).filter((k) => r.redact[k] === 'NULL')],
      )
      for (const c of required.rows) found.push(`${r.relation}.${c.attname} is required`)
    }
  return [...new Set(found)]
}

// Commands run as in the product: as cf_app with the session of the person.
export type Person = TestSystem['fixture']['owner']
export const quoted = (v: unknown) =>
  v === null ? 'NULL' : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replaceAll("'", "''")}'`
export const call = (t: Pick<TestSystem, 'app'>, who: Person, text: string) =>
  t.app.write(
    who,
    async (tx) =>
      (await tx.execute(`SELECT ${text} AS value`)).rows[0]?.value as Record<string, unknown> | null,
  )
// Every normal request refuses a person whose account is in its period. Only this way still reaches own_closures and account_closure.
export const resting = (t: TestSystem, who: Person, text: string) =>
  t.app.entry(async (tx) => {
    await tx.execute(`SELECT set_config('cf.credential',${quoted(who)},true)`)
    return (await tx.execute(`SELECT ${text} AS value`)).rows[0]?.value as Record<string, unknown> | null
  })
export async function change(
  t: Pick<TestSystem, 'app' | 'admin'>,
  who: Person,
  team: string,
  cmd: object,
  proof: string | null = null,
) {
  const { rows } = await t.admin.query<{ stamp: string; revision: number }>(
    'SELECT app.org_stamp(m) AS stamp,o.revision FROM app.membership m JOIN app.organization o ON o.id=m.organization_id WHERE m.user_id=$1 AND o.id=$2',
    [who.subject, team],
  )
  // As in every command of an organization the credential names the access stamp. The refund checks it.
  return call(
    t,
    { ...who, ...(rows[0] && { expectedAccess: rows[0].stamp }) },
    `app.closure_change(${quoted(team)},${quoted(rows[0]?.stamp ?? '-')},${rows[0]?.revision ?? 0},${quoted(cmd)}::jsonb,${quoted(proof)})`,
  )
}
export const visible = (t: TestSystem, who: Person) =>
  t.app.write(who, async (tx) =>
    (await tx.execute('SELECT site,writable FROM app.sites(NULL)')).rows.map((r) => [
      r.site,
      r.writable,
    ]),
  )
export const hash = 'a'.repeat(64)
