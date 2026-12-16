type Rule = { path: string; allow: boolean; exact: boolean }
type Group = { agents: string[]; rules: Rule[]; stop?: boolean; delay?: number }
const units: Record<string, number> = { s: 1, m: 60, h: 3600 }
// Seconds between two requests, or undefined for an ambiguous value.
function spacing(key: string, value: string) {
  if (key === 'crawl-delay')
    return /^\d{1,5}(?:\.\d{1,3})?$/.test(value) ? Number(value) : undefined
  const rate = /^(\d{1,5})\s*\/\s*(\d{1,5})\s*([smh]?)$/i.exec(value)
  const count = Number(rate?.[1])
  return rate && count > 0 ? (Number(rate[2]) * (units[rate[3]?.toLowerCase() || 's'] ?? 1)) / count : undefined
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

// This static crawler accepts a conservative path subset. A malformed policy
// or a policy larger than the processing budget never authorizes a request.
export function robots(text: string, external = false) {
  const groups: Group[] = []
  let current: Group | undefined
  let count = 0
  let hasDirective = false
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.split('#', 1)[0]?.trim()
    if (!line) continue
    if (++count > 4096 || line.length > 2048) throw new Error('robots')
    const separator = line.indexOf(':')
    if (separator < 1) throw new Error('robots')
    const key = line.slice(0, separator).trim().toLowerCase()
    const value = line.slice(separator + 1).trim()
    if (key === 'user-agent') {
      if (!value) throw new Error('robots')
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
      if (!current) throw new Error('robots')
      hasDirective = true
      const seconds = spacing(key, value)
      if (seconds === undefined || seconds > 86_400) current.stop = true
      else current.delay = Math.max(current.delay ?? 0, seconds)
      continue
    }
    if (key !== 'disallow' && key !== 'allow') continue
    if (!current) throw new Error('robots')
    hasDirective = true
    if (!value) continue
    if (value[0] !== '/' || value.length > 600 || /%(?:2a|24|2f|23|25|5c)/i.test(value))
      throw new Error('robots')
    const exact = value.endsWith('$')
    const path = decodeURIComponent(exact ? value.slice(0, -1) : value)
    if (/\p{Cc}/u.test(path)) throw new Error('robots')
    current.rules.push({ path, allow: key === 'allow', exact })
  }
  const specific = groups.filter((g) => g.agents.includes('crawlfoundry'))
  const selected = specific.length ? specific : groups.filter((g) => g.agents.includes('*'))
  if (selected.some((group) => group.stop)) throw new Error('robots')
  const applicable = selected.flatMap((g) => g.rules)
  if (applicable.length > 1024) throw new Error('robots')
  // Milliseconds the gateway keeps between two requests to this host.
  const delay = Math.round(Math.max(0, ...selected.map((g) => g.delay ?? 0)) * 1000)
  return Object.assign((input: string) => {
    const path = decodeURIComponent(input)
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
  }, { delay })
}
