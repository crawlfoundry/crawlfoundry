import { z } from 'zod'

// The part of JSON Schema that Zod writes and this server reads again.
export type JsonSchema = {
  [key: string]: unknown
  type?: string | string[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  enum?: unknown[]
  const?: unknown
  description?: string
  // The tool that describes this part for all others (describedBy in contracts/agent/common.ts).
  describedBy?: string
}
const children = ['anyOf', 'oneOf', 'allOf', 'prefixItems'] as const
const single = ['items', 'additionalProperties', 'propertyNames', 'contains'] as const
// Leaves out what costs a model tokens or a program its parser: bounds that only
// repeat safe integers, patterns beside a format and patterns with Unicode classes.
// The server checks the original schema, so nothing gets through because of it.
function slim(schema: JsonSchema): JsonSchema {
  const out = { ...schema }
  delete out.$schema
  if (out.maximum === Number.MAX_SAFE_INTEGER) delete out.maximum
  if (out.minimum === Number.MIN_SAFE_INTEGER) delete out.minimum
  if (typeof out.pattern === 'string' && (out.format || out.pattern.includes('\\p'))) delete out.pattern
  for (const key of children) {
    const list = out[key]
    if (Array.isArray(list)) out[key] = list.map((entry) => slim(entry as JsonSchema))
  }
  for (const key of single) {
    const value = out[key]
    if (value && typeof value === 'object') out[key] = slim(value as JsonSchema)
  }
  if (out.properties)
    out.properties = Object.fromEntries(
      Object.entries(out.properties).map(([name, value]) => [name, slim(value)]),
    )
  return out
}
export function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  return pointed(toolSchema(schema, io), '')
}
export const toolSchema = (schema: z.ZodType, io: 'input' | 'output' = 'input') =>
  slim(z.toJSONSchema(schema, { io }) as JsonSchema)

// A program reads every tool before its first call. Left out for it: bounds nobody meets by
// accident, ends that say no more than "has a value", and the shape of an ID its format names.
// Whoever crosses one learns field and reason from the refusal.
const usual = {
  minLength: (value: number) => value <= 1,
  minItems: (value: number) => value <= 1,
  minimum: (value: number) => value === 0 || value === 1,
  exclusiveMinimum: (value: number) => value === 0,
  maximum: (value: number) => value >= 1_000_000,
  maxLength: (value: number) => value >= 10_000,
}
// The same filter in several tools is described in one of them. The others name it, as long as
// the program sees that one too. present undefined: everything is described where it stands.
export function pointed(schema: JsonSchema, own: string, present?: Set<string>): JsonSchema {
  const { describedBy: place, ...out } = schema
  const tool = place && toolOf(place)
  if (tool && tool !== own && present?.has(tool)) return elsewhere(out, place)
  return within(out, (value) => pointed(value, own, present))
}
const toolOf = (place: string) => place.slice(place.lastIndexOf(' ') + 1)
const elsewhere = ({ type, description }: JsonSchema, place: string): JsonSchema => ({
  ...(type && { type }),
  description: [description, `As in ${place}.`].filter(Boolean).join(' '),
})
// The same change for every part of a schema that a value can have.
function within(schema: JsonSchema, change: (part: JsonSchema, field?: string) => JsonSchema) {
  const out = { ...schema }
  if (out.properties)
    out.properties = Object.fromEntries(
      Object.entries(out.properties).map(([field, value]) => [field, change(value, field)]),
    )
  if (out.items) out.items = change(out.items)
  if (out.additionalProperties && typeof out.additionalProperties === 'object')
    out.additionalProperties = change(out.additionalProperties as JsonSchema)
  if (out.oneOf) out.oneOf = out.oneOf.map((option) => change(option))
  if (out.anyOf) out.anyOf = out.anyOf.map((option) => change(option))
  return out
}
// A long part that stands twice in one tool is described at its first place.
export function once(schema: JsonSchema): JsonSchema {
  const seen = new Map<string, string>()
  const walk = (part: JsonSchema, path: string): JsonSchema => {
    const key = JSON.stringify({ ...part, description: undefined })
    if (path && key.length > 200) {
      const before = seen.get(key)
      if (before) return elsewhere(part, before)
      seen.set(key, path)
    }
    return within(part, (value, field) => walk(value, [path, field].filter(Boolean).join('.')))
  }
  return walk(schema, '')
}
// The tools a schema could point to.
export function pointers(schema: JsonSchema, own: string): string[] {
  const tool = schema.describedBy && toolOf(schema.describedBy)
  const found = tool && tool !== own ? [tool] : []
  within(schema, (part) => {
    found.push(...pointers(part, own))
    return part
  })
  return found
}
export function terse(schema: JsonSchema, reads: boolean): JsonSchema {
  const out = within(schema, (value) => terse(value, reads))
  for (const [key, trivial] of Object.entries(usual)) {
    const value = out[key]
    if (typeof value === 'number' && trivial(value)) delete out[key]
  }
  if (reads || out.format) delete out.maxLength
  if (typeof out.pattern === 'string' && (reads || out.pattern.length > 60)) delete out.pattern
  if (out.additionalProperties === false) delete out.additionalProperties
  if (out.required?.length === 0) delete out.required
  // A list of distinct values is never longer than there are values.
  if (out.items?.enum && Number(out.maxItems) >= out.items.enum.length) delete out.maxItems
  // A record of free names needs no schema for them.
  if (out.propertyNames && !(out.propertyNames as JsonSchema).enum) delete out.propertyNames
  const { anyOf, oneOf, ...rest } = out
  const options = anyOf ?? oneOf
  return options ? (flat(options, rest) ?? (anyOf ? either(anyOf, rest) : out)) : out
}
// One field that takes several plain values is one enum, one that may be null a type of two.
function either(options: JsonSchema[], rest: JsonSchema): JsonSchema {
  const values = options.map((option) =>
    Object.keys(option).every((key) => ['type', 'enum', 'const'].includes(key)) &&
    option.type === 'string'
      ? (option.enum ?? (option.const === undefined ? undefined : [option.const]))
      : undefined,
  )
  if (values.every((list) => list !== undefined))
    return { type: 'string', enum: [...new Set(values.flat())], ...rest }
  const plain = options.filter((option) => option.type !== 'null')
  const [only] = plain
  if (only && plain.length === 1 && typeof only.type === 'string' && !only.enum && options.length === 2)
    return { ...only, type: [only.type, 'null'], ...rest }
  return { anyOf: options, ...rest }
}
// Many objects that one field tells apart, such as the changes of a keyword. A program reads one
// object with all fields and a sentence per value instead. The server still checks the exact form.
const several = 4
const valuesOf = ({ enum: list, const: value }: JsonSchema) =>
  list ?? (value === undefined ? undefined : [value])
