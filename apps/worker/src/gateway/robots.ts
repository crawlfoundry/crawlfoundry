type Rule = { path: string; allow: boolean; exact: boolean }
type Group = { agents: string[]; rules: Rule[]; stop?: boolean }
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
    // The public gateway sends at most one request per second. A stricter
    // or ambiguous request rate requires a different crawl schedule.
    if (external && (key === 'crawl-delay' || key === 'request-rate')) {
      if (!current) throw new Error('robots')
      hasDirective = true
      if (key === 'request-rate' || !/^\d+(?:\.\d+)?$/.test(value) || Number(value) > 1)
        current.stop = true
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
  return (input: string) => {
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
  }
}
