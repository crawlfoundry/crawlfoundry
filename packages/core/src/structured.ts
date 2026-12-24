import { fieldChecks, type ProfileNode } from './structured-profiles.ts'
import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { StructuredType, type StructuredFacts } from '@crawlfoundry/contracts/evidence'

const vocabulary: ReadonlySet<string> = new Set(StructuredType.options)
function known(value: string): value is StructuredType {
  return vocabulary.has(value)
}

// Null means no type was declared. An empty list means all declared names were unknown.
function declaredTypes(value: unknown) {
  const names: unknown[] = Array.isArray(value) ? value : [value]
  let labels: StructuredType[] | null = null
  for (const raw of names) {
    if (typeof raw !== 'string') continue
    const name = raw.trim()
    if (!name) continue
    labels ??= []
    const label = name.replace(/^(?:https?:\/\/schema\.org\/|schema:)/, '')
    if (known(label) && !labels.includes(label)) labels.push(label)
  }
  return labels
}

// Inspect JSON as data only. Do not fetch remote contexts, execute scripts or
// retain values except allowlisted type names and check codes. Traversal is iterative so a
// deeply nested block cannot exhaust the scanner's call stack.
export function structuredData(blocks: Tree.Element[]): StructuredFacts {
  let remaining = 256 * 1024
  let nodes = 8192
  let skipped = 0,
    malformed = 0,
    untyped = 0,
    entities = 0,
    unknown = 0
  const counts = new Map<StructuredType, number>()
  const entries: ProfileNode[] = []
  for (const [index, block] of blocks.entries()) {
    if (index >= 64 || remaining <= 0 || nodes <= 0) {
      skipped += blocks.length - index
      break
    }
    const source = block.childNodes.map((n) => ('value' in n ? n.value : '')).join('')
    const size = Buffer.byteLength(source)
    if (size > Math.min(128 * 1024, remaining)) {
      skipped++
      continue
    }
    remaining -= size
    const queue: { value: unknown; schema: boolean }[] = []
    const offset = entries.length
    try {
      queue.push({ value: JSON.parse(source) as unknown, schema: false })
    } catch {
      malformed++
      continue
    }
    const found = new Map<StructuredType, number>()
    let typed = 0,
      other = 0
    while (queue.length && nodes > 0) {
      const entry = queue.pop()
      if (!entry) break
      const current = entry.value
      nodes--
      if (!current || typeof current !== 'object') continue
      const context: unknown = '@context' in current ? current['@context'] : undefined
      const schema =
        context === undefined
          ? entry.schema
          : typeof context === 'string' && /^https?:\/\/schema\.org\/?$/u.test(context)
      const labels = '@type' in current ? declaredTypes(current['@type']) : null
      if (labels) {
        typed++
        if (!labels.length) other++
        for (const label of labels) found.set(label, (found.get(label) ?? 0) + 1)
      }
      if (!Array.isArray(current))
        entries.push({ item: current as Record<string, unknown>, schema, types: labels ?? [] })
      for (const [key, value] of Object.entries(current)) {
        if (key !== '@context' && key !== '@type' && value !== null && typeof value === 'object')
          queue.push({ value, schema })
      }
    }
    if (queue.length) {
      entries.length = offset
      skipped++
      continue
    }
    if (!typed) untyped++
    entities += typed
    unknown += other
    for (const [name, n] of found) counts.set(name, Math.min(8192, (counts.get(name) ?? 0) + n))
  }
  const profiles = fieldChecks(entries, skipped > 0 || malformed > 0)
  return {
    ...(profiles ? { profiles } : {}),
    blocks: blocks.length,
    malformed,
    skipped,
    untyped,
    entities,
    unknown,
    types: [...counts.keys()].sort(),
    ...(counts.size ? { counts: Object.fromEntries(counts) } : {}),
  }
}
