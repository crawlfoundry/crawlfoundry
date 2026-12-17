// Lighthouse 10 scoring: log-normal curves (mobile) and weights. Speed Index is
// not measured, so FCP 10, LCP 25, TBT 30 and CLS 25 are scaled to their sum.
const curves = {
  fcp: { p10: 1800, median: 3000, weight: 10 },
  lcp: { p10: 2500, median: 4000, weight: 25 },
  tbt: { p10: 200, median: 600, weight: 30 },
  cls: { p10: 0.1, median: 0.25, weight: 25 },
} as const
// Rule set 13. Lighthouse 10 desktop curves with the same weights.
const desktopCurves = {
  fcp: { p10: 934, median: 1600, weight: 10 },
  lcp: { p10: 1200, median: 2400, weight: 25 },
  tbt: { p10: 150, median: 350, weight: 30 },
  cls: { p10: 0.1, median: 0.25, weight: 25 },
} as const

function erf(x: number) {
  const sign = Math.sign(x)
  const v = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * v)
  const y =
    t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))))
  return sign * (1 - y * Math.exp(-v * v))
}

export function curveScore(metric: keyof typeof curves, value: number, desktop = false) {
  if (value <= 0) return 1
  const { p10, median } = (desktop ? desktopCurves : curves)[metric]
  const standardized = (Math.log(value / median) * 0.9061938024368232) / -Math.log(p10 / median)
  return Math.min(1, Math.max(0, (1 - erf(standardized)) / 2))
}

export function labScore(
  values: { fcp: number | null; lcp: number | null; tbt: number; cls: number },
  desktop = false,
) {
  let total = 0
  let weights = 0
  for (const metric of ['fcp', 'lcp', 'tbt', 'cls'] as const) {
    const value = values[metric]
    if (value === null) continue
    total += curveScore(metric, value, desktop) * curves[metric].weight
    weights += curves[metric].weight
  }
  return weights ? Math.round((total / weights) * 100) : 0
}

// Largest session window of unexpected layout shifts: gaps below 1 s, at most 5 s.
export function cumulativeShift(shifts: readonly (readonly [number, number])[]) {
  let best = 0
  let current = 0
  let start = 0
  let last = -Infinity
  for (const [at, value] of [...shifts].sort((a, b) => a[0] - b[0])) {
    if (at - last > 1000 || at - start > 5000) {
      current = 0
      start = at
    }
    current += value
    last = at
    best = Math.max(best, current)
  }
  return Math.round(best * 1000) / 1000
}

// Long task time above 50 ms between FCP and TTI (or the end of observation).
export function blockingTime(tasks: readonly (readonly [number, number])[], fcp: number, end: number) {
  let sum = 0
  for (const [start, duration] of tasks) {
    const clipped = Math.min(start + duration, end) - Math.max(start, fcp)
    if (clipped > 50) sum += clipped - 50
  }
  return Math.round(sum)
}

// Time to Interactive as in Lighthouse: the first window of 5 s after FCP with no
// long task and at most two requests in flight. TTI is the end of the last long
// task before that window, or FCP. Undefined until such a window was observed.
export function interactiveAt(
  fcp: number,
  tasks: readonly (readonly [number, number])[],
  requests: readonly (readonly [number, number])[],
  observed: number,
) {
  const ends = tasks.map(([start, duration]) => start + duration).filter((end) => end > fcp)
  for (const begin of [fcp, ...ends.sort((a, b) => a - b)]) {
    const until = begin + 5000
    if (until > observed) return undefined
    if (tasks.some(([start, duration]) => start < until && start + duration > begin)) continue
    const points = requests
      .filter(([start, end]) => start < until && end > begin)
      .flatMap(([start, end]): [number, number][] => [
        [Math.max(start, begin), 1],
        [Math.min(end, until), -1],
      ])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    let busy = 0
    let quiet = true
    for (const [, step] of points) if ((busy += step) > 2) quiet = false
    if (quiet) return Math.round(begin)
  }
  return undefined
}
