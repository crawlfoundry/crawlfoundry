import type { Connection, Program, ProgramId } from '@crawlfoundry/contracts/agent/connections'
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
  'claude_code',
  'claude',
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
function isPublic(address: string) {
  const { protocol, port, hostname } = new URL(address)
  return protocol === 'https:' && !port && hostname.includes('.') && !inside.test(hostname)
}
export const isBlocked = (id: GuideId, address: string) => hosted.has(id) && !isPublic(address)
export type AppId = Exclude<GuideId, 'own'>
export const apps = order.filter((id) => id !== 'own')

// Websites without a client form a group of their own, which has no name.
export const customerName = ({
  name,
  sites,
}: {
  name: string | null
  sites: readonly { domain: string }[]
}) => name ?? sites[0]?.domain ?? ''

// One address serves every client and website, so a program is set up once.
const name = 'Crawl Foundry'
const command = 'crawlfoundry'
// For programs that load every tool at once instead of looking for them.
export const compactAddress = (address: string) => address + '?tools=compact'
const query = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
const claudeForm = (page: string, address: string) =>
  `https://claude.ai/${page}/connectors?` +
  query({ modal: 'add-custom-connector', connectorName: name, connectorUrl: address })
export const programLinks = {
  claude: (address: string) => claudeForm('customize', address),
  claudeTeam: (address: string) => claudeForm('admin-settings', address),
  chatgpt: 'https://chatgpt.com/plugins',
  grokBuild: (address: string) =>
    'cursor://anysphere.cursor-deeplink/mcp/install?' +
    query({ name: command, config: btoa(JSON.stringify({ url: address })) }),
}
export const connectorName = name

// Where a command is pasted. Windows starts with PowerShell 5.1, which knows no "&&".
export const terminals = ['unix', 'windows'] as const
export type Terminal = (typeof terminals)[number]
export const usualTerminal = (): Terminal => (/windows/i.test(navigator.userAgent) ? 'windows' : 'unix')
const together = (terminal: Terminal, first: string, second: string) =>
  terminal === 'windows' ? `${first}; if ($LASTEXITCODE -eq 0) { ${second} }` : `${first} && ${second}`
// Some shells read a question mark as a pattern.
const quoted = (address: string) => (address.includes('?') ? `"${address}"` : address)
// Everything a program needs in one line.
export const programCommands = {
  claude_code: (address: string, terminal: Terminal) =>
    together(
      terminal,
      `claude mcp add --transport http --scope user ${command} ${quoted(address)}`,
      `claude mcp login ${command}`,
    ),
  // Signs in on its own right after adding, so a second command would ask twice.
  codex: (address: string) => `codex mcp add ${command} --url ${quoted(address)}`,
  // These two sign in from inside the program.
  antigravity: (address: string) => `agy mcp add --type http ${command} ${quoted(address)}`,
  gemini_cli: (address: string) =>
    `gemini mcp add --transport http --scope user ${command} ${quoted(address)}`,
}
export const signInAgain = { codex: `codex mcp login ${command}`, gemini_cli: `/mcp auth ${command}` }
// Both command lines of Google share a tile.
export const guideOf = (id: ProgramId | null | undefined): AppId | undefined =>
  id === 'gemini_cli' ? 'antigravity' : (id ?? undefined)

// The program behind a connection. Several addresses have to agree, or nobody knows it.
export function programBehind({ client }: Pick<Connection, 'client'>): Program | null {
  if (!client) return null
  const all = client.redirects.map((redirect) => programOf(client.name, redirect))
  const foreign = all.find(({ place }) => place === 'foreign')
  if (foreign) return foreign
  const [first = null] = all
  return first && all.every(({ id }) => id === first.id) ? first : { ...first!, id: null }
}
