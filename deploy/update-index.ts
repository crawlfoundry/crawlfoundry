import { z } from 'zod'
import { Release } from './manifest.ts'

export const StableIndex = z
  .strictObject({
    channel: z.literal('stable'),
    sequence: z.int().positive(),
    expiresAt: z.int().positive(),
    version: Release.shape.version.max(64).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
    platform: Release.shape.platform,
    schema: Release.shape.schema,
    predecessors: Release.shape.predecessors.min(1),
    automation: z.enum(['manual', 'patch', 'feature']),
    archive: z.strictObject({
      name: z.string().regex(/^crawlfoundry-\d+\.\d+\.\d+\.json\.gz$/),
      bytes: z
        .int()
        .positive()
        .max(64 * 1024 * 1024),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  })
  .refine((index) => index.archive.name === 'crawlfoundry-' + index.version + '.json.gz')
export type StableIndex = z.infer<typeof StableIndex>

export const maxUpdateBytes = 128 * 1024 * 1024
export const maxIndexBytes = 65536
export const updateEvidence = [
  'release.json',
  'release.sig',
  'app.sig',
  'worker.sig',
  'browser.sig',
] as const
const path = z
  .string()
  .max(512)
  .regex(/^(dist|evidence)\/[a-zA-Z0-9._/-]+$/)
  .refine((name) => name.split('/').every((part) => part.length > 0 && !part.endsWith('.')))
export const UpdateFiles = z
  .array(z.strictObject({ path, data: z.base64() }))
  .min(1)
  .max(8192)
export type UpdateFiles = z.infer<typeof UpdateFiles>