function flat(options: JsonSchema[], rest: JsonSchema): JsonSchema | undefined {
  if (options.length < several) return undefined
  const [tag] = Object.keys(options[0]?.properties ?? {})
  if (!tag || !options.every(({ properties }) => properties?.[tag] && valuesOf(properties[tag])))
    return undefined
  const properties: Record<string, JsonSchema> = {}
  const texts = new Map<string, unknown[]>()
  for (const { properties: own = {}, required = [] } of options) {
    for (const [name, field] of Object.entries(own))
      properties[name] = properties[name] ? joined(properties[name], field) : field
    const { [tag]: named, ...others } = own
    const needs = Object.entries(others).map(([name, field]) => {
      const list = valuesOf(field) ?? (field.items && valuesOf(field.items))
      return (required.includes(name) ? '' : 'optional ') + name + (list ? ` ${list.join('|')}` : '')
    })
    const text = needs.join(', ')
    texts.set(text, [...(texts.get(text) ?? []), ...(valuesOf(named ?? {}) ?? [])])
  }
  const told = [...texts].map(([text, values]) => `${values.join(', ')}: ${text}.`).join(' ')
  const always = Object.keys(properties).filter((name) =>
    options.every(({ required }) => required?.includes(name)),
  )
  const description = [rest.description, told].filter(Boolean).join(' ')
  return { ...rest, type: 'object', properties, required: always, description }
}
// Takes what either takes. A bound stays only where both have the same.
function joined(one: JsonSchema, other: JsonSchema): JsonSchema {
  const out = Object.fromEntries(
    Object.entries(one).filter(([key, value]) => JSON.stringify(other[key]) === JSON.stringify(value)),
  ) as JsonSchema
  const types = [...new Set([one.type, other.type].flat())].filter((type) => type !== undefined)
  const [type] = types
  if (type) out.type = types.length > 1 ? types : type
  const [mine, others] = [one, other].map(valuesOf)
  if (mine && others) {
    delete out.const
    out.enum = [...new Set([...mine, ...others])]
  }
  if (one.items && other.items) out.items = joined(one.items, other.items)
  return out
}

function variants(schema: JsonSchema): JsonSchema[] {
  const inner = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]
  return inner.length ? inner.flatMap(variants) : [schema]
}
function accepts(schemas: JsonSchema[], type: string) {
  return schemas.some(
    ({ type: own, enum: values, const: value }) =>
      own === type ||
      (Array.isArray(own) && own.includes(type)) ||
      (type === 'null' && value === null) ||
      [...(values ?? []), value].some((entry) => entry !== undefined && typeof entry === type),
  )
}
// Text of an address as the value its field expects. Whatever does not fit stays
// text and is refused by the check of the capability with its field.
export function fromText(schema: JsonSchema, raw: string): unknown {
  const all = variants(schema)
  if (raw === 'null' && accepts(all, 'null')) return null
  if ((raw === 'true' || raw === 'false') && accepts(all, 'boolean')) return raw === 'true'
  if ((accepts(all, 'number') || accepts(all, 'integer')) && raw.trim() && Number.isFinite(Number(raw)))
    return Number(raw)
  const list = all.find(({ type, items }) => type === 'array' && items)
  if (list?.items) return fromTexts(list.items, raw.split(','))
  return raw
}
const fromTexts = (items: JsonSchema, raw: string[]) => raw.map((entry) => fromText(items, entry))

// ?status=planned&fields=phrase,volume&filter[volumeMin]=100. A repeated name or
// name[] takes every value as it is, for entries that contain a comma.
export function fromQuery(schema: JsonSchema, query: URLSearchParams): Record<string, unknown> {
  const flat = new Map<string, unknown>()
  const nested = new Map<string, Map<string, unknown>>()
  for (const key of new Set(query.keys())) {
    const [, name = key, inner, list] = /^(\w+)(?:\[(\w+)\])?(\[\])?$/.exec(key) ?? []
    const outer = schema.properties?.[name]
    const field = inner === undefined ? outer : variants(outer ?? {})[0]?.properties?.[inner]
    const values = query.getAll(key)
    const items = variants(field ?? {}).find(({ type }) => type === 'array')?.items
    const [first = ''] = values
    const value =
      items && (list || values.length > 1)
        ? fromTexts(items, values)
        : values.length > 1
          ? values
          : fromText(field ?? {}, first)
    if (inner === undefined) flat.set(name, value)
    else nested.set(name, (nested.get(name) ?? new Map<string, unknown>()).set(inner, value))
  }
  for (const [name, values] of nested) flat.set(name, Object.fromEntries(values))
  return Object.fromEntries(flat)
}
