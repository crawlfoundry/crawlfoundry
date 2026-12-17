// Validated DecimalAmount values are non-negative with up to 18 fractional digits.
export const scale = 10n ** 18n

export function units(value: string) {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(18, '0'))
}

// Divisors are powers of ten. Keep sub-cent precision in serializable evidence.
export function decimal(value: bigint, divisor: bigint = scale) {
  const fraction = (value % divisor)
    .toString()
    .padStart(divisor.toString().length - 1, '0')
    .replace(/0+$/, '')
  return String(value / divisor) + (fraction ? '.' + fraction : '')
}

// Exact EUR of a USD amount at a stored rate, rounded up to 10 decimals (the
// precision of stored provider costs). Cents are rounded once per order.
export function eurOfUsd(usd: string, eurPerUsd: string) {
  const exact = units(usd) * units(eurPerUsd)
  const step = scale * 10n ** 8n
  return decimal((exact + step - 1n) / step, 10n ** 10n)
}
export function eurOfCents(cents: number) {
  return decimal(BigInt(cents), 100n)
}
