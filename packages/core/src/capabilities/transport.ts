import type { z } from 'zod'
import { Fault } from '../index.ts'
import { fieldIssues, textIssue } from './field-issues.ts'

function parseInput<S extends z.ZodType>(schema: S, raw: unknown, program: boolean): z.output<S> {
  const broken = textIssue(raw)
  if (broken) throw new Fault('invalid_request', { fields: [broken] })
  const result = schema.safeParse(raw)
  if (result.success) return result.data
  // The app marks most fields itself. Programs always get field details.
  if (
    program ||
    result.error.issues.some((i) => i.code === 'custom' && i.params?.issue === 'visible_text_required')
  )
    throw new Fault('invalid_request', { fields: fieldIssues(schema, result.error, raw) })
  throw new Fault('invalid_request')
}

export function appInput<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  return parseInput(schema, raw, false)
}

export function programInput<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  return parseInput(schema, raw, true)
}

export function checked<T>(schema: z.ZodType<T>, raw: T): T {
  const value = schema.safeParse(raw)
  if (!value.success) throw new Fault('internal_error')
  return value.data
}
