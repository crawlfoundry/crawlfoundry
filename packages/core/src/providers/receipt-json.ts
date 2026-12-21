// A repeated field disappears during JSON.parse. Count object fields outside
// strings and keep original numeric tokens even beyond Number precision.
// The root holder is visited once with the key "". An empty field name
// (e.g. an unknown TLD) is a regular property, a repeated one is ambiguous.
export function receiptJson(
  raw: string,
  decode: (key: string, value: unknown, source?: string) => unknown,
) {
  let fields = (raw.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/:/g)?.length ?? 0) + 1
  const data: unknown = JSON.parse(
    raw,
    function (this: unknown, key: string, value: unknown, context?: { source?: string }) {
      if (!Array.isArray(this)) fields--
      return decode(key, value, context?.source)
    },
  )
  return fields === 0 ? data : null
}

// JSON numbers in settlement fields have to survive conversion to JS values.
// Keep list amounts verbatim until a final result is available for comparison.
export function usageJson(raw: string) {
  return receiptJson(raw, (key, value, source) => {
    if ((key === 'cost' || key === 'total_cost') && typeof value === 'number') return source
    return value
  })
}
