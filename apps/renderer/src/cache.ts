import { createHash } from 'node:crypto'

export const sha256 = (source: string) => createHash('sha256').update(source).digest('hex')

// Scripts of one run, kept in memory and evicted by bytes in least recently used order.
// The key always contains the run's random scope, so a hash never resolves across runs,
// organizations or origins. Nothing is written to disk.
export class ScriptCache {
  readonly limit: number
  #entries = new Map<string, string>()
  #bytes = 0
  hits = 0
  misses = 0
  constructor(limit: number) {
    this.limit = limit
  }
  get bytes() {
    return this.#bytes
  }
  get size() {
    return this.#entries.size
  }
  get(scope: string, hash: string) {
    const key = scope + ':' + hash
    const source = this.#entries.get(key)
    if (source === undefined) {
      this.misses++
      return
    }
    this.hits++
    this.#entries.delete(key)
    this.#entries.set(key, source)
    return source
  }
  set(scope: string, hash: string, source: string) {
    const key = scope + ':' + hash
    const size = Buffer.byteLength(source)
    if (size > this.limit) return
    const old = this.#entries.get(key)
    if (old !== undefined) {
      this.#entries.delete(key)
      this.#bytes -= Buffer.byteLength(old)
    }
    this.#entries.set(key, source)
    this.#bytes += size
    for (const [first, value] of this.#entries) {
      if (this.#bytes <= this.limit) break
      this.#entries.delete(first)
      this.#bytes -= Buffer.byteLength(value)
    }
  }
}
