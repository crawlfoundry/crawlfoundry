type Rule = { path: string; allow: boolean; exact: boolean }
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
  let i = 0,
    j = 0,
    star = -1,
    retry = 0
  while (i < path.length) {
    if (j === rule.path.length && !rule.exact) return true
    const token = rule.path[j]
    if (token === '*') {
      star = j++
      retry = i
    } else if (token === path[i]) {
      i++
      j++
    } else if (star < 0) return false
    else {
      j = star + 1
      i = ++retry
    }
  }
  while (rule.path[j] === '*') j++
  return j === rule.path.length
}

// Lenient like Google: a malformed line, an unknown key, a rule without a group or
// an unreadable escape is ignored. Only the first 512 KiB, 16,384 lines and 10,000
// applicable rules count. An ambiguous crawl delay still stops the crawl (it is a
// politeness rule). Sitemap lines are collected as absolute URLs.
export function robots(text: string, external = false) {
  const groups: Group[] = []
  const sitemaps: string[] = []
  let current: Group | undefined
  let count = 0
  let hasDirective = false
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.split('#', 1)[0]?.trim()
    if (!line) continue
    if (++count > 16_384) break
    if (line.length > 4096) continue
    const separator = line.indexOf(':')
    if (separator < 1) continue
    const key = line.slice(0, separator).trim().toLowerCase()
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
    // An encoded * or $ would turn into a wildcard after decoding. Ignore such a line.
    if (!value || value.length > 2048 || /%(?:2a|24)/i.test(value)) continue
    // Google reads "Disallow: *?s=" and "Disallow: page" as patterns from the root.
    const pattern = value[0] === '/' || value[0] === '*' ? value : '/' + value
    const exact = pattern.endsWith('$')
    let path: string
    try {
      path = decodeURIComponent(
        (exact ? pattern.slice(0, -1) : pattern).replace(/%(?![0-9a-f]{2})/gi, '%25'),
      )
    } catch {
      continue
    }
    if (/\p{Cc}/u.test(path)) continue
    current.rules.push({ path, allow: key === 'allow', exact })
  }
  const specific = groups.filter((g) => g.agents.includes('crawlfoundry'))
  const selected = specific.length ? specific : groups.filter((g) => g.agents.includes('*'))
  if (selected.some((group) => group.stop)) throw new Error('robots')
  const applicable = selected.flatMap((g) => g.rules)
  applicable.splice(10_000)
  // Milliseconds the gateway keeps between two requests to this host.
  const delay = Math.round(Math.max(0, ...selected.map((g) => g.delay ?? 0)) * 1000)
  return Object.assign(
    (input: string) => {
      let path = input
      try {
        path = decodeURIComponent(input)
      } catch {
        // A path the crawl accepted is always decodable. Match the raw form otherwise.
      }
      let winner: Rule | undefined
      for (const rule of applicable) {
        if (!matches(rule, path)) continue
        if (
          !winner ||
          rule.path.length > winner.path.length ||
          (rule.path.length === winner.path.length && rule.allow)
        )
          winner = rule
      }
      return winner?.allow ?? true
    },
    { delay, sitemaps },
  )
}
