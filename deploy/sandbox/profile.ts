import { z } from 'zod'
import type { Installation } from '../config.ts'
import { ComputerPackage } from '../manifest.ts'

// Validate the effective Compose model, including the merged overlays, before
// replacing any service. Only the broker gets the repository credential.
const secrets = z.array(z.object({ source: z.string(), target: z.string() }))
const githubMount = z.object({
  type: z.literal('bind'),
  source: z.literal('/run/cf-github'),
  target: z.literal('/run/cf-github'),
})
const github = z.object({
  command: z.tuple([z.literal('src/github.mjs')]),
  user: z.literal('10001:10001'),
  read_only: z.literal(true),
  cap_drop: z.tuple([z.literal('ALL')]),
  security_opt: z.tuple([z.literal('no-new-privileges:true')]),
  environment: z.strictObject({
    CF_GITHUB_APP: z.literal('1'),
    CF_GITHUB_READ_ONLY: z.literal('1'),
    CF_ORIGIN: z.url(),
    CF_EPOCH: z.uuid(),
  }),
  networks: z.strictObject({ 'github-egress': z.null() }),
  secrets: z.tuple([
    z.object({ source: z.literal('github-app'), target: z.literal('/run/secrets/github-app') }),
  ]),
  volumes: z.tuple([githubMount.extend({ read_only: z.literal(false).optional() })]),
  privileged: z.literal(false).optional(),
  cap_add: z.never().optional(),
  ports: z.never().optional(),
})
const app = z.object({
  environment: z.object({ CF_GITHUB_APP: z.literal('1'), CF_REPOSITORY_SOCKET: z.literal('1') }),
  networks: z.object({ 'github-egress': z.never().optional() }),
  group_add: z.tuple([z.literal('10001')]),
  secrets: secrets.refine((rows) =>
    rows.every((s) => s.source !== 'github-app' && s.target !== '/run/secrets/github-app'),
  ),
  volumes: z
    .array(z.object({ source: z.string(), target: z.string() }).loose())
    .refine(
      (rows) =>
        rows.some((v) => githubMount.extend({ read_only: z.literal(true) }).safeParse(v).success) &&
        rows.every((v) => !v.source.endsWith('/github-app') && v.target !== '/run/secrets/github-app'),
    ),
})
export function checkLabProfile(json: string, repository: boolean, installation?: Installation) {
  const agent = z.object({
    environment: z.strictObject({
      CF_DB_HOST: z.literal('postgres'),
      CF_EPOCH: z.uuid(),
      CF_TASK: z.literal('agent'),
      CF_COMPUTER_PACKAGE: z.union([z.literal(''), ComputerPackage]).optional(),
      CF_COMPUTER_SUBSCRIPTION: z.enum(['0', '1']).optional(),
      CF_AGENT_SLOTS: installation
        ? z.literal(String(installation.agentSlots ?? 2))
        : z
            .string()
            .regex(/^[1-8]$/)
            .optional(),
      CF_SERVICE_MODE: z.literal('selfhost'),
      CF_AGENT_KEY_MODE: z.literal('isolated'),
      CF_AGENT_SANDBOX: z.literal('firecracker'),
      ...(repository && { CF_REPOSITORY_SOCKET: z.literal('1') }),
    }),
    networks: z.strictObject({ 'agent-outbound': z.null(), state: z.null() }),
    secrets,
    volumes: z.array(
      z.object({
        type: z.enum(['bind', 'volume']),
        source: z.string(),
        target: z.string(),
        read_only: z.literal(true),
      }),
    ),
  })
  const model: unknown = JSON.parse(json)
  const { services } = z
    .object({
      services: z.object({
        agent,
        github: repository ? github : z.never().optional(),
        ...(repository && { app }),
      }),
    })
    .parse(model)
  const { secrets: agentSecrets, volumes } = services.agent
  if (
    agentSecrets
      .map((item) => item.source)
      .sort()
      .join(',') !== 'agent,agent-key' ||
    agentSecrets.some(({ source, target }) => target !== '/run/secrets/' + source) ||
    volumes.length !== (repository ? 3 : 2) ||
    !volumes.some(
      (v) => v.type === 'volume' && v.source === 'agent-catalog' && v.target === '/run/cf-catalog',
    ) ||
    volumes.some((v) => v.target !== '/run/cf-catalog' && v.type !== 'bind') ||
    !volumes.some((v) => v.source === '/run/cf-sandboxd/control' && v.target === '/run/cf-sandboxd') ||
    (repository && !volumes.some((v) => v.source === '/run/cf-repository' && v.target === v.source))
  )
    throw new Error('Review the isolated agent mounts')
  if (installation) {
    const epoch = z.literal(installation.epoch)
    const origin = z.literal(installation.origin)
    const labels = z.object({ 'io.crawlfoundry.repository': epoch })
    const image = z.literal(installation.images.CF_APP_IMAGE)
    const socket = z.object({
      type: z.literal('bind'),
      source: z.literal('/run/cf-repository'),
      target: z.literal('/run/cf-repository'),
      read_only: z.literal(false).optional(),
    })
    z.object({
      networks: z.object({
        'github-egress': z.object({
          external: z.literal(true),
          name: z.literal(installation.id + '-github-egress'),
        }),
      }),
      services: z.object({
        app: z.object({
          image,
          labels,
          restart: z.literal('no'),
          environment: z.object({
            CF_EPOCH: epoch,
            CF_ORIGIN: origin,
            CF_AGENT_KEY_MODE: z.literal('isolated'),
            CF_SERVICE_MODE: z.literal('selfhost'),
          }),
          volumes: z.array(z.unknown()).refine((rows) => rows.some((v) => socket.safeParse(v).success)),
        }),
        github: z.object({
          image,
          labels,
          environment: z.object({ CF_EPOCH: epoch, CF_ORIGIN: origin }),
        }),
        agent: z.object({
          image: z.literal(installation.images.CF_WORKER_IMAGE),
          labels,
          environment: z.object({ CF_EPOCH: epoch }),
        }),
      }),
    }).parse(model)
  }
}
