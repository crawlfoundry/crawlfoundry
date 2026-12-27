import { z } from 'zod'

export const SlugWindow = z.strictObject({
  nextChangeAt: z.int().positive(),
  correctionUntil: z.int().positive().nullable(),
})
export type SlugWindow = z.infer<typeof SlugWindow>

// Readable address parts (ADR 0010). A slug only selects. It never grants access.
// The migration address_slugs.sql keeps the same list in app.reserved_slug.
export const reservedSlugs = [
  'o',
  'w',
  'r',
  'api',
  'assets',
  'mcp',
  'oauth',
  'well-known',
  'health',
  'jobs',
  'new',
  'account',
  'operator',
  'invite',
  'login',
  'logout',
  'signup',
  'share',
  'admin',
  'settings',
  'help',
  'docs',
  'status',
  'static',
  'app',
  'www',
  'mail',
  'support',
  'billing',
  'pricing',
  'security',
  'legal',
  'null',
  'undefined',
  'crawlfoundry',
  'contextter',
] as const
const reserved = new Set<string>(reservedSlugs)

// 3 to 40 characters, starts with a letter, no leading, trailing or double hyphen.
export const OrgSlug = z
  .string()
  .min(3)
  .max(40)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  .refine((value) => !reserved.has(value))
  .brand<'OrgSlug'>()
export type OrgSlug = z.infer<typeof OrgSlug>
// Derived from the website's domain. Punycode labels keep their double hyphen.
export const WorkspaceSlug = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
  .brand<'WorkspaceSlug'>()
export type WorkspaceSlug = z.infer<typeof WorkspaceSlug>
// Per-scope sequence for runs, jobs, schedules, packages and documents. Not a secret.
export const AddressNumber = z.int().min(1).max(2147483647)
