type Rule = { path: string; bytes: number; allow: boolean; exact: boolean }
type Group = { agents: string[]; rules: Rule[]; stop?: boolean; delay?: number }
const units: Record<string, number> = { s: 1, m: 60, h: 3600 }
// Seconds between two requests, or undefined for an ambiguous value.
function spacing(key: string, value: string) {
  if (key === 'crawl-delay') return /^\d{1,5}(?:\.\d{1,3})?$/.test(value) ? Number(value) : undefined
  const rate = /^(\d{1,5})\s*\/\s*(\d{1,5})\s*([smh]?)$/i.exec(value)
  const count = Number(rate?.[1])
  return rate && count > 0
    ? (Number(rate[2]) * (units[rate[3]?.toLowerCase() || 's'] ?? 1)) / count
    : undefined
}
function matches(rule: Rule, path: string) {
  if (!rule.path.includes('*')) return rule.exact ? path === rule.path : path.startsWith(rule.path)
  const parts = rule.path.split('*')
  const prefix = parts[0]!
  if (!path.startsWith(prefix)) return false
  let start = prefix.length
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!
    if (rule.exact && i === parts.length - 1)
      return start + part.length <= path.length && path.endsWith(part)
    const at = path.indexOf(part, start)
    if (at < 0) return false
    start = at + part.length
  }
  return true
}

// Decode only unreserved ASCII. Escaped reserved octets stay distinct from
// delimiters and wildcard syntax. Count each escaped byte once for precedence.
function normalized(value: string) {
  return value.replace(/%[\da-f]{2}|%|[^\x21-\x7e]/giu, (part) => {
    if (part.length === 3) {
      const char = String.fromCharCode(parseInt(part.slice(1), 16))
      return /[a-z0-9._~-]/i.test(char) ? char : part.toUpperCase()
    }
    return encodeURIComponent(part)
  })
}

export function robots(source: string, external = false) {
  // A site that answers every address with its web page has no robots.txt.
  const text = /^\uFEFF?\s*<(?:!|html|head|body)/i.test(source) ? '' : source
  const groups: Group[] = []
  const sitemaps: string[] = []
  let current: Group | undefined
  let count = 0
  let hasDirective = false
  let readable = false
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.split('#', 1)[0]?.trim()
    if (!line) continue
    if (++count > 16_384 || line.length > 4096) throw new Error('robots')
    const separator = line.indexOf(':')
    if (separator < 1) continue
    const key = line.slice(0, separator).trim().toLowerCase()
    if (/^[a-z][a-z0-9_-]*$/.test(key)) readable = true
    const value = line.slice(separator + 1).trim()
    if (key === 'sitemap') {
      if (/^https?:\/\//i.test(value) && value.length <= 2048 && sitemaps.length < 100)
        sitemaps.push(value)
      continue
    }
    if (key === 'user-agent') {
      if (!value) continue
      if (!current || hasDirective) {
        current = { agents: [], rules: [] }
        groups.push(current)
        hasDirective = false
      }
      current.agents.push(value.toLowerCase())
      continue
    }
    // The public gateway spaces its requests by the strictest applicable rate.
    // An ambiguous rate stops the crawl instead of guessing.
    if (external && (key === 'crawl-delay' || key === 'request-rate')) {
      if (!current) continue
      hasDirective = true
      const seconds = spacing(key, value)
      if (seconds === undefined || seconds > 86_400) current.stop = true
      else current.delay = Math.max(current.delay ?? 0, seconds)
      continue
    }
    if (key !== 'disallow' && key !== 'allow') continue
    if (!current) continue
    hasDirective = true
    if (!value) continue
    if (value.length > 2048) throw new Error('robots')
    // Google reads "Disallow: *?s=" and "Disallow: page" as patterns from the root.
    const pattern = value[0] === '/' || value[0] === '*' ? value : '/' + value
    const exact = pattern.endsWith('$')
    const path = normalized(exact ? pattern.slice(0, -1) : pattern)
    const bytes = path.replace(/%[\dA-F]{2}/g, '.').length
    current.rules.push({ path, bytes, allow: key === 'allow', exact })
  }
  if (count && !readable) throw new Error('robots')
  const specific = groups.filter((g) => g.agents.includes('crawlfoundry'))
  const selected = specific.length ? specific : groups.filter((g) => g.agents.includes('*'))
  if (selected.some((group) => group.stop)) throw new Error('robots')
  const applicable = selected.flatMap((g) => g.rules)
  if (applicable.length > 10_000) throw new Error('robots')
  // Milliseconds the gateway keeps between two requests to this host.
  const delay = Math.ceil(Math.max(0, ...selected.map((g) => g.delay ?? 0)) * 1000)
  return Object.assign(
    (input: string) => {
      const path = normalized(input)
      let winner: Rule | undefined
      for (const rule of applicable) {
        if (!matches(rule, path)) continue
        if (!winner || rule.bytes > winner.bytes || (rule.bytes === winner.bytes && rule.allow))
          winner = rule
      }
      return winner?.allow ?? true
    },
    { delay, sitemaps },
  )
}
