// Whoever reaches the database as the server, but without a sign-in or with a forged one,
// gets nothing out of purchases, budgets and schedules (docs/adr/0020-agent-access.md).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { digest } from '@crawlfoundry/core'
import { bind, listScopes, sqlState, type Principal } from '@crawlfoundry/database'
import { origin } from '../agent.ts'
import { buying, selfHosted } from '../purchases.ts'

type Routine = { name: string; args: string[]; types: string[]; program: boolean }
// Every function that the server may call and that decides about programs and their budgets
// (program), or about purchases of people. A new one is part of this test without being named.
const programs = [
  'agent_(offer|order|buyer|purchase|budget|shares)|lock_approval|grant_mandate|newest_mandate',
  'connection_owner|current_connection|buying_connection|grant_marker|person_or_grant|acts_in',
  'catalog_reader',
].join('|')
const buyers = 'lock_purchase|lock_buyer|canBuy|session_digest|check_member'
const routines = `SELECT n.nspname||'.'||p.proname AS name,p.prosrc ~ '${programs}' AS program,
   coalesce(p.proargnames[1:p.pronargs],'{}') AS args,
   ARRAY(SELECT format_type(x.t,NULL) FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY x(t,i) ORDER BY x.i) AS types
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname IN ('app','billing','data','jobs') AND p.prorettype<>'trigger'::regtype
   AND has_function_privilege('cf_app',p.oid,'EXECUTE') AND p.prosrc ~ '${programs}|${buyers}' ORDER BY 1`

// Of the first kind these say "nothing" or "no" instead of refusing. All others refuse.
const quiet = [
  ...['app.connection_websites', 'app.current_connection', 'app.identity', 'app.sites'],
  'app.open_connection',
  ...[
    'app.catalog_reader',
    'app.grant_allows',
    'app.grant_opens_team',
    'app.may_manage',
    'app.preferences',
    'app.site_market',
  ],
  ...['data.crawl_durations', 'data.crawl_settings', 'data.market_manager', 'data.may_crawl'],
  ...['data.could_run', 'data.index_ping_addresses', 'data.index_ping_state'],
  ...['data.read_chrome_speed', 'data.read_chrome_pages', 'data.reported_pages'],
  'data.read_site_comparison',
  ...['data.received_audits', 'data.continue_visibility', 'jobs.agent_offer_place', 'jobs.crawl_live'],
  ...['app.own_budget', 'data.ai_check_shared', 'data.document_shared', 'data.lends'],
  ...['data.measure_manager', 'data.visibility_open', 'jobs.area_schedule_row'],
  ...['jobs.area_schedules', 'jobs.run_entries'],
  ...['app.granted_areas', 'jobs.manages_schedules', 'jobs.market_series_page'],
  ...['jobs.check_entries', 'jobs.review_answer_order', 'billing.supplier_shown'],
  // Writes a line for a connection, and none without one.
  'app.note_call',
  // A timer of the server, which has no sign-in. Nothing is waiting here.
  'jobs.settle_visibility_batch',
]

