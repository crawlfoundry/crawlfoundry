import type { z } from 'zod'
import { Fault } from '../index.ts'
import { fieldIssues } from './field-issues.ts'

// The same for programs. They learn which field to correct and what it takes, the app marks its
// fields itself.
export function programInput<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const result = schema.safeParse(raw)
  if (!result.success)
    throw new Fault('invalid_request', { fields: fieldIssues(schema, result.error, raw) })
  return result.data
}

export function checked<T>(schema: z.ZodType<T>, raw: T): T {
  const value = schema.safeParse(raw)
  if (!value.success) throw new Fault('internal_error')
  return value.data
}
