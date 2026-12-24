import { z } from 'zod'

// Paths are relative to the repository, including any authorized root.
const unsafe =
  /(?:^|[/._-])(?:env|secrets?|credentials?|tokens?|private|passwords?|keys?|config|auth|id_rsa)(?:[/._-]|$)/i
// JSON also steers builds, packages and hosts. Only texts of the website count:
// files in a folder below "content", and never one that a tool reads by its name.
const tooling =
  /(?:^|\/)(?:package|composer|deno|lerna|nx|project|turbo|vercel|netlify|firebase|wrangler|[jt]sconfig[^/]*|(?:[^/]*[._-])?(?:lock|schema))\.json$/i
const contentFile = (path: string) =>
  /(?:^|\/)content\/(?:[^/]+\/)+[^/]+\.json$/.test(path) && !tooling.test(path)
// The largest file an agent may read or replace, in bytes.
export const fileLimit = (path: string) => (path.endsWith('.json') ? 49_152 : 16_384)
export const RepositoryPath = z
  .string()
  .max(240)
  .regex(
    /^(?:[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}\/){0,7}[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}\.(?:html?|css|m?js|jsx|tsx?|mdx?|vue|svelte|astro|txt|json)$/,
  )
  .refine((path) => !unsafe.test(path) && !path.includes('..'))
  .refine((path) => !path.endsWith('.json') || contentFile(path))
export const RepositoryPaths = z
  .array(RepositoryPath)
  .min(1)
  .max(16)
  .refine((paths) => new Set(paths.map((s) => s.toLowerCase())).size === paths.length)
export type RepositoryPaths = z.infer<typeof RepositoryPaths>

export const RepositorySelection = z.strictObject({
  repositoryId: z.int().positive(),
  revision: z.int().positive(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .refine((id) => !/^0+$/.test(id)),
  paths: RepositoryPaths,
})

export const RepositoryCheck = RepositorySelection.extend({
  kind: z.literal('html_canonical'),
  paths: RepositoryPaths.refine((paths) => paths.every((path) => /\.html?$/.test(path))),
})
export type RepositoryCheck = z.infer<typeof RepositoryCheck>
