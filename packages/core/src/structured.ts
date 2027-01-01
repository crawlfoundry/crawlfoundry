import { fieldChecks, identify, type ProfileNode } from './structured-profiles.ts'
import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { pageCountLimit, StructuredType, type StructuredFacts } from '@crawlfoundry/contracts/evidence'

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

function untypedBlocks(entries: ProfileNode[], index: ReturnType<typeof identify>, incomplete: boolean) {
  const blocks = new Set<number>()
  for (const { item, block } of entries) {
    if (block === undefined) continue
    const group = index.get(item)
    if (!group || group.typed || (group.named && incomplete)) continue
    if (Object.keys(item).some((key) => !key.startsWith('@'))) blocks.add(block)
  }
  return blocks.size
}

// Inspect JSON as data only. Do not fetch remote contexts, execute scripts or
// retain values except allowlisted type names and check codes. Traversal is iterative so a
// deeply nested block cannot exhaust the scanner's call stack.
export function structuredData(blocks: Tree.Element[]): StructuredFacts {
  let remaining = 256 * 1024
  let nodes = 8192
  let skipped = 0,
    malformed = 0,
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
    const queue: { value: unknown; schema: boolean; root: boolean }[] = []
    const offset = entries.length
    try {
      queue.push({ value: JSON.parse(source) as unknown, schema: false, root: true })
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
        entries.push({
          item: current as Record<string, unknown>,
          schema,
          types: labels,
          block: entry.root ? index : undefined,
        })
      for (const [key, value] of Object.entries(current)) {
        if (key !== '@context' && key !== '@type' && value !== null && typeof value === 'object')
          queue.push({ value, schema, root: key === '@graph' || (Array.isArray(current) && entry.root) })
      }
    }
    if (queue.length) {
      entries.length = offset
      skipped++
      continue
    }
    entities += typed
    unknown += other
    for (const [name, n] of found) counts.set(name, Math.min(8192, (counts.get(name) ?? 0) + n))
  }
  const incomplete = skipped > 0 || malformed > 0
  const index = identify(entries)
  const profiles = fieldChecks(index, incomplete)
  return {
    ...(profiles ? { profiles } : {}),
    blocks: Math.min(blocks.length, pageCountLimit),
    ...(blocks.length > pageCountLimit && { clipped: true as const }),
    malformed,
    skipped: skipped - Math.max(0, blocks.length - pageCountLimit),
    untyped: untypedBlocks(entries, index, incomplete),
    entities,
    unknown,
    types: [...counts.keys()].sort(),
    ...(counts.size ? { counts: Object.fromEntries(counts) } : {}),
  }
}
