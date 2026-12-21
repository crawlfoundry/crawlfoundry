// Relative internal authority within one crawl, as in the earlier product.
// Only indexable, successfully measured HTML pages take part. The database
// marks them as eligible and weighs every direct link. Links from or to other
// pages and self links are dropped here. A weighted power iteration with
// uniform start and damping 0.85 spreads the mass of pages without links
// evenly. Each page receives 100 * mean zero-based rank / (n - 1), so the
// result only orders pages of this run. A partial run remains a sample.
// Unknown, invalid, oversized or unconverged input yields no number at all.

type Link = readonly [
  src: number,
  targets: readonly number[],
  contentTargets: readonly number[],
  weights?: readonly number[] | undefined,
]
export interface AuthorityGraph {
  readonly links: readonly Link[]
  readonly eligible?: readonly number[] | undefined
}

const damping = 0.85,
  tolerance = 1e-6,
  steps = 100,
  // Dense page positions stay below maxPages and therefore fit Uint16Array.
  maxPages = 10000,
  maxEdges = 500000,
  // Symmetric pages may differ by floating point noise only.
  same = 1e-9

const valid = (ordinal: number) => Number.isInteger(ordinal) && ordinal >= 0 && ordinal < maxPages

function prepareGraph(graph: AuthorityGraph) {
  const { links, eligible } = graph
  if (!eligible || eligible.length > maxPages || links.length > maxPages) return null
  const index = new Map<number, number>()
  for (const page of eligible) {
    if (!valid(page)) return null
    if (!index.has(page)) index.set(page, index.size)
  }
  const n = index.size

  // First pass validates every link, sums outgoing weight once and counts kept links.
  const outbound = new Float64Array(n)
  let total = 0,
    kept = 0
  for (const [src, targets, , weights] of links) {
    total += targets.length
    if (!valid(src) || !weights || weights.length !== targets.length || total > maxEdges) return null
    const from = index.get(src)
    for (let i = 0; i < targets.length; i++) {
      const dst = targets[i] ?? NaN,
        weight = weights[i] ?? NaN
      if (!valid(dst) || !Number.isFinite(weight) || weight <= 0) return null
      const to = index.get(dst)
      if (from === undefined || to === undefined || from === to) continue
      outbound[from] = (outbound[from] ?? 0) + weight
      kept++
    }
  }
  if (n < 2 || !kept) return null

  // Second pass stores the kept links once, sized exactly, in their original order.
  const linkFrom = new Uint16Array(kept),
    linkTo = new Uint16Array(kept),
    linkShare = new Float64Array(kept)
  let edge = 0
  for (const [src, targets, , weights] of links) {
    const from = index.get(src)
    if (from === undefined) continue
    for (let i = 0; i < targets.length; i++) {
      const to = index.get(targets[i] ?? NaN)
      if (to === undefined || from === to) continue
      linkFrom[edge] = from
      linkTo[edge] = to
      linkShare[edge++] = (damping * (weights?.[i] ?? 0)) / (outbound[from] ?? 1)
    }
  }
  return { index, outbound, linkFrom, linkTo, linkShare }
}

export function internalAuthority(graph: AuthorityGraph): ReadonlyMap<number, number> | null {
  const prepared = prepareGraph(graph)
  if (!prepared) return null
  const { index, outbound, linkFrom, linkTo, linkShare } = prepared
  const n = index.size
  const kept = linkFrom.length

  // Two rank buffers are reused and swapped after every round.
  let rank = new Float64Array(n).fill(1 / n),
    next = new Float64Array(n)
  for (let step = 0; step < steps; step++) {
    let stuck = 0
    for (let page = 0; page < n; page++) if (!outbound[page]) stuck += rank[page] ?? 0
    next.fill((1 - damping + damping * stuck) / n)
    for (let link = 0; link < kept; link++) {
      const to = linkTo[link] ?? 0
      next[to] = (next[to] ?? 0) + (rank[linkFrom[link] ?? 0] ?? 0) * (linkShare[link] ?? 0)
    }
    let change = 0
    for (let page = 0; page < n; page++) change += Math.abs((next[page] ?? 0) - (rank[page] ?? 0))
    const done = next
    next = rank
    rank = done
    if (change <= tolerance) return percentiles(index, rank)
  }
  return null
}

function percentiles(index: ReadonlyMap<number, number>, rank: Float64Array) {
  const order = [...index]
    .map(([ordinal, page]) => ({ ordinal, score: rank[page] ?? 0 }))
    .sort((a, b) => a.score - b.score)
  const result = new Map<number, number>()
  for (let start = 0; start < order.length;) {
    const first = order[start]?.score ?? 0
    let end = start
    while ((order[end + 1]?.score ?? Infinity) - first <= first * same) end++
    const value = Math.round((500 * (start + end)) / (order.length - 1)) / 10
    for (let i = start; i <= end; i++) {
      const page = order[i]
      if (page) result.set(page.ordinal, value)
    }
    start = end + 1
  }
  return result
}
