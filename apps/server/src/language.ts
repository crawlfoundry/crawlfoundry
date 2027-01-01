import type { Language } from '@crawlfoundry/contracts/session'

export function requestLanguage(request: Request): Language {
  let language: Language = 'en'
  let best = 0
  for (const entry of request.headers.get('Accept-Language')?.split(',') ?? []) {
    const match = /^(de|en)(?:-[\w-]+)?(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(
      entry.trim(),
    )
    if (!match) continue
    const weight = Number(match[2] ?? 1)
    if (weight > best) {
      best = weight
      language = match[1]?.toLowerCase() === 'de' ? 'de' : 'en'
    }
  }
  return language
}
