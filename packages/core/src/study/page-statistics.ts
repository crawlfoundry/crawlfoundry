// Small, exact enough statistics for groups of a few dozen pages. No figure is assumed to follow
// a bell curve, because visits and lengths of pages never do.

export function median(values: readonly number[]): number | null {
  if (!values.length) return null
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}
export const mean = (values: readonly number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null

// Two-sided tail of the normal distribution (Abramowitz and Stegun 7.1.26, error below 1.5e-7).
export function tail(z: number) {
  const x = Math.abs(z) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * x)
  const series =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t
  return Math.min(1, series * Math.exp(-x * x))
}

// Mann-Whitney test with ties. effect is Cliff's delta: how much more often a value of the first
// group lies above one of the second. For marks it is the difference of the shares.
export function compareGroups(a: readonly number[], b: readonly number[]) {
  if (!a.length || !b.length) return null
  const all = [
    ...a.map((value) => ({ value, first: true })),
    ...b.map((value) => ({ value, first: false })),
  ].sort((x, y) => x.value - y.value)
  let ranks = 0
  let ties = 0
  for (let from = 0; from < all.length;) {
    let to = from
    while (to < all.length && all[to]!.value === all[from]!.value) to++
    const size = to - from
    const rank = (from + 1 + to) / 2
    for (let i = from; i < to; i++) if (all[i]!.first) ranks += rank
    ties += size ** 3 - size
    from = to
  }
  const n = all.length
  const pairs = a.length * b.length
  const above = ranks - (a.length * (a.length + 1)) / 2
  const spread = (pairs / 12) * (n + 1 - ties / (n * (n - 1)))
  const distance = Math.max(0, Math.abs(above - pairs / 2) - 0.5)
  return {
    effect: (2 * above) / pairs - 1,
    chance: spread > 0 ? tail(distance / Math.sqrt(spread)) : 1,
  }
}

// Benjamini-Hochberg: testing two dozen features finds one by chance, so every chance grows with
// the number of tests. Null values were not tested and stay null.
export function corrected(chances: readonly (number | null)[]): (number | null)[] {
  const tested = chances
    .flatMap((chance, index) => (chance === null ? [] : [{ chance, index }]))
    .sort((a, b) => b.chance - a.chance)
  const result: (number | null)[] = chances.map(() => null)
  let lowest = 1
  tested.forEach(({ chance, index }, i) => {
    lowest = Math.min(lowest, (chance * tested.length) / (tested.length - i))
    result[index] = lowest
  })
  return result
}

// Whether more keywords rose than fell beyond a coin toss.
export function signChance(up: number, down: number) {
  const n = up + down
  return n ? tail(Math.max(0, Math.abs(up - down) - 1) / Math.sqrt(n)) : 1
}
