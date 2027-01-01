import { z } from 'zod'
import type { ProgramId, ProblemCode, Run } from './protocol.ts'

export const mcpName = 'crawlfoundry'
export const mcpUrl = 'http://gate:8700/mcp'
export const toolName = (name: string) => `mcp__${mcpName}__${name}`
export function offeredTools(program: ProgramId, tools: Run['tools']) {
  const names = new Set(tools.map((tool) => toolName(tool.name)))
  // Claude retains this built-in even with --tools ''. It only ends the conversation.
  if (program === 'claude') names.add('EndConversation')
  return names
}

export type Line = {
  text?: string
  // A part of a longer answer.
  append?: string
  error?: string
  // Tools the program really offers to the model or has just used.
  tools?: string[]
  tokens?: { input: number; output: number }
  until?: number
}
type Adapter = {
  env: Record<string, string>
  // Null when the program has no such command. Then the key file decides.
  status: string[] | null
  method(output: string): 'subscription' | 'key' | 'other'
  until(output: string): number | null
  // The provider's own sign-in. Null where the provider allows keys only.
  signIn: { subscription: string[]; other: string[] } | null
  // How the program receives an API key: from its environment or its own login.
  key: { env: string } | { login: string[] }
  args(run: Run, files: { system: string; mcp: string }): string[]
  prompt(run: Run): string
  line(event: Record<string, unknown>): Line
}
const record = z.record(z.string(), z.unknown())
const object = (value: unknown) => record.safeParse(value).data ?? {}
const string = (value: unknown) => (typeof value === 'string' ? value : undefined)
const count = (value: unknown) => (Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : 0)
const usage = (value: unknown) => {
  const { input_tokens, output_tokens } = object(value)
  return { input: count(input_tokens), output: count(output_tokens) }
}

const claude: Adapter = {
  env: {
    CLAUDE_CONFIG_DIR: '/login/claude',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  },
  status: ['auth', 'status'],
  method(output) {
    const method = /"authMethod"\s*:\s*"([\w.]+)"/.exec(output)?.[1]
    if (method === 'claude.ai' || method === 'oauth_token') return 'subscription'
    return method === 'api_key' || method === 'api_key_helper' ? 'key' : 'other'
  },
  until(output) {
    const raw = /"loginExpiresAt"\s*:\s*("?)([^",}\s]+)\1/.exec(output)?.[2]
    if (!raw) return null
    const at = /^\d+$/.test(raw) ? Number(raw) * (raw.length < 12 ? 1000 : 1) : Date.parse(raw)
    return at > 0 ? at : null
  },
  signIn: { subscription: ['auth', 'login'], other: [] },
  key: { env: 'ANTHROPIC_API_KEY' },
  args: (run, files) => [
    '-p',
    ...['--output-format', 'stream-json'],
    '--verbose',
    // Disable shell, files and web. Claude can still end the conversation.
    ...['--tools', ''],
    '--strict-mcp-config',
    ...['--mcp-config', files.mcp],
    ...['--allowedTools', run.tools.map((tool) => toolName(tool.name)).join(',')],
    ...['--permission-mode', 'dontAsk'],
    ...['--setting-sources', 'project'],
    '--disable-slash-commands',
    '--no-session-persistence',
    ...['--max-turns', String(run.limits.rounds)],
    ...['--system-prompt-file', files.system],
    ...(run.model ? ['--model', run.model] : []),
  ],
  prompt: (run) => run.input,
  line(event) {
    if (event.type === 'system' && event.subtype === 'init')
      return { tools: z.array(z.string()).catch(['?']).parse(event.tools) }
    if (event.type === 'assistant') {
      const blocks = object(event.message).content
      if (Array.isArray(blocks))
        return {
          tools: blocks
            .map(object)
            .filter((block) => block.type === 'tool_use' || block.type === 'server_tool_use')
            .map((block) => string(block.name) ?? '?'),
        }
    }
    if (event.type === 'system' && event.subtype === 'api_retry') {
      const at = count(object(event.usage_limit).resets_at)
      return at ? { until: at * 1000 } : {}
    }
    if (event.type !== 'result') return {}
    const tokens = usage(event.usage)
    const text = string(event.result) ?? ''
    if (event.is_error === true || event.subtype !== 'success')
      return { error: text || (string(event.subtype) ?? 'error'), tokens }
    return { text, tokens }
  },
}

