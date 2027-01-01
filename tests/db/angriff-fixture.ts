import { globSync } from 'node:fs'
import type { RepositoryIntegration } from '@crawlfoundry/core/repository'
import type { RepositoryReader } from '@crawlfoundry/core/repository-change'
import type { capabilities } from '@crawlfoundry/core/capabilities'
import { agentServer, toQuery, type Program } from '../agent.ts'
import type { Connected, Prepared } from '../capabilities/prepared.ts'
import { exampleRates } from '../keyword-orders.ts'
import type { TestSystem } from '../setup.ts'

export type Capability = (typeof capabilities.capabilities)[number]
const reader: RepositoryReader = {
  listFiles: () =>
    Promise.resolve({ base: 'a'.repeat(40), paths: ['web/index.html'], truncated: false }),
  readFiles: (_, __, paths) =>
    Promise.resolve(
      paths.map((path) => ({ path, content: '<title>Garten</title>', mode: '100644', type: 'blob' })),
    ),
}
// Website a with everything the examples of all capabilities name.
export async function furnished(t: TestSystem, use: AsyncDisposableStack) {
  const { a, org, customerA, owner } = t.fixture
  const keywordRates = exampleRates({ channel: 'selfhost' })
  const server = use.use(
    await agentServer(t, {
      providers: { keywordRates },
      github: { integration: {} as RepositoryIntegration, reader },
    }),
  )
  const prepares = await Promise.all(
    globSync('../capabilities/*.ts', { cwd: import.meta.dirname })
      .sort()
      .filter((name) => !name.endsWith('prepared.ts') && !name.endsWith('.test.ts'))
      .map(async (name) => {
        const url = new URL(name.replaceAll('\\', '/'), import.meta.url)
        return (await import(url.href)) as {
          prepare?: (t: Prepared) => Promise<void>
          connected?: (t: Connected) => Promise<void>
        }
      }),
  )
  const prepared = { admin: t.admin, app: t.app, owner, site: a, org, customer: customerA }
  for (const { prepare } of prepares) await prepare?.(prepared)
  const good = await server.connect('api')
  for (const { connected } of prepares)
    await connected?.({
      ...prepared,
      worker: t.worker,
      programFor: () => good,
      origin: server.origin,
      keywordRates,
    })
  // Calls a capability with its own example for a website.
  function ask(program: Program, use: Capability, site: string) {
    const input: Record<string, unknown> = use.example
    const { method, params } = use.rest
    const rest = Object.fromEntries(Object.entries(input).filter(([name]) => !params.includes(name)))
    const base = { connection: '', site: '/sites/' + site, organization: '/organizations/' + org }
    const path =
      '/api/v1' +
      base[use.reach] +
      use.rest.path.replaceAll(/\{(\w+)\}/g, (_, name: string) =>
        encodeURIComponent(input[name] as string),
      )
    return method === 'GET' || method === 'DELETE'
      ? server.rest(program, method, path + toQuery(rest))
      : server.rest(program, method, path, rest)
  }
  return { server, good, ask }
}

// Every stored row of a website as one mark per table. The log of the calls themselves and what the
// timers of the server go on with, whoever calls meanwhile, stay out.
const timed = [
  'app.grant_call',
  'data.visibility_answer',
  'data.visibility_recount',
  'jobs.visibility_batch',
]
export async function storedRows(admin: TestSystem['admin'], site: string) {
  const { rows: tables } = await admin.query<{ name: string }>(
    `SELECT c.oid::regclass::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     JOIN pg_attribute x ON x.attrelid=c.oid AND x.attname='workspace_id'
     WHERE n.nspname IN ('app','data','jobs','billing') AND c.relkind='r'
       AND c.oid::regclass::text<>ALL($1) ORDER BY 1`,
    [timed],
  )
  const marks = new Map<string, string>()
  for (const { name } of tables) {
    const { rows } = await admin.query<{ mark: string }>(
      `SELECT coalesce(string_agg(md5(r::text),',' ORDER BY md5(r::text)),'') AS mark FROM ${name} r WHERE workspace_id=$1`,
      [site],
    )
    marks.set(name, rows[0]?.mark ?? '')
  }
  return marks
}
export const changedTables = (before: Map<string, string>, after: Map<string, string>) =>
  [...before].filter(([name, mark]) => after.get(name) !== mark).map(([name]) => name)
