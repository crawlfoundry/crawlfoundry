import { crc32 } from 'node:zlib'
import { pageLinkLimit } from '@crawlfoundry/contracts/evidence'
import type { PageSignals } from './page-relations.ts'

// Positive for content, negative for layout. Offset by one so zero
// nofollow occurrences still have a sign. Merge aliases before counting.
function destinations(input: PageSignals, resolve: (path: string) => string) {
  const layout = new Set(input.layout)
  const nofollow = new Map(input.nofollow)
  const found = new Map<string, number>()
  for (const link of input.links ?? []) {
    const path = resolve(link)
    const prior = found.get(path) ?? 0
    const count = (Math.abs(prior) || 1) + (nofollow.get(link) ?? 0)
    found.set(path, prior > 0 || !layout.has(link) ? count : -count)
  }
  return found
}

class Target {
  content = 0
  layout = 0
  first = -1
  firstLayout = -1
  firstMarked = -1
  firstLayoutMarked = -1

  add(source: number, count: number) {
    if (Math.abs(count) > 1 && this.firstMarked < 0) this.firstMarked = source
    if (count < -1 && this.firstLayoutMarked < 0) this.firstLayoutMarked = source
    if (this.first < 0) this.first = source
    if (count > 0) this.content++
    else {
      if (!this.layout) this.firstLayout = source
      this.layout++
    }
  }

  // Only the first referring page reports a repeated target.
  shared(source: number, count: number, threshold: number) {
    // -2 keeps the first marked occurrence when earlier copies lacked nofollow.
    if (this.content >= threshold) {
      if (source === this.first) return this.layout + this.content
      return source === this.firstMarked ? -2 : -1
    }
    if (count > 0) return 0
    if (source === this.firstLayout) return this.layout
    return source === this.firstLayoutMarked ? -2 : -1
  }
}

class Extra {
  readonly #paths: Buffer
  readonly #offsets: Uint32Array
  readonly shared: Int16Array

  constructor(paths: string[]) {
    this.#paths = Buffer.from(paths.join(''), 'utf16le')
    this.#offsets = new Uint32Array(paths.length + 1)
    this.shared = new Int16Array(paths.length)
    let offset = 0
    for (const [i, path] of paths.entries()) this.#offsets[i + 1] = offset += 2 * path.length
  }

  path(id: number) {
    return this.#paths.toString('utf16le', this.#offsets[id], this.#offsets[id + 1])
  }
}

export class CrawlGraph {
  readonly rows = new Map<number, Int32Array>()
  readonly #ids = new Map<string, number>()
  readonly #targets: { path: string; target: Target }[] = []
  readonly #extra = new Map<number, Extra>()
  readonly #capacity: number
  #size = 0

  constructor(capacity: number) {
    this.#capacity = capacity
  }

  add(source: number, input: PageSignals, resolve: (path: string) => string) {
    if (!input.links) return
    const found = destinations(input, resolve)
    const row = new Int32Array(found.size * 2)
    const extra: string[] = []
    let index = 0
    for (const [path, count] of found) {
      let id = this.#ids.get(path)
      if (id === undefined && this.#ids.size < this.#capacity) {
        id = this.#targets.length
        this.#ids.set(path, id)
        this.#targets.push({ path, target: new Target() })
      }
      if (id !== undefined) this.#targets[id]!.target.add(source, count)
      row[index++] = id ?? -extra.push(path)
      row[index++] = count
    }
    this.rows.set(source, row)
    // A site may link millions of different paths beyond its request budget.
    // Keep those paths together per page instead of growing the address map.
    if (extra.length) {
      this.#size += extra.length
      this.#extra.set(source, new Extra(extra))
    }
  }

  *links(source: number, row: Int32Array, threshold: number) {
    const extra = this.#extra.get(source)
    for (let index = 0; index < row.length; index += 2) {
      const id = row[index]!
      const count = row[index + 1]!
      if (id < 0) yield { path: extra!.path(-id - 1), count, shared: extra!.shared[-id - 1]! }
      else {
        const { path, target } = this.#targets[id]!
        yield { path, count, shared: target.shared(source, count, threshold) }
      }
    }
  }

  // Stable order keeps the first source. The checksum only groups candidates,
  // exact paths decide equality, including when two checksums coincide.
  prepare(threshold: number) {
    if (!this.#size) return
    const order = new Uint32Array(this.#size)
    const hashes = new Uint32Array(this.#size)
    const positions = new Uint32Array(this.#size)
    let next = 0
    for (const [source, extra] of this.#extra) {
      const row = this.rows.get(source)!
      for (let i = 0; i < row.length; i += 2) {
        const id = row[i]!
        if (id >= 0) continue
        order[next] = next
        hashes[next] = crc32(extra.path(-id - 1))
        positions[next++] = source * pageLinkLimit + i / 2
      }
    }
    order.sort((a, b) => hashes[a]! - hashes[b]!)
    for (let start = 0; start < order.length;) {
      let end = start + 1
      while (end < order.length && hashes[order[end]!] === hashes[order[start]!]) end++
      if (end > start + 1) this.#group(order.subarray(start, end), positions, threshold)
      start = end
    }
  }

  #group(group: Uint32Array, positions: Uint32Array, threshold: number) {
    const targets = new Map<string, Target>()
    const members = []
    for (const index of group) {
      const position = positions[index]!
      const source = Math.floor(position / pageLinkLimit)
      const row = this.rows.get(source)!
      const at = (position % pageLinkLimit) * 2
      const id = -row[at]! - 1
      const count = row[at + 1]!
      const extra = this.#extra.get(source)!
      const path = extra.path(id)
      const target = targets.get(path) ?? new Target()
      target.add(source, count)
      targets.set(path, target)
      members.push({ source, count, extra, id, target })
    }
    for (const { source, count, extra, id, target } of members)
      extra.shared[id] = target.shared(source, count, threshold)
  }
}
