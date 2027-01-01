import { globSync } from 'node:fs'
import type { RepositoryIntegration } from '@crawlfoundry/core/repository'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { agentServer, type Program } from '../agent.ts'
import type { Connected, Prepared } from '../capabilities/prepared.ts'
import { exampleRates } from '../keyword-orders.ts'
import type { TestSystem } from '../setup.ts'
import { playedSupplier } from './market-channel-fixture.ts'

// A program that may do everything, on a website that holds all rows the examples of the
// capabilities name (tests/capabilities).
type Tool = (typeof capabilities.tools)[number]
type Use = { tool: Tool; way: string; use: (typeof capabilities.capabilities)[number] }
export const uses: Use[] = capabilities.tools.flatMap((tool) =>
  [...tool.uses].map(([way, use]) => ({ tool, way, use })),
)
export async function filledProgram(t: TestSystem) {
  const { a: site, org, customerA: customer, owner } = t.fixture
  const keywordRates = exampleRates({ channel: 'selfhost' })
  const server = await agentServer(t, {
    providers: {
      ...{ keywordRates, marketSupplier: playedSupplier(t) },
      visibility: { local: true, maximumCents: 0, model: 'sample', port: 65000 },
    },
    github: {
      integration: {} as RepositoryIntegration,
      reader: {
        listFiles: () =>
          Promise.resolve({ base: 'a'.repeat(40), paths: ['web/index.html'], truncated: false }),
        readFiles: () => Promise.resolve([]),
      },
    },
  })
  const names = globSync('../capabilities/*.ts', { cwd: import.meta.dirname }).sort()
  const parts = await Promise.all(
    names
      .filter((name) => !name.endsWith('prepared.ts') && !name.endsWith('.test.ts'))
      .map(async (name) => {
        const url = new URL(name.replaceAll('\\', '/'), import.meta.url)
        return (await import(url.href)) as {
          prepare?: (t: Prepared) => Promise<void>
          connected?: (t: Connected) => Promise<void>
        }
      }),
  )
  const prepared = { admin: t.admin, app: t.app, owner, site, org, customer }
  for (const { prepare } of parts) await prepare?.(prepared)
  // One connection may ask 300 times a minute.
  let program: Program = await server.connect('mcp')
  let room = 200
  const first = program
  for (const { connected } of parts)
    await connected?.({
      ...{ ...prepared, worker: t.worker, programFor: () => first },
      ...{ origin: server.origin, keywordRates },
    })
  async function call(name: string, args: object) {
    if (room-- === 0) [program, room] = [await server.connect('mcp'), 200]
    return server.call(program, name, args)
  }
  return {
    server,
    call,
    ask: ({ tool, way, use }: Use, input: object) =>
      call(tool.name, {
        ...(use.reach === 'site' && { site }),
        ...(tool.choice && { [tool.choice]: way }),
        ...input,
      }),
    [Symbol.asyncDispose]: () => server.close(),
  }
}
