import { z } from 'zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { read, RequestError } from './api.ts'
import { actionClient, optional } from './action-client.ts'
import { usePage } from './context.ts'

// The own computer of an organization (docs/external-agent.md). Browser copy of
// the server's answer. Texts of a newer server never break the page.
export const ProgramId = z.enum(['claude', 'codex', 'gemini'])
export type ProgramId = z.infer<typeof ProgramId>
export const programs = {
  claude: { program: 'Claude Code', maker: 'Anthropic', plan: true },
  codex: { program: 'Codex', maker: 'OpenAI', plan: true },
  gemini: { program: 'Gemini CLI', maker: 'Google', plan: false },
} as const satisfies Record<ProgramId, { program: string; maker: string; plan: boolean }>
export const names = (program: ProgramId) => ({
  program: programs[program].program,
  maker: programs[program].maker,
})
const time = z.int().nonnegative()
const Computer = z.object({
  computerId: z.uuid(),
  platform: z.enum(['windows', 'macos', 'linux']),
  // The person who connected it. Null once that person has left.
  owner: z.object({ name: z.string().max(200), me: z.boolean() }).nullable(),
  program: ProgramId,
  version: z.string().max(40).nullable(),
  signIn: z.object({
    state: z.enum(['in', 'out', 'unknown']),
    method: z.enum(['subscription', 'key', 'other']).nullable().catch('other'),
  }),
  models: z.array(z.object({ id: z.string().max(100), label: z.string().max(100) })).max(50),
  // Only a limit names when work goes on.
  until: time.nullable(),
  lastSeenAt: time,
  // Active agents with a fixed model that this program does not offer.
  unsuited: time.catch(0),
  state: z
    .enum([
      'loading',
      'signed_out',
      'ready',
      'working',
      'limit',
      'outdated',
      'blocked',
      'preview',
      'error',
      'silent',
    ])
    .catch('error'),
})
export type Computer = z.infer<typeof Computer>
const command = z.string().min(1).max(500)
const ComputerView = z.object({
  organizationId: OrganizationId,
  canManage: z.boolean(),
  // Signing in with a subscription is a preview of the installation.
  subscription: z.boolean(),
  // The server knows its own package, so an own installation names its own.
  commands: z.object({ start: command, login: command, remove: command }),
  computer: Computer.nullable(),
})
export type ComputerView = z.infer<typeof ComputerView>
const Issued = z.object({ command, expiresAt: time })
export type Issued = z.infer<typeof Issued>

function useComputerRoute() {
  const { data, site } = usePage()
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const { send } = actionClient(data.identity.session, site, org?.accessRevision, () =>
    Promise.resolve(),
  )
  const path = '/organizations/' + site.organizationId + '/computer'
  return (rest: string, options: Parameters<typeof send>[1]) =>
    send(path + rest, { ...options, organization: true })
}

// `every` is short while a person waits in front of the terminal.
export function useComputerView(enabled: boolean, every = 30_000) {
  const { site, generation } = usePage()
  const send = useComputerRoute()
  return useQuery({
    queryKey: ['feature', generation, site.organizationId, site.accessRevision, 'computer'],
    queryFn: async ({ signal }) => {
      const view = await optional(read(send('', { signal }), ComputerView))
      if (view && view.organizationId !== site.organizationId) throw new RequestError('proxy')
      return { view }
    },
    enabled,
    // A server without the route is asked once.
    refetchInterval: (query) => (query.state.data?.view === null ? false : every),
    gcTime: 0,
    retry: false,
  })
}

export function useComputerCommands() {
  const cache = useQueryClient()
  const send = useComputerRoute()
  return {
    // The one-time code only returns to the caller. Never put it in a query.
    issue: (body: { program: ProgramId; language: string }, signal: AbortSignal) =>
      read(send('/code', { method: 'POST', body, signal }), Issued),
    disconnect: async (computerId: string) => {
      await read(send('', { method: 'DELETE', body: { computerId } }), z.unknown())
      await cache.invalidateQueries({ queryKey: ['feature'] })
    },
  }
}
