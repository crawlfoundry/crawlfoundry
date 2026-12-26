import type {
  Connection,
  ConnectionTargets,
  Program,
  ProgramId,
} from '@crawlfoundry/contracts/agent/connections'
import { programOf } from '@crawlfoundry/contracts/agent/connections'
import type { guideWords } from './context.ts'

// How each program connects, following the manuals of their makers as of 2026-12-25.
// Links and commands stand here only where a manual documents them.
export type GuideId = Exclude<ProgramId, 'gemini_cli'> | 'own'
type GuideWord = (typeof guideWords)[number]
// Each guide has an address of its own.
export const guideWord = {
  claude: 'claude',
  claude_code: 'claude-code',
  chatgpt: 'chatgpt',
  codex: 'codex',
  grok_build: 'grok-build',
  antigravity: 'antigravity',
  own: 'own',
} as const satisfies Record<GuideId, GuideWord>
export const guideAt = (word: GuideWord | undefined) => order.find((id) => guideWord[id] === word)
export const programNames: Record<ProgramId, string> = {
  claude: 'Claude',
  claude_code: 'Claude Code',
  chatgpt: 'ChatGPT',
  codex: 'Codex',
  grok_build: 'Grok Build',
  antigravity: 'Antigravity CLI',
  gemini_cli: 'Gemini CLI',
}
// Who processes what the program reads. Missing: named after the program.
export const makers: Partial<Record<ProgramId, string>> = {
  claude: 'Anthropic',
  claude_code: 'Anthropic',
  chatgpt: 'OpenAI',
  codex: 'OpenAI',
  antigravity: 'Google',
  gemini_cli: 'Google',
}
const order: GuideId[] = [
  'claude',
  'claude_code',
  'chatgpt',
  'codex',
  'grok_build',
  'antigravity',
  'own',
]
// These run in the data center of their maker, so they need a public address.
const hosted: ReadonlySet<GuideId> = new Set(['claude', 'chatgpt'])
const inside =
  /^(?:localhost|.+\.localhost|.+\.local|.+\.internal|\[.*\]|127\..+|10\..+|192\.168\..+|169\.254\..+|172\.(?:1[6-9]|2\d|3[01])\..+)$/
// Claude asks for a public name, HTTPS and the usual port.
export function isPublic(address: string) {
  const { protocol, port, hostname } = new URL(address)
  return protocol === 'https:' && !port && hostname.includes('.') && !inside.test(hostname)
}
export const isBlocked = (id: GuideId, address: string) => hosted.has(id) && !isPublic(address)
// What works now stands first.
export const guides = (address: string) => [
  ...order.filter((id) => !isBlocked(id, address)),
  ...order.filter((id) => isBlocked(id, address)),
]

export type Customer = ConnectionTargets['organizations'][number]['customers'][number]
// Websites without a client form a group of their own, which has no name.
export const customerName = ({ name, sites }: Pick<Customer, 'name' | 'sites'>) =>
  name ?? sites[0]?.domain ?? ''
export const siteOf = (customer: Customer, open: string | null | undefined) =>
  customer.sites.find(({ id }) => id === open) ?? customer.sites[0]
export type Place = { address: string; name: string; command: string }
const word = (text: string) =>
  text
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .replaceAll('ß', 'ss')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 30)
// One client needs no name. With several, address and names keep them apart, because a
// program holds one connection per address.
export function placeOf({ address, organizations }: ConnectionTargets, customer: Customer): Place {
  if (organizations.flatMap(({ customers }) => customers).length < 2)
    return { address, name: 'Crawl Foundry', command: 'crawlfoundry' }
  const known = customerName(customer)
  return {
    address: address + '/' + customer.customerId,
    name: 'Crawl Foundry · ' + known,
    command: 'crawlfoundry-' + (word(known) || customer.customerId.slice(0, 8)),
  }
}
// For programs that load every tool at once instead of looking for them.
export const compactAddress = ({ address }: Place) => address + '?tools=compact'

const query = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
const claudeForm = (page: string, { address, name }: Place) =>
  `https://claude.ai/${page}/connectors?` +
  query({ modal: 'add-custom-connector', connectorName: name, connectorUrl: address })
export const programLinks = {
  claude: (place: Place) => claudeForm('customize', place),
  claudeTeam: (place: Place) => claudeForm('admin-settings', place),
  chatgpt: 'https://chatgpt.com/plugins',
  grokBuild: ({ address, command }: Place) =>
    'cursor://anysphere.cursor-deeplink/mcp/install?' +
    query({ name: command, config: btoa(JSON.stringify({ url: address })) }),
}
export const programCommands = {
  claude_code: ({ address, command }: Place) =>
    `claude mcp add --transport http --scope user ${command} ${address}`,
  claudeCodeSignIn: ({ command }: Place) => `claude mcp login ${command}`,
  codex: ({ address, command }: Place) => `codex mcp add ${command} --url ${address}`,
  codexSignIn: ({ command }: Place) => `codex mcp login ${command}`,
  antigravity: ({ address, command }: Place) => `agy mcp add --type http ${command} ${address}`,
  gemini_cli: ({ address, command }: Place) =>
    `gemini mcp add --transport http --scope user ${command} ${address}`,
  geminiCliSignIn: ({ command }: Place) => `/mcp auth ${command}`,
}

// The program behind a connection. Several addresses have to agree, or nobody knows it.
export function programBehind({ client }: Pick<Connection, 'client'>): Program | null {
  if (!client) return null
  const all = client.redirects.map((redirect) => programOf(client.name, redirect))
  const foreign = all.find(({ place }) => place === 'foreign')
  if (foreign) return foreign
  const [first = null] = all
  return first && all.every(({ id }) => id === first.id) ? first : { ...first!, id: null }
}

// The website the person started from. Only a preselection for the page that confirms,
// which often opens in another tab.
const startKey = 'crawlfoundry-agent-site'
export const startedFrom = {
  read: () => {
    try {
      return localStorage.getItem(startKey)
    } catch {
      return null
    }
  },
  write: (siteId: string) => {
    try {
      localStorage.setItem(startKey, siteId)
    } catch {
      // Without storage the person chooses the website on the next page.
    }
  },
}
