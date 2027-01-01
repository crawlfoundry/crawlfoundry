const gaps = {
  text: /\s+/gu,
  excerpt: /[\p{Cc}\p{Cf}\s]+/gu,
  line: /[\p{Cc}\s]+/gu,
  hex: /\s+/gu,
  href: /[\p{Cc}\s]+/gu,
}

export function foldWhitespace(source: string, kind: keyof typeof gaps = 'text') {
  const space = kind === 'hex' || kind === 'href' ? '' : ' '
  let result = ''
  let gap = false
  for (let start = 0; start < source.length;) {
    let end = start + 32_768
    if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1]!)) end--
    const part = source.slice(start, end).replace(gaps[kind], space)
    // Merge runs before removing invisible characters.
    const joined = gap && part.startsWith(' ') ? part.slice(1) : part
    gap = part.endsWith(' ')
    result += kind === 'line' ? joined.replace(/[\p{Cf}\p{Cs}]/gu, '') : joined
    start = end
  }
  return result
}

export const comparableText = (text: string) =>
  foldWhitespace(text.normalize('NFKC').toLowerCase()).trim()

// The first characters of a text, never half of an emoji. Such a half is refused as no text at all.
export const firstChars = (text: string, most: number) =>
  text.slice(0, most).replace(/[\uD800-\uDBFF]$/, '')

export const visibleIssue = { params: { issue: 'visible_text_required' } }
export const visibleText = (value: string) =>
  /[^\s\p{Cc}\p{Cf}\p{M}\p{Default_Ignorable_Code_Point}]/u.test(value)
