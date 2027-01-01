// Who wrote a review is never stored. The answer of an owner usually greets that person by
// name, so the name leaves the texts before they are saved.
const mark = '[…]'
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const words = (part: string, flags: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escaped(part)}(?![\\p{L}\\p{N}])`, flags)

export function withoutName(text: string, name: string, part: 'review' | 'answer') {
  const whole = name.normalize('NFC').trim().replace(/\s+/gu, ' ')
  if (!whole) return text
  let left = text.normalize('NFC')
  // Even a pair of UTF-16 units needs at least one unit in the text.
  if (whole.length <= left.length * 2) left = left.replace(words(whole, 'giu'), mark)
  // An answer names one part of it, "Dear Ms Miller". In the review itself the same word can
  // be an ordinary one.
  if (part === 'answer')
    for (const [single] of whole.matchAll(/[^\s,]+/gu))
      if (left.includes(single) && [...single.replace(/[^\p{L}]/gu, '')].length >= 2)
        left = left.replace(words(single, 'gu'), mark)
  return left.replaceAll(`${mark} ${mark}`, mark)
}
