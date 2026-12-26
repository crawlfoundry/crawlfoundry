import { z } from 'zod'

// Things deleted inside a website or an organization. They stay 30 days and can be restored,
// then the worker deletes them for good (trash.sql). Whole websites have closure.ts instead.
export const trashDays = 30
// <area>.<thing>. Every area registers its own kinds in app.trash_kind.
export const TrashKind = z.string().regex(/^[a-z_]{2,30}\.[a-z_]{2,30}$/)
export type TrashKind = z.infer<typeof TrashKind>
export const TrashArea = z.string().regex(/^[a-z_]{2,30}$/)
export const trashArea = (kind: TrashKind) => kind.slice(0, kind.indexOf('.'))
const Time = z.int().positive()
const Count = z.int().positive()
// The person, and the connection when an agent did it in their name. Never an address: a person
// without a name is null.
const author = { by: z.string().nullable(), connection: z.string().nullable() }

export const TrashEntry = z.strictObject({
  id: z.uuid(),
  kind: TrashKind,
  item: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  at: Time,
  // Until this moment it can be restored.
  expiresAt: Time,
  // What one person or program deleted at a stretch carries the same step.
  step: z.uuid(),
  ...author,
})
export type TrashEntry = z.infer<typeof TrashEntry>

export const TrashPut = z.strictObject({
  kind: TrashKind,
  items: z.array(z.string().min(1).max(200)).min(1).max(100),
})
export type TrashPut = z.infer<typeof TrashPut>
export const TrashRestore = z.strictObject({ ids: z.array(z.uuid()).min(1).max(100) })
export type TrashRestore = z.infer<typeof TrashRestore>

const Cursor = z.string().regex(/^\d{1,15}\.[0-9a-f-]{36}$/)
// Everybody, only people, only programs, or one of them by the key the counts name.
export const TrashWho = z.string().regex(/^(people|programs|(person|program)-[0-9a-f]{12})$/)
export const TrashQuery = z.strictObject({
  // Kinds or whole areas.
  kinds: z
    .array(z.union([TrashKind, TrashArea]))
    .min(1)
    .max(100)
    .optional(),
  who: TrashWho.optional(),
  step: z.uuid().optional(),
  limit: z.int().min(1).max(200).default(50),
  cursor: Cursor.optional(),
})
export type TrashQuery = z.input<typeof TrashQuery>
export const TrashPage = z.strictObject({
  items: z.array(TrashEntry),
  nextCursor: z.string().nullable(),
})
export type TrashPage = z.infer<typeof TrashPage>

// The trash as a page: steps, newest first, each with its first entries.
// role: only somebody who manages the website can bring it back. gone: nothing is left of it.
export const TrashRow = TrashEntry.extend({ state: z.enum(['ready', 'role', 'gone']) })
export type TrashRow = z.infer<typeof TrashRow>
export const TrashRows = z.strictObject({ items: z.array(TrashRow), nextCursor: z.string().nullable() })
export const TrashStep = z.strictObject({
  id: z.uuid(),
  // The last deletion of the step and the first of its entries to go for good.
  at: Time,
  expiresAt: Time,
  count: Count,
  kinds: z.array(z.strictObject({ kind: TrashKind, count: Count })),
  items: z.array(TrashRow).min(1),
  ...author,
})
export type TrashStep = z.infer<typeof TrashStep>
export const TrashCounts = z.strictObject({
  total: z.int().nonnegative(),
  areas: z.array(z.strictObject({ area: TrashArea, count: Count })),
  who: z.array(z.strictObject({ key: TrashWho, count: Count, ...author })),
})
export type TrashCounts = z.infer<typeof TrashCounts>
export const TrashStepsQuery = z.strictObject({
  area: TrashArea.optional(),
  who: TrashWho.optional(),
  limit: z.int().min(1).max(50).default(20),
  cursor: Cursor.optional(),
})
export type TrashStepsQuery = z.input<typeof TrashStepsQuery>
export const TrashSteps = z.strictObject({
  items: z.array(TrashStep),
  nextCursor: z.string().nullable(),
  counts: TrashCounts,
})
export type TrashSteps = z.infer<typeof TrashSteps>

// Bringing things back one by one: a refusal never holds up the others. By the entries of the
// trash, or by the things themselves right after deleting them.
export const TrashBack = z.union([TrashRestore, TrashPut])
export type TrashBack = z.infer<typeof TrashBack>
export const TrashRefusal = z.enum(['not_found', 'conflict', 'duplicate', 'limit_reached', 'forbidden'])
export type TrashRefusal = z.infer<typeof TrashRefusal>
export const TrashReturned = z.strictObject({
  items: z.array(
    z.strictObject({
      // The entry, or the thing itself when the trash does not hold it.
      id: z.string(),
      // Why it stayed, null when it is back.
      error: TrashRefusal.nullable(),
      // What has to come back first and still can.
      needs: TrashEntry.nullable(),
    }),
  ),
})
export type TrashReturned = z.infer<typeof TrashReturned>
