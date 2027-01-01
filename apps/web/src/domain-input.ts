import { WebsiteDomain } from '@crawlfoundry/contracts/settings'

// What a person meant with the text in a website field.
// domain: unambiguous. ask: a website was found, but the text said something else
// (e-mail, sentence, typo in the name), so the person sees and confirms it.
// help: no website, with the reason the field explains.
export type DomainInput =
  | { kind: 'domain'; domain: string }
  | { kind: 'ask'; domain: string }
  | { kind: 'help'; reason: DomainHelp }
export type DomainHelp =
  'empty' | 'incomplete' | 'private' | 'mailbox' | 'search' | 'several' | 'unreadable'

// The message for each reason (domain-input-messages.ts).
export const domainHelp = {
  empty: 'diEmpty',
  incomplete: 'diIncomplete',
  private: 'diPrivate',
  mailbox: 'diMailbox',
  search: 'diSearch',
  several: 'diSeveral',
  unreadable: 'diUnreadable',
} as const satisfies Record<DomainHelp, string>

// Any spelling of http(s)://, also doubled: htps://, http//, https:/, hxxps://.
const web = /^(?:h{0,2}[tx]{1,3}p{1,2}s{0,2}\s*(?:[:;]+[\\/]*|[\\/]+)\s*)+/i
// Another prefix such as mailto:, view-source:, sc-domain: or "Website:". Never a port.
const prefix = /^[a-z][a-z0-9+-]*:(?!\d)\s*[\\/]*/i
// Quotes, brackets, bullets and punctuation that come along when copying.
const edges = /^[\s"'`´‘’‚“”„«»‹›<>()[\]{}*•–—,;:.!\\/-]+|[\s"'`´‘’‚“”„«»‹›<>()[\]{}*,;:.!?…&]+$/g
// Networks the fetch service never enters (contracts/network.ts).
const internal = /(?:^|\.)(?:localhost|local|internal|onion|home|invalid|lan|arpa|corp|intranet)$/
const mailboxes =
  /^(?:gmail|googlemail|gmx|web|t-online|outlook|hotmail|live|yahoo|icloud|me|aol|freenet|posteo|mailbox|proton|protonmail)\.(?:com|de|net|org|at|ch|me)$/
const searches = /^(?:www\.)?(?:google\.[a-z.]+|bing\.com|duckduckgo\.com)$/

export const bareDomain = (domain: string) => domain.replace(/^www\./, '')

function parse(text: string) {
  const url = URL.parse('https://' + text.replace(web, ''))
  return url && { url, host: url.hostname.replace(/\.$/, '') }
}
function website(host: string) {
  // No public ending has one letter, and www needs a name behind it.
  if (internal.test(host) || /\.[a-z]$/.test(host) || /^www\.[^.]+$/.test(host)) return undefined
  return WebsiteDomain.safeParse(host).data
}
function inText(text: string) {
  const words = text.split(/[\s,;|"'<>()[\]]+/).map((word) => word.replace(edges, ''))
  const marked = words.filter((word) => /^www\./i.test(word) || web.test(word))
  const hosts = (marked.length ? marked : words).flatMap((word) => {
    const found = website(parse(word)?.host ?? '')
    return found && !(word.includes('@') && mailboxes.test(found)) ? [found] : []
  })
  return hosts.filter((host, i) => hosts.findIndex((h) => bareDomain(h) === bareDomain(host)) === i)
}

export function readDomainInput(raw: string): DomainInput {
  const help = (reason: DomainHelp): DomainInput => ({ kind: 'help', reason })
  const ask = (domain: string): DomainInput => ({ kind: 'ask', domain })
  // Invisible characters from copied pages. The joiners belong to some scripts.
  // A line break separates words. The address parser would drop it.
  const text = raw
    .replace(/(?![\u200c\u200d])\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .replace(edges, '')
  if (!text) return help('empty')
  const direct = parse(text)
  if (direct) {
    const { url, host } = direct
    const domain = website(host)
    if (domain && searches.test(host) && (url.search || /^\/(?:search|url)/.test(url.pathname))) {
      const target = url.searchParams.get('url') ?? url.searchParams.get('q') ?? ''
      const [found, ...more] = inText(target.replace(prefix, (p) => (web.test(p) ? p : '')))
      return found && !more.length ? ask(found) : help('search')
    }
    if (domain && !url.username && !url.password) return { kind: 'domain', domain }
    if (domain && !text.includes(' ')) return mailboxes.test(domain) ? help('mailbox') : ask(domain)
    if (internal.test(host) || (/[.:[]/.test(text) && /^(?:[\d.]+|\[.*\])$/.test(host)))
      return help('private')
  }
  if (/^(?:file|data|javascript|blob|about|[a-z]):(?!\d)/i.test(text)) return help('unreadable')
  if (!web.test(text) && prefix.test(text)) {
    const inner = readDomainInput(text.replace(prefix, ''))
    return inner.kind === 'domain' ? ask(inner.domain) : inner
  }
  // A comma, a space or a second dot where one dot belongs: "shop,de", "shop .de", "shop..de".
  const address = text.replace(web, '')
  const dotted = website(parse(address.replaceAll(',', '.'))?.host ?? '')
  if (dotted && /^[^\s/]*,[a-z]{2,}(?:[/?#]|$)/i.test(address)) return ask(dotted)
  const [found, ...more] = inText(text)
  if (more.length) return help('several')
  if (/(?:^|\.)xn--/i.test(address)) return help('unreadable')
  if (found) return ask(found)
  const joined = website(parse(address.replace(/\s*(?:[.…]\s*)+/g, '.'))?.host ?? '')
  if (joined) return ask(joined)
  if (/@/.test(text)) return help('mailbox')
  return help(/^[\p{L}\p{N}\s.-]+$/u.test(address) ? 'incomplete' : 'unreadable')
}

// The website a field works with. A field that shows DomainAnswer also shows the
// question for an unclear text, so sending the form answers it.
export function foundDomain(raw: string): string | undefined {
  const input = readDomainInput(raw)
  return input.kind === 'help' ? undefined : input.domain
}

// The website of a field without room for a question: only what is unambiguous.
export function normalizeDomainInput(raw: string): string | undefined {
  const input = readDomainInput(raw)
  return input.kind === 'domain' ? input.domain : undefined
}
