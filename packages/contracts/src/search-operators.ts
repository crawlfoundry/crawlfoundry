// Search operators can change the purchase price. Lookups only buy standard searches
// without optional paid extensions, so a phrase with one is refused before its price.
// How the supplier tells a word such as "Schmid:" from a command is unknown, so it counts.
const operator =
  /(?:allinanchor|allintext|allintitle|allinurl|cache|define|filetype|id|inanchor|info|intext|intitle|inurl|link|site)\s*:/iu

const questionOperator = new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_])` + operator.source, 'iu')

function containsOperator(key: string, pattern: RegExp) {
  // Check encoded ASCII as well. A literal percent is escaped separately for transmission.
  const clean = key.replace(/\p{Cf}/gu, '')
  if (pattern.test(clean)) return true
  const decoded = clean.replace(/%(?:25)*([0-9a-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  )
  return pattern.test(decoded)
}

export function hasOperator(key: string) {
  return containsOperator(key, operator)
}

export function hasQuestionOperator(keyword: string) {
  return containsOperator(keyword, questionOperator)
}
