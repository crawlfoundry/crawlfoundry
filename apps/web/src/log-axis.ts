export function logRange(values: number[]): [number, number] {
  const positive = values.filter((v) => v > 0 && Number.isFinite(v))
  if (!positive.length) return [1, 10]
  const low = Math.min(...positive) / 1.8
  const high = Math.max(...positive) * 1.8
  return low > 0 && Number.isFinite(high) ? [low, high] : [1, 10]
}

// Steps of 1, 2 and 5 inside a logarithmic range, at most about six.
export function logTicks(a: number, b: number) {
  if (!(a > 0 && b >= a && Number.isFinite(b))) return []
  const out: number[] = []
  for (let e = Math.floor(Math.log10(a)); e <= Math.ceil(Math.log10(b)); e++)
    for (const m of [1, 2, 5]) {
      const v = m * 10 ** e
      if (v >= a && v <= b) out.push(v)
    }
  const step = Math.max(1, Math.ceil(out.length / 6))
  return out.filter((_, i) => i % step === 0)
}