await test('purchases, budgets and schedules answer nobody without a real sign-in', async () => {
  await using resources = new AsyncDisposableStack()
  const installation = await selfHosted(resources)
  const t = await buying(resources, installation)
  const { owner, org, a, customerA } = t.fixture
  assert.ok(owner.kind === 'session')
  await t.admin.query(
    `INSERT INTO app.grant_opening(area,need,feature) SELECT 'automation',n,f
     FROM unnest(ARRAY['read','write','run']) n,unnest(ARRAY['','keywords']) f ON CONFLICT DO NOTHING`,
  )
  // One purchase that was paid, one preview, one open question and one schedule.
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const paid = await t.buy(program, ['blumen'])
  const offered = await t.preview(program, { keywordIds: await t.add(['rosen']) })
  const asking = await t.buy(await t.server.connect('mcp'), ['tulpen'])
  const signed = (area: string): Principal =>
    ({
      ...{ kind: 'mcp', digest: digest(program.token), client: '', area, right: 'buy' },
      resource: new URL(program.address, origin).href,
    }) as Principal
  const plan = await t.people.preview({ actor: signed('automation'), site: a }, 'automation.schedule', {
    ...{ tool: 'tracking', rhythm: { frequency: 'daily', timeOfDay: '06:00', timezone: 'UTC' } },
  })
  const { scheduleId } = await t.confirm(program, plan.previewId)
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope && scheduleId && paid.state === 'accepted' && asking.approval)

  const known: Record<string, unknown> = {
    ...{ w: a, site: a, target: a, team: org, org, client: customerA, customer: customerA },
    ...{ key_id: program.connection.id, offer_id: offered.previewId, n: asking.approval.number },
    ...{ sid: scheduleId, who: owner.subject, subject: owner.subject, buyer: owner.subject },
    ...{ action: 'pause', offer: JSON.stringify({ kind: 'keywords.data', quotes: [], needs: [] }) },
  }
  const usual = (type: string) =>
    type === 'uuid'
      ? a
      : type === 'jsonb'
        ? '{}'
        : type.endsWith('[]')
          ? '{}'
          : type === 'boolean'
            ? true
            : type === 'text'
              ? 'test'
              : type === 'bigint'
                ? Date.now()
                : 1
  // bound: the caller sets everything the server would set, also a purchase it claims to make.
  const call = (credential: object | null, bound: boolean, { name, args, types }: Routine) =>
    t.app.entry(async (tx) => {
      if (bound) {
        await bind(tx, scope, 'read')
        await tx.execute(sql`SELECT set_config('cf.action','start',true),
          set_config('cf.agent_purchase',${paid.previewId},true)`)
      }
      if (credential)
        await tx.execute(sql`SELECT set_config('cf.credential',${JSON.stringify(credential)},true)`)
      const values = types.map(
        (type, i) => sql`${known[args[i] ?? ''] ?? usual(type)}::${sql.raw(type)}`,
      )
      const { rows } = await tx.execute(
        sql`SELECT x::text AS answer FROM ${sql.raw(name)}(${sql.join(values, sql`,`)}) x`,
      )
      return rows.map(({ answer }) => answer)
    })
  // What all this is about, to see that nothing changed.
  const stored = async () => {
    const { rows } = await t.admin.query<{ state: unknown }>(
      `SELECT jsonb_build_array(
         (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM jobs.agent_offer o),
         (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.source,o.order_id) FROM jobs.agent_order o),
         (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM app.grant_mandate m),
         (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.id) FROM app.access_grant g),
         (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM jobs.automation_schedule s),
         (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM jobs.automation_run r),
         (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM jobs.keyword_order k)) AS state`,
    )
    return rows[0]?.state
  }
  const { rows: all } = await t.admin.query<Routine>(routines)
  // An empty list names the website the caller asked for, nothing else.
  const nothing = [null, 'false', '{}', '[]', `{"items": [], "total": 0, "workspaceId": "${a}"}`]
  const answers = async (credential: object | null, bound = true) => {
    const found: string[] = []
    for (const routine of all) {
      const { name, program: strict } = routine
      const result = await call(credential, bound, routine).catch((error: unknown) => sqlState(error))
      const empty = Array.isArray(result) && result.every((value) => nothing.includes(value as string))
      // Any other error means that it got past the check.
      if (result !== '42501' && !(empty && (!strict || quiet.includes(name)))) found.push(name)
    }
    return found
  }
  const before = await stored()
  const forged = {
    'no sign-in': null,
    'the name of a schedule': {
      kind: 'schedule',
      scheduleId,
      runId: scheduleId,
      subject: owner.subject,
    },
    'no kind of sign-in': { subject: owner.subject },
    'a session that does not exist': { ...owner, sessionId: randomUUID() },
    'a token that does not exist': { ...signed('automation'), digest: digest('test') },
    'no token': { kind: 'api', area: 'keywords', right: 'buy' },
  }
  // With everything set that the server would set, and with nothing at all.
  for (const [label, credential] of Object.entries(forged))
    for (const bound of [true, false]) {
      // They only tell people in the browser from programs. The order and the row security
      // behind them ask for more.
      const channel = ['data.may_crawl', 'data.document_shared']
      const found = (await answers(credential, bound)).filter((name) => !channel.includes(name))
      assert.deepEqual(found, [], label)
    }
  assert.deepEqual(await stored(), before)

  // The same calls with a real sign-in: the refusals above are not about the arguments.
  const real = new Set([...(await answers(signed('keywords'))), ...(await answers(owner))])
  const entries = [
    ...['app.confirm_mandate', 'app.connection_budget', 'app.payer_now', 'app.set_mandate'],
    ...['jobs.save_agent_offer', 'jobs.agent_offer_place', 'jobs.take_agent_offer'],
    ...['jobs.agent_purchase_done', 'jobs.ask_agent_approval', 'jobs.agent_budget'],
    ...['jobs.agent_approvals', 'jobs.price_agent_approval', 'jobs.take_agent_approval'],
    ...['jobs.decline_agent_approval', 'jobs.connection_purchases', 'jobs.automation_schedule_get'],
    ...['jobs.create_automation_schedule', 'jobs.claim_automation_slot', 'billing.purchase_cover'],
  ]
  assert.deepEqual(
    entries.filter((name) => !real.has(name)),
    [],
  )
})
