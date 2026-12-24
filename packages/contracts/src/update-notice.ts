import { z } from 'zod'

export const ReleaseVersion = z.string().regex(/^\d+\.\d+\.\d+$/)
const lines = z.array(z.string().trim().min(1).max(500)).max(50)
const notes = z.strictObject({
  features: lines,
  steps: lines,
  fixes: lines.optional(),
  security: lines.optional(),
  breaking: lines.optional(),
})
export const Notes = z.strictObject({
  version: ReleaseVersion,
  automation: z.enum(['manual', 'patch', 'feature']).optional(),
  downtimeMinutes: z.int().nonnegative().optional(),
  published: z.iso.date(),
  de: notes,
  en: notes,
})

// Older local packages may contain only features and steps, or no notes at all.
const section = notes.required()
export const StableNotes = Notes.required().extend({ de: section, en: section })

// Keep the signed, bilingual text out of the command header. JSON may escape
// each of the 250,000 allowed characters as six ASCII bytes.
export const updateNoticeBytes = 1_600_000
const version = ReleaseVersion.max(64)
const positive = z.int().positive()
const check = { current: version, checkedAt: positive }
const offer = { ...check, sequence: positive, expiresAt: positive }
const target = { ...offer, target: version, targetSchema: positive, notes: StableNotes }
export const updateBlock = z.enum([
  'intermediate',
  'predecessor',
  'source',
  'postgres',
  'services',
  'space',
  'setup',
  'schema',
  'orders',
  'wal',
])
export const UpdateNotice = z
  .union([
    z.strictObject({ ...check, status: z.literal('unknown'), reason: z.enum(['unverified', 'stale']) }),
    z.strictObject({ ...offer, status: z.literal('current') }),
    z.strictObject({ ...target, status: z.literal('available'), schema: positive }),
    z.strictObject({ ...target, status: z.literal('unknown'), reason: z.literal('inspection') }),
    z.strictObject({
      ...target,
      status: z.literal('blocked'),
      reason: updateBlock,
      requiredVersion: version.optional(),
      schema: positive.optional(),
    }),
  ])
  .refine((value) => {
    if ('expiresAt' in value && value.expiresAt <= value.checkedAt) return false
    if (!('target' in value)) return true
    const newer = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) > 0
    if (
      value.notes.version !== value.target ||
      !newer(value.target, value.current) ||
      Date.parse(value.notes.published) > value.checkedAt
    )
      return false
    if (value.status !== 'blocked') return true
    return value.reason === 'intermediate'
      ? !!value.requiredVersion &&
          newer(value.requiredVersion, value.current) &&
          newer(value.target, value.requiredVersion)
      : !value.requiredVersion
  })
export type UpdateNotice = z.infer<typeof UpdateNotice>
