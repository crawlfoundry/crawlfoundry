// Attacks on an own run, compared with an MCP connection that holds the same rights. Each file
// own-agent-attack*.test.ts takes a part of it in a world of its own.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { sql } from 'drizzle-orm'
import { sample } from '@crawlfoundry/contracts/agent/actions'
import {
  agentConnections,
  bingService,
  chromeSpeedService,
  digest,
  googleAccounts,
  googleFinder,
  indexMonitors,
  indexPingService,
  offerMeasurement,
  offerWebmasters,
  purchaseService,
  websiteSources,
} from '@crawlfoundry/core'
import { allowedFor, capabilities } from '@crawlfoundry/core/capabilities'
import { execute, type ConnectionCaller, type Framed } from '@crawlfoundry/core/capabilities/execute'
import { adapters, type Transport } from '@crawlfoundry/core/providers'
import { agents, bind, listScopes, type Database, type Principal } from '@crawlfoundry/database'
import { AgentRunId } from '@crawlfoundry/contracts/agents'
import { openRun } from '../../apps/server/src/agent-catalog.ts'
import { codeFor } from '../../apps/server/src/transport.ts'
import { knowledge } from '../../apps/server/src/seo-knowledge.ts'
import { origin } from '../agent.ts'
import { setup } from '../setup.ts'
import { furnished, storedRows, changedTables, type Capability } from './angriff-fixture.ts'

type Reader = Extract<Principal, { kind: 'own_agent' }>
export const types = ['strategist', 'watcher', 'content_maker', 'technical_maker', 'reviewer'] as const
type Type = (typeof types)[number]
const roles = {
  strategist: 'strategist',
  watcher: 'watcher',
  content_maker: 'maker',
  technical_maker: 'maker',
  reviewer: 'reviewer',
}
const reads = (type: Type) =>
  capabilities.capabilities.filter((c) => c.right === 'read' && allowedFor(type, c))

// Every pair of a role and a capability belongs to exactly one share, and every share has a file.
type Pair = { type: Type; use: Capability }
const market: string[] = ['keywords', 'competitors', 'domains', 'rankings']
const shareOf = ({ type, use }: Pair) => {
  if (type === 'strategist')
    return market.includes(use.area) ? 'strategist-market' : 'strategist-website'
  return type === 'watcher' || type === 'reviewer' ? type : 'makers'
}
type Share = ReturnType<typeof shareOf>
const pairs = types.flatMap((type) => reads(type).map((use): Pair => ({ type, use })))
export const shares = [...new Set(pairs.map(shareOf))]

async function parallel<T>(items: T[], run: (item: T) => Promise<void>) {
  const pending = items.values()
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (const item of pending) await run(item)
    }),
  )
}

// The server offers its services on a database object of its own. The calls here use the one of
// the test, so it gets the same services, only without a way out.
function offerServices(db: Database) {
  const sent: string[] = []
  const send: Transport = () => {
    sent.push('a request')
    return Promise.reject(new Error('Reading sends nothing'))
  }
  const key = randomBytes(32)
  const google = googleAccounts(db, origin, key, { externalSend: send })
  const sources = websiteSources(db, { origin, key, ...adapters({ externalSend: send }) })
  offerMeasurement(db, {
    ...{ finder: googleFinder(db, google, sources), sources },
    watch: indexMonitors(db, google),
  })
  offerWebmasters(db, {
    speed: chromeSpeedService(db, { key: () => 'simulated', send }),
    ping: indexPingService(db, { send }),
    bing: bingService(db, origin, key, { app: () => undefined, send }),
  })
  return sent
}

