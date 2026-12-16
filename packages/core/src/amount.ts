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