const codex: Adapter = {
  env: { CODEX_HOME: '/login/codex' },
  status: ['login', 'status'],
  method: (output) =>
    /using ChatGPT/i.test(output) ? 'subscription' : /API key/i.test(output) ? 'key' : 'other',
  until: () => null,
  signIn: { subscription: ['login', '--device-auth'], other: ['login'] },
  key: { login: ['login', '--with-api-key'] },
  args: (run) => [
    'exec',
    '--json',
    '--ephemeral',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '--ignore-rules',
    ...['--sandbox', 'read-only'],
    ...[
      'approval_policy="never"',
      'web_search="disabled"',
      'features.shell_tool=false',
      'features.view_image=false',
      'features.apps=false',
      'check_for_update_on_startup=false',
      'analytics.enabled=false',
      `mcp_servers.${mcpName}.url="${mcpUrl}"`,
      `mcp_servers.${mcpName}.bearer_token_env_var="CF_RUN_TOKEN"`,
      `mcp_servers.${mcpName}.required=true`,
      `mcp_servers.${mcpName}.default_tools_approval_mode="approve"`,
      `mcp_servers.${mcpName}.enabled_tools=${JSON.stringify(run.tools.map((tool) => tool.name))}`,
    ].flatMap((value) => ['-c', value]),
    ...(run.model ? ['--model', run.model] : []),
    '-',
  ],
  // codex exec has no separate system prompt.
  prompt: (run) => run.system + '\n\n---\n\n' + run.input,
  line(event) {
    if (event.type === 'error') return { error: string(event.message) ?? 'error' }
    if (event.type === 'turn.failed') return { error: string(object(event.error).message) ?? 'error' }
    if (event.type === 'turn.completed') return { tokens: usage(event.usage) }
    if (event.type !== 'item.completed') return {}
    const item = object(event.item)
    // Any item that only a built-in tool can produce ends the run.
    if (['command_execution', 'file_change', 'web_search'].includes(String(item.type)))
      return { tools: [String(item.type)] }
    return item.type === 'agent_message' ? { text: string(item.text) ?? '' } : {}
  },
}

// The tools, the key-only sign-in and the connection to the bridge are fixed in
// /etc/gemini-cli/settings.json, which outranks every other setting.
const gemini: Adapter = {
  env: {
    GEMINI_CLI_HOME: '/login/gemini',
    GEMINI_CLI_NO_RELAUNCH: '1',
    GEMINI_SYSTEM_MD: '/work/system.txt',
  },
  status: null,
  method: () => 'key',
  until: () => null,
  signIn: null,
  key: { env: 'GEMINI_API_KEY' },
  args: (run) => [
    ...['--output-format', 'stream-json'],
    ...['--approval-mode', 'default'],
    ...['--allowed-mcp-server-names', mcpName],
    ...(run.model ? ['--model', run.model] : []),
  ],
  prompt: (run) => run.input,
  line(event) {
    if (event.type === 'tool_use') {
      const prefix = `mcp_${mcpName}_`
      const name = string(event.tool_name) ?? '?'
      return { tools: [name.startsWith(prefix) ? toolName(name.slice(prefix.length)) : name] }
    }
    if (event.type === 'message' && event.role === 'assistant')
      return { append: string(event.content) ?? '' }
    if (event.type === 'error' && event.severity === 'error')
      return { error: string(event.message) ?? 'error' }
    if (event.type !== 'result') return {}
    const tokens = usage(event.stats)
    return event.status === 'success'
      ? { tokens }
      : { error: string(object(event.error).message) ?? 'error', tokens }
  },
}
export const adapters: Record<ProgramId, Adapter> = { claude, codex, gemini }

// Turns a provider message into one of our codes. The text itself never leaves
// the computer. The wording of Claude Code is documented. Codex and Gemini do
// not document theirs, so an unknown text stays a plain error.
const signedOut =
  /not logged in|log ?in (expired|reached its time limit)|authentication required|sign in again|invalid api key|api key not valid|401 unauthorized/i
const limited = /hit your .{0,40}limit|usage limit|exceeded your current quota|quota.{0,40}exhausted/i
const outdated =
  /newer (version )?(of .{0,40})?(is )?required|needs a newer version|requires a newer version|please upgrade/i
export function classify(
  message: string,
  now = Date.now(),
): { code: ProblemCode; until: number | null } {
  if (signedOut.test(message)) return { code: 'signed_out', until: null }
  if (limited.test(message)) return { code: 'limit', until: resets(message, now) }
  return { code: outdated.test(message) ? 'outdated' : 'error', until: null }
}
const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
// "resets 3:45pm" or "resets Mon 12:00am". The container runs in UTC.
export function resets(message: string, now: number) {
  const found = /resets (?:(sun|mon|tue|wed|thu|fri|sat)\w* )?(\d{1,2})(?::(\d{2}))? ?(am|pm)/i.exec(
    message,
  )
  if (!found) return null
  const [, day, hour, minute = '0', half = ''] = found
  const at = new Date(now)
  at.setUTCHours((Number(hour) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0), Number(minute), 0, 0)
  if (day) at.setUTCDate(at.getUTCDate() + ((days.indexOf(day.toLowerCase()) - at.getUTCDay() + 7) % 7))
  if (at.getTime() <= now) at.setUTCDate(at.getUTCDate() + (day ? 7 : 1))
  return at.getTime()
}