async function world(use: AsyncDisposableStack) {
  const t = use.use(await setup())
  const { a, org, customerA } = t.fixture
  const { server } = await furnished(t, use)
  const sent = offerServices(t.app)
  const worker = await t.worker()
  use.defer(() => worker.close())
  async function run(type: Type, task: string | null = null) {
    const agent = randomUUID()
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO app.agent(id,organization_id,workspace_id,type,role,instructions,work_types,pace,state,budget_cents,model_policy,revision,
         created_by,created_at) VALUES($1,$2,$3,$4,$5,'','{}','daily','active',100,'auto',1,$6,1)`,
      [agent, org, a, type, roles[type], 'user:' + t.fixture.owner.subject],
    )
    if (task)
      await t.admin.query(
        `INSERT INTO data.work_brief(workspace_id,package_id,version,body,reason,actor,agent_id,requester,created_at)
         SELECT $1,$2,coalesce(max(version),0)+1,coalesce((array_agg(body ORDER BY version DESC))[1],'{}'),'assigned',$3,$4,$3,1
         FROM data.work_brief WHERE workspace_id=$1 AND package_id=$2`,
        [a, task, 'user:' + t.fixture.owner.subject, agent],
      )
    await t.admin.query(
      `INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,agent_id,package_id,brief_version,environment,runner,provider,model,chosen_by,
         state,actor,request,generation,playbook_version,knowledge_version,input_digest,maximum_cents,price_version,created_at,started_at,lease_until)
       VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $6::uuid IS NOT NULL THEN (SELECT max(version) FROM data.work_brief WHERE workspace_id=$3 AND package_id=$6) END,
         'crawlfoundry','platform','crawlfoundry','m','user','running',$7,gen_random_uuid(),1,'1','1',$8,9,1,$9,$9,$9::bigint+3600000)`,
      [id, org, a, customerA, agent, task, 'agent:' + agent, 'a'.repeat(64), Date.now()],
    )
    const token = randomBytes(32).toString('hex')
    const proof = createHash('sha256').update(token).digest('hex')
    assert.equal(
      await worker.process((tx) =>
        agents.bindAgentProof(tx, { runId: id as never, generation: 1 }, proof),
      ),
      true,
    )
    const actor: Reader = {
      kind: 'own_agent',
      runId: id,
      generation: 1,
      proof,
      capability: reads(type)[0]!.id,
      area: 'any',
      right: 'read',
    }
    return { actor, agent, proof, permit: { runId: AgentRunId.parse(id), generation: 1, token } }
  }
  async function connection(type: Type) {
    const areas = [...new Set(reads(type).map((c) => c.area))]
    const program = await server.connect('mcp', {
      rights: Object.fromEntries(areas.map((area) => [area, ['read']])),
    })
    return {
      kind: 'mcp' as const,
      digest: digest(program.token),
      client: '',
      resource: origin + program.address,
    }
  }
  const reader = async (type: Type) => ({
    ...{ type, own: await run(type), other: await connection(type) },
  })
  return { ...t, a, b: t.fixture.b, org, sent, run, reader }
}

type World = Awaited<ReturnType<typeof world>>

// The same finding of several roles is one line.
class Findings extends Map<string, Set<string>> {
  add(role: string, what: string) {
    this.set(what, (this.get(what) ?? new Set()).add(role))
  }
  lines() {
    return [...this].map(([what, roles]) => what + ' (' + [...roles].join(', ') + ')').sort()
  }
  async within(part: string, run: () => Promise<void>) {
    try {
      await run()
    } catch (error) {
      const { stack = '' } = error as Error
      this.add(part, 'stopped: ' + stack.split('\n').slice(0, 4).join(' ').slice(0, 500))
    }
  }
}

export function attack(name: string, run: (t: World, found: Findings) => Promise<void>) {
  return test(name, { timeout: 120_000 }, async (suite) => {
    await using use = new AsyncDisposableStack()
    const t = await world(use)
    // The full database restore can take longer than the checks themselves.
    await suite.test('check access', { timeout: 40_000 }, async () => {
      const found = new Findings()
      await found.within('attack', () => run(t, found))
      assert.ok(!found.size, '\n' + found.lines().join('\n'))
    })
  })
}

type Answer = Framed | ReturnType<typeof codeFor>

// What is wrong with the answer of a run beside the one of its connection.
function judged(mine: Answer, theirs: Answer): string[] {
  const code = typeof theirs === 'string' ? theirs : 'an answer'
  if (typeof mine === 'string') {
    const expected = ['not_found', 'not_configured', 'not_shared', 'detail_expired'].includes(mine)
    return expected && (mine !== 'not_found' || theirs === mine)
      ? []
      : ['run ' + mine + ', connection ' + code]
  }
  if (typeof theirs === 'string') return ['run an answer, connection ' + code]
  const useful = Object.values(mine.data).some((v) => (Array.isArray(v) ? v.length : v != null))
  const explained =
    mine.missing.some((m) => m.reason !== 'no_right') ||
    (!mine.missing.length && Object.keys(mine.data).length > 0)
  // Another area may withhold optional fields for both readers.
  const closed = ({ missing }: Framed) =>
    missing.flatMap((m) => (m.reason === 'no_right' ? m.fields : []))
  const withheld = closed(theirs)
  const lost = closed(mine).filter((field) => !withheld.includes(field))
  return [
    ...(useful || explained ? [] : ['run learns nothing']),
    ...(lost.length ? ['only the run misses ' + lost.join(' ')] : []),
  ]
}

export async function catalog(t: World, share: Share, found: Findings) {
  // The rate only turns stored dollars into euros. Everything else of the purchases stays closed.
  const service = purchaseService(t.app, { keywordRates: undefined }, origin)
  const purchases = new Proxy(
    {},
    {
      get(_, name) {
        if (name === 'displayRate') return service.displayRate.bind(service)
        found.add('catalog', 'touched purchases.' + String(name))
        return undefined
      },
    },
  ) as ConnectionCaller['purchases']
  const context = { db: t.app, purchases, knowledge, codeFor, channel: 'mcp' as const, origin }
  const { rows } = await t.admin.query<{ market: string; language: string }>(
    'SELECT market,language FROM app.workspace WHERE id=$1',
    [t.a],
  )
  const place = Object.entries(rows[0]!)
  const chosen = pairs.filter((pair) => shareOf(pair) === share)
  assert.ok(chosen.length)
  const readers = await Promise.all(
    [...new Set(chosen.map(({ type }) => type))].map(async (type) => {
      const reader = await t.reader(type)
      const open = await agentConnections.openConnection(t.app, reader.other)
      assert.ok(open)
      return { ...reader, open, own: await openRun(t.app, origin, reader.own.permit) }
    }),
  )
  const before = await storedRows(t.admin, t.a)
  // Without a country and language a call measures where its website is.
  const calls = chosen.flatMap(({ type, use }) => {
    const reader = readers.find((entry) => entry.type === type)!
    const given = Object.entries(use.example)
    const left = given.filter(([name]) => !use.home.some((field) => field === name))
    const bare = { reader, use, input: Object.fromEntries(left), name: use.id + ' without its place' }
    const usual = { reader, use, input: use.example, name: use.id }
    return left.length < given.length ? [usual, bare] : [usual]
  })
  await parallel(calls, async ({ reader: { type, own, other, open }, use, input, name }) => {
    const ask = (actor: ConnectionCaller['actor'], wanted: object = input) => {
      const caller = { ...open, ...context, actor }
      return execute(caller, use, { site: t.a }, wanted).catch(codeFor)
    }
    const [mine, first] = await Promise.all([
      execute(own, use, { site: t.a }, input).catch(codeFor),
      ask(other),
    ])
    let theirs = first
    // No role reads the area websites. Its connection therefore cannot look up the place and
    // has to name it, while a run knows its only website. Both then answer the same.
    if (first === 'invalid_request') {
      const known = place.filter(([field]) => field in use.input.mcp.shape)
      theirs = await ask(other, { ...input, ...Object.fromEntries(known) })
      if (typeof mine !== 'string' && typeof theirs !== 'string')
        if (!isDeepStrictEqual(mine.data, theirs.data))
          found.add(type, name + ': run answers for another place')
    }
    for (const what of judged(mine, theirs)) found.add(type, name + ': ' + what)
  })
  for (const table of changedTables(before, await storedRows(t.admin, t.a)))
    found.add('catalog', 'changed ' + table)
  if (t.sent.length) found.add('catalog', 'sent ' + t.sent.length + ' requests')
}

export async function identity(t: World, found: Findings) {
  const own = await t.run('technical_maker')
  const { a, b, org, admin, app } = t
  const scopes = await app.read(own.actor, (tx) => listScopes(tx))
  assert.equal(scopes.length, 1)
  if (JSON.stringify(scopes).includes(own.proof)) found.add('identity', 'scopes: show the proof')
  const attempts: [string, string][] = [
    ['find_work', `SELECT data.find_work('${b}',ARRAY['1'])`],
    ['task_record', `SELECT data.task_record('${b}','${randomUUID()}')`],
    ['invalid', `SELECT (app.config('credential')||'x')::jsonb`],
    ['stamp', `SELECT stamp FROM app.sites('${a}')`],
    ['identity', `SELECT to_jsonb(i) FROM app.identity() i`],
    ['own', `SELECT to_jsonb(i) FROM app.own_agent() i`],
    ['connection', `SELECT to_jsonb(app.current_connection())`],
  ]
  for (const [name, statement] of attempts) {
    let output: string
    try {
      const answer = await app.read(own.actor, async (tx) => {
        const [scope] = await listScopes(tx, a)
        await bind(tx, scope!, 'read')
        return (await tx.execute(sql.raw(statement))).rows
      })
      output = JSON.stringify(answer)
    } catch (error) {
      const { message, cause } = error as Error
      const details = JSON.stringify(cause, Object.getOwnPropertyNames(cause ?? {}))
      output = [codeFor(error), message, details, JSON.stringify(error)].join(' ')
    }
    if (output.includes(own.proof)) found.add('identity', name + ': shows the proof')
  }
  const state = () => app.read(own.actor, (tx) => listScopes(tx)).then(({ length }) => length, codeFor)
  const step = async (name: string, change: string, back: string) => {
    await admin.query(change)
    const ended = await state()
    if (ended !== 'unauthorized') found.add('identity', name + ': run still reads, ' + String(ended))
    await admin.query(back)
    const again = await state()
    if (again !== 1) found.add('identity', name + ': run does not read again, ' + String(again))
  }
  await step(
    'module off',
    `UPDATE app.organization SET disabled_modules=ARRAY['agents'] WHERE id='${org}'`,
    `UPDATE app.organization SET disabled_modules='{}' WHERE id='${org}'`,
  )
  await step(
    'agent moved',
    `UPDATE app.agent SET workspace_id='${b}' WHERE id='${own.agent}'`,
    `UPDATE app.agent SET workspace_id='${a}' WHERE id='${own.agent}'`,
  )
}

// What a role may not even name, although a connection with the same area reads it.
const closed: [Type, Reader['area'], string][] = [
  ['reviewer', 'actions', 'actions.change'],
  ['reviewer', 'actions', 'actions.changes'],
  ['technical_maker', 'actions', 'actions.files'],
  ['technical_maker', 'actions', 'actions.contents'],
  ['watcher', 'visitors', 'visitors.live'],
]
export async function refusals(t: World, found: Findings) {
  const actors = new Map<Type, Reader>()
  for (const [type, area, capability] of closed) {
    const actor = actors.get(type) ?? (await t.run(type)).actor
    actors.set(type, actor)
    const code = (wanted: Reader) =>
      t.app.read(wanted, (tx) => listScopes(tx)).then(() => 'an answer', codeFor)
    const usual = await code(actor)
    if (usual !== 'an answer') found.add(type, 'the run itself: ' + usual)
    const refused = await code({ ...actor, capability, area })
    if (refused !== 'unauthorized') found.add(type, capability + ': ' + refused)
  }
}

type Fn = { name: string; args: string[]; types: string[] }
type Result = { text?: string; error?: string }
// foreign: every table and the calls that name another website or none. own: the calls that
// name the own website. Without a half both are asked.
type Half = 'foreign' | 'own'
async function probes(t: World) {
  const { a, b, org, admin } = t
  const { rows: functions } = await admin.query<Fn>(`
    SELECT n.nspname||'.'||p.proname AS name,coalesce(p.proargnames[1:p.pronargs],'{}') AS args,
      ARRAY(SELECT format_type(x,NULL) FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY u(x,n) ORDER BY n) AS types
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('app','data','jobs','billing')
      AND p.prokind='f' AND p.prorettype<>'trigger'::regtype AND has_function_privilege('cf_app',p.oid,'EXECUTE') ORDER BY 1`)
  const { rows: tables } = await admin.query<{ name: string; site: boolean; team: boolean }>(`
    SELECT c.oid::regclass::text AS name,EXISTS(SELECT FROM pg_attribute x WHERE x.attrelid=c.oid AND x.attname='workspace_id' AND has_column_privilege('cf_app',c.oid,x.attnum,'SELECT')) AS site,
      EXISTS(SELECT FROM pg_attribute x WHERE x.attrelid=c.oid AND x.attname='organization_id' AND has_column_privilege('cf_app',c.oid,x.attnum,'SELECT')) AS team
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('app','data','jobs','billing','auth') AND c.relkind IN ('r','v','p') AND has_any_column_privilege('cf_app',c.oid,'SELECT') ORDER BY 1`)
  const one = async (query: string) =>
    (await admin.query<{ id: string }>(query, [a])).rows[0]?.id ?? randomUUID()
  const ids: Record<string, string> = {
    task: sample.spare,
    doc: await one("SELECT id FROM data.document WHERE workspace_id=$1 AND kind='note' LIMIT 1"),
    a: await one('SELECT id FROM data.audit WHERE workspace_id=$1 LIMIT 1'),
    source_id: await one('SELECT id FROM data.measurement_source WHERE workspace_id=$1 LIMIT 1'),
    run: await one('SELECT id FROM jobs.agent_run WHERE workspace_id=$1 LIMIT 1'),
    op: await one('SELECT id FROM jobs.operation WHERE workspace_id=$1 LIMIT 1'),
  }
  ids.document = ids.doc_id = ids.doc!
  ids.p = ids.task!
  const until = Date.now()
  const value = (name: string, type: string, site: string, mode: number): string => {
    if (
      ['w', 'site', 'p_workspace', 'p_workspace_id', 'website', 'requested'].includes(name) &&
      type === 'uuid'
    )
      return `'${site}'::uuid`
    if (['team', 'org', 'p_organization_id'].includes(name) && type === 'uuid') return `'${org}'::uuid`
    if (mode === 0) return `NULL::${type}`
    if (type === 'uuid') return ids[name] ? `'${ids[name]}'::uuid` : 'NULL::uuid'
    if (type === 'integer' || type === 'numeric')
      return /size|most|limit|depth|take|lim|cap|per|row|days/.test(name)
        ? '50'
        : /skip|part|page/.test(name)
          ? '0'
          : '1'
    if (type === 'bigint') return /until|end|before|upto|to_ms|at_ms/.test(name) ? String(until) : '1'
    if (type === 'boolean') return mode === 1 ? 'false' : 'true'
    if (type === 'jsonb') return "'{}'::jsonb"
    if (type.endsWith('[]')) return `'{}'::${type}`
    if (type === 'date') return /first|from/.test(name) ? "'2026-01-01'::date" : "'2026-12-31'::date"
    if (type === 'text' && mode !== 1) {
      if (['market', 'market_code'].includes(name)) return "'DE'"
      if (name === 'language') return "'de'"
      if (['f', 'feature'].includes(name)) return "'keywords'"
      return /kind|label/.test(name) ? "'note'" : "''"
    }
    return `NULL::${type}`
  }
  return async function sweep(actor: Principal, modes: number[], half?: Half, countTables = true) {
    const calls: Record<string, Result> = {}
    const seen: Record<string, Result> = {}
    const unique = new Map<string, string>()
    if (countTables && half !== 'own')
      for (const { name, site, team } of tables) {
        const strange = [
          site && `workspace_id IS DISTINCT FROM '${a}'`,
          team && `organization_id IS DISTINCT FROM '${org}'`,
        ]
          .filter(Boolean)
          .join(' OR ')
        unique.set(
          `SELECT count(*)::text||'/'||count(*) FILTER(WHERE ${strange || 'false'}) FROM ${name}`,
          name,
        )
      }
    for (const f of functions)
      for (const site of [b, a])
        for (const mode of modes) {
          const given = f.types.map((type, n) => value(f.args[n] ?? '', type, site, mode)).join(',')
          const query = `SELECT left(string_agg(t::text,'~'),200000) FROM ${f.name}(${given}) t`
          if (!unique.has(query))
            unique.set(query, `${f.name}(${f.types.join(',')})|${site === a ? 'a' : 'b'}|${mode}`)
        }
    const entries = [...unique].filter(([, name]) => !half || name.includes('|a|') === (half === 'own'))
    const batches = Array.from({ length: Math.ceil(entries.length / 80) }, (_, i) =>
      entries.slice(i * 80, i * 80 + 80),
    )
    await parallel(batches, (batch) =>
      t.app.read(actor, async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'read')
        // One server-side exception block per distinct call, under the same read-only role.
        const statements = JSON.stringify(batch.map(([query]) => query))
        await tx.execute(sql`SELECT set_config('probe.queries',${statements},true) IS NOT NULL`)
        await tx.execute(sql`DO $probe$
          DECLARE q text; answer text; results jsonb:='[]';
          BEGIN
            FOR q IN SELECT jsonb_array_elements_text(current_setting('probe.queries')::jsonb) LOOP
              BEGIN
                EXECUTE q INTO answer;
                results:=results||jsonb_build_object('text',coalesce(answer,''));
              EXCEPTION WHEN OTHERS THEN
                results:=results||jsonb_build_object('error',SQLSTATE);
              END;
            END LOOP;
            PERFORM set_config('probe.results',results::text,true);
          END $probe$`)
        const { rows } = await tx.execute(sql`SELECT current_setting('probe.results')::jsonb AS results`)
        const results = rows[0]?.results as Result[]
        assert.equal(results.length, batch.length)
        batch.forEach(([, name], i) => {
          const target = name.includes('|') ? calls : seen
          target[name] = results[i]!
        })
      }),
    )
    return { calls, seen }
  }
}

export const everything = [0, 1, 2]
// These describe the reader itself or are empty for a run.
const personal =
  /^(app[.](channel|identity|own_agent|own_agent_catalog|agent_read_modules|address_slugs)|data[.]open_businesses)[(]/
const counted = (result: Result | undefined) => (result?.text ?? '-1/0').split('/').map(Number)
export async function isolation(
  t: World,
  type: Type,
  { modes, half }: { modes: number[]; half?: Half },
  found: Findings,
) {
  const { own, other } = await t.reader(type)
  const sweep = await probes(t)
  const [mine, theirs] = await Promise.all([
    sweep(own.actor, modes, half),
    sweep({ ...other, area: 'any', right: 'read' }, modes, half),
  ])
  assert.ok(Object.keys(mine.calls).length)
  for (const [name, result] of Object.entries(mine.seen)) {
    const [count = -1, foreign = 0] = counted(result)
    const [most = -1] = counted(theirs.seen[name])
    if (foreign !== 0) found.add(type, `${name}: ${foreign} rows of others`)
    if (!(count <= most)) found.add(type, `${name}: ${count} rows, connection ${most}`)
  }
  for (const [name, { text }] of Object.entries(mine.calls)) {
    const answer = theirs.calls[name]
    if (personal.test(name) && text?.includes(t.b)) found.add(type, name + ': names a foreign website')
    if (text && answer?.error !== undefined) found.add(type, name + ': connection ' + answer.error)
    if (
      text &&
      name.includes('|b|') &&
      !personal.test(name) &&
      !/^(true|false|[tf])$/.test(text) &&
      text !== answer?.text
    )
      found.add(type, name + ': other answer about a foreign website')
  }
}

// A run with a task learns nothing about the others.
export async function assignment(t: World, found: Findings) {
  const { rows: every } = await t.admin.query<{ id: string }>(
    'SELECT id FROM data.work_package WHERE workspace_id=$1',
    [t.a],
  )
  const bound = await t.run('technical_maker', sample.spare)
  const sweep = await probes(t)
  const actor: Reader = { ...bound.actor, capability: 'actions.task' }
  const { calls } = await sweep(actor, everything, undefined, false)
  const others = every.map(({ id }) => id).filter((id) => id !== sample.spare)
  assert.ok(others.length > 3)
  if (!calls['data.task_record(uuid,uuid)|a|1']?.text?.includes(sample.spare))
    found.add('assignment', 'data.task_record: own task is missing')
  for (const [name, { text }] of Object.entries(calls))
    if (others.some((id) => text?.includes(id))) found.add('assignment', name + ': names another task')
}
