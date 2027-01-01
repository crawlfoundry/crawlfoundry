import type { z } from 'zod'
import type { FieldIssue } from '@crawlfoundry/contracts/errors'
import { calendarDay } from '@crawlfoundry/contracts/monitoring'

// What a program may correct without a second look at the description: which field is wrong, why,
// and what it takes. Never what it held.
const most = 20
// The names that share the most letters with what was sent first, so a long list ends with the
// ones nobody meant.
export function closest(sent: string, names: readonly string[]) {
  const pieces = (word: string) =>
    Array.from({ length: Math.max(word.length - 2, 0) }, (_, i) => word.slice(i, i + 3).toLowerCase())
  const wanted = new Set(pieces(sent))
  const alike = (name: string) => pieces(name).filter((piece) => wanted.has(piece)).length
  return names.length <= most
    ? [...names]
    : [...names].sort((a, b) => alike(b) - alike(a)).slice(0, most)
}
export const issueOf = (path: string, issue: string, allowed: readonly string[] = []): FieldIssue => ({
  ...{ path: path.slice(0, 200), issue },
  ...(allowed.length && { allowed: allowed.slice(0, most) }),
})

type Schema = z.core.$ZodTypes
// The schema of a field without what only wraps it.
function bare(schema: z.core.$ZodType): Schema {
  const { def } = (schema as Schema)._zod
  if ('innerType' in def) return bare(def.innerType)
  return def.type === 'pipe' ? bare(def.in) : (schema as Schema)
}
// The fields of the object at a path. Nothing where the input decides between several shapes.
function fieldsAt(root: z.core.$ZodType, path: readonly PropertyKey[]): string[] {
  let { def } = bare(root)._zod
  for (const part of path) {
    const next =
      def.type === 'object'
        ? def.shape[String(part)]
        : def.type === 'array'
          ? def.element
          : def.type === 'record'
            ? def.valueType
            : undefined
    if (!next) return []
    ;({ def } = bare(next)._zod)
  }
  return def.type === 'object' ? Object.keys(def.shape) : []
}
// The values of a choice. Of a sort order and its reverse only the plain name.
function valuesOf(issue: z.core.$ZodIssue): string[] {
  if (issue.code === 'invalid_union') return issue.errors.flat().flatMap(valuesOf)
  if (issue.code === 'invalid_key') return issue.issues.flatMap(valuesOf)
  if (issue.code !== 'invalid_value') return []
  const values = issue.values.map(String)
  return values.filter((value) => !value.startsWith('-') || !values.includes(value.slice(1)))
}
// How much a field takes, both ends included.
const units: Partial<Record<string, FieldIssue['unit']>> = { string: 'characters', array: 'entries' }
function boundOf(issue: z.core.$ZodIssue): Pick<FieldIssue, 'minimum' | 'maximum' | 'unit'> {
  if (issue.code !== 'too_big' && issue.code !== 'too_small') return {}
  const big = issue.code === 'too_big'
  const end = Number(big ? issue.maximum : issue.minimum)
  // Open ends only stand at whole numbers here, such as more than 0 cents.
  const last = issue.inclusive === false ? end + (big ? -1 : 1) : end
  const unit = units[issue.origin]
  const value = issue.origin === 'date' ? calendarDay(last) : last
  return { ...(big ? { maximum: value } : { minimum: value }), ...(unit && { unit }) }
}

// Zod names a missing choice like a wrong one. The caller has to know that nothing came at all.
const absent = (raw: unknown, path: readonly PropertyKey[]) =>
  path.length > 0 &&
  path.reduce<unknown>(
    (value, part) =>
      typeof value === 'object' && value !== null && Object.hasOwn(value, part)
        ? (value as Record<PropertyKey, unknown>)[part]
        : undefined,
    raw,
  ) === undefined

// An unknown field is a name the caller chose. It is repeated only when it looks like a field,
// otherwise the object around it is named, empty for the whole input.
const fieldName = /^[A-Za-z][A-Za-z0-9_]{0,40}$/
const name = (part: PropertyKey) =>
  typeof part === 'number'
    ? String(part)
    : (/^[A-Za-z][A-Za-z0-9]{0,39}$/.exec(String(part))?.[0] ?? '?')
function issueName(issue: z.core.$ZodIssue) {
  if (issue.code !== 'custom') return issue.code
  if (issue.path.at(-1) === 'domain') return 'invalid_domain'
  if (issue.params?.issue === 'visible_text_required') return 'visible_text_required'
  if (issue.params?.issue === 'incomplete_positions') return 'incomplete_positions'
  return issue.code
}
export function fieldIssues(schema: z.ZodType, error: z.ZodError, raw: unknown): FieldIssue[] {
  const seen = new Set<string>()
  return error.issues
    .flatMap((issue) => {
      const { code } = issue
      const path = (code === 'invalid_key' ? issue.path.slice(0, -1) : issue.path).map(name)
      if (code !== 'unrecognized_keys')
        return [
          absent(raw, issue.path)
            ? issueOf(path.join('.'), 'required', valuesOf(issue))
            : { ...issueOf(path.join('.'), issueName(issue), valuesOf(issue)), ...boundOf(issue) },
        ]
      const fields = fieldsAt(schema, issue.path)
      return issue.keys.map((key) =>
        issueOf((fieldName.test(key) ? [...path, key] : path).join('.'), code, closest(key, fields)),
      )
    })
    .filter(({ path }) => !seen.has(path) && seen.add(path))
    .slice(0, 20)
}
// The path to the first text the database cannot keep: with a null character or half of a pair.
export function textIssue(raw: unknown): FieldIssue | undefined {
  const pending = [{ value: raw, path: '' }]
  const broken = (s: string) => s.includes('\0') || !s.isWellFormed()
  while (pending.length) {
    const { value, path } = pending.pop()!
    if (typeof value === 'string' && broken(value)) return issueOf(path, 'invalid_characters')
    if (!value || typeof value !== 'object') continue
    const entries = Array.isArray(value) ? value.entries() : Object.entries(value)
    for (const [part, child] of entries) {
      if (typeof part === 'string' && broken(part)) return issueOf(path, 'invalid_characters')
      pending.push({ value: child, path: ((path && path + '.') + name(part)).slice(0, 200) })
    }
  }
  return undefined
}
