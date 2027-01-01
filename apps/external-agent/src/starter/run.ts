import { z } from 'zod'
import type {
  ComputerReply,
  StarterEvent,
  StarterMessage,
  StarterProblem,
  StarterResponse,
  StarterTask,
} from '@crawlfoundry/contracts/computer'
import { adapters, classify, mcpName, toolName } from '../computer/programs.ts'
import { looksSecret } from '../computer/protocol.ts'
import { Denied } from '../computer/remote.ts'
import { argumentsFor, checkProgram, execute, installed, isolated, type Program } from './program.ts'
import { serveTools } from './mcp.ts'

export type Send = (message: StarterMessage, signal: AbortSignal) => Promise<StarterResponse>
const object = z.record(z.string(), z.unknown())
const delta = z.object({
  type: z.literal('content_block_delta'),
  delta: z.object({ type: z.literal('text_delta'), text: z.string() }),
})
const allowed = new Set([
  'query_data',
  'describe_query',
  'show',
  'open_view',
  'propose_task',
  'propose_purchase',
  'ask_back',
])

// Serialize chunks and tool calls, including a flush before each call.
function stream(task: StarterTask, send: Send, stop: AbortController) {
  const { id, generation } = task
  let seq = 0
  let chain = Promise.resolve()
  let text = ''
  let total = ''
  let finished = false
  function enqueue(event: StarterEvent) {
    const next = chain.then(async () => {
      if (finished || looksSecret(JSON.stringify(event))) throw new Denied(403)
      stop.signal.throwIfAborted()
      const packet = { op: 'event' as const, id, generation, seq: ++seq, event }
      const response = await send(packet, stop.signal).catch((error: unknown) => {
        if (error instanceof Denied || stop.signal.aborted) throw error
        return send(packet, stop.signal)
      })
      if (response.op !== 'ack') throw new Denied(409)
      if (response.reply?.finish) {
        finished = true
        stop.abort()
      }
      return response.reply
    })
    chain = next.then(
      () => undefined,
      () => stop.abort(),
    )
    return next
  }
  function flush() {
    while (text) {
      let end = Math.min(8000, text.length)
      if (/[\uD800-\uDBFF]/u.test(text[end - 1]!)) end--
      if (!end) break
      enqueue({ kind: 'chunk', text: text.slice(0, end) }).catch(() => stop.abort())
      text = text.slice(end)
    }
  }
  return {
    flush,
    enqueue,
    async tool(input: { name: string; arguments: Record<string, unknown> }): Promise<ComputerReply> {
      flush()
      const reply = await enqueue({ kind: 'tool', ...input })
      if (!reply) throw new Denied(409)
      return reply
    },
    append(value: string) {
      total += value
      if (total.length > 32_000 || looksSecret(total)) throw new Denied(413)
      text += value
    },
    get hasText() {
      return Boolean(total)
    },
  }
}

async function start(
  task: StarterTask,
  program: Program,
  dir: string,
  output: ReturnType<typeof stream>,
  signal: AbortSignal,
): Promise<StarterEvent> {
  const tools = task.request.kind === 'chat' ? task.request.tools : []
  if (tools.some((tool) => !allowed.has(tool.name))) throw new Denied(403)
  const names = new Set(tools.map((tool) => toolName(tool.name)))
  if (!tools.length) names.add('StructuredOutput')
  else names.add('EndConversation')
  const server = tools.length ? await serveTools(tools, (input) => output.tool(input)) : undefined
  let initialized = false
  let calls = 0
  let rounds = 0
  function guard(value: unknown) {
    const part = object.parse(value)
    if (part.type === 'message_start') {
      calls = 0
      if (++rounds > 8) throw new Denied(403)
    }
    if (part.type !== 'content_block_start') return
    const block = object.parse(part.content_block)
    if (block.type === 'server_tool_use') throw new Denied(403)
    if (
      block.type === 'tool_use' &&
      (typeof block.name !== 'string' || !names.has(block.name) || ++calls > 4)
    )
      throw new Denied(403)
  }
  const heard: { result?: StarterEvent } = {}
  function line(raw: string) {
    const event = object.parse(JSON.parse(raw))
    const parsed = adapters.claude.line(event)
    if (event.type === 'assistant' && parsed.tools) {
      if (
        !initialized ||
        heard.result ||
        parsed.tools.length > 4 ||
        parsed.tools.some((name) => !names.has(name))
      )
        throw new Denied(403)
      return
    }
    if (parsed.tools) {
      if (event.mcp_servers !== undefined) {
        const servers = z.array(z.object({ name: z.string() })).parse(event.mcp_servers)
        if (servers.some((item) => !server || item.name !== mcpName)) throw new Denied(403)
      }
      if (
        initialized ||
        parsed.tools.some((name) => !names.has(name)) ||
        tools.some((tool) => !parsed.tools?.includes(toolName(tool.name)))
      )
        throw new Denied(403)
      initialized = true
      server?.enable()
      return
    }
    if (parsed.error) {
      const { code } = classify(parsed.error)
      heard.result = { kind: 'failed', reason: code === 'preview' ? 'blocked' : code }
      return
    }
    if (!initialized || heard.result) throw new Denied(403)
    if (event.type === 'stream_event') {
      guard(event.event)
      const part = delta.safeParse(event.event)
      if (server && part.success) output.append(part.data.delta.text)
    }
    if (parsed.text !== undefined) {
      if (server && !output.hasText) output.append(parsed.text)
      heard.result = { kind: 'done', result: server ? null : object.parse(event.structured_output) }
    }
  }
  const timer = setInterval(output.flush, 250)
  try {
    const args = await argumentsFor(task, dir, server?.config ?? {})
    const tokens = task.request.kind === 'text' ? task.request.tokens : 2048
    const status = await execute(program, dir, args, task.input, signal, line, tokens)
    output.flush()
    const { result } = heard
    if (result?.kind === 'failed') return result
    if (status !== 0 || !result) throw new Denied(502)
    return result
  } finally {
    clearInterval(timer)
    server?.close()
  }
}

export async function runTask(
  task: StarterTask,
  send: Send,
  close: AbortSignal,
  locate: () => Promise<Program> = installed,
  account?: string,
): Promise<StarterProblem | null> {
  const stop = new AbortController()
  const abort = () => stop.abort()
  const { id, generation } = task
  const time = Math.min(task.expiresAt - Date.now(), 180_000)
  if (time <= 0 || close.aborted) return 'error'
  close.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, time)
  const output = stream(task, send, stop)
  async function check() {
    const response = await send({ op: 'check', id, generation }, stop.signal)
    if (response.op !== 'ack') stop.abort()
    stop.signal.throwIfAborted()
  }
  let pending = false
  const beat = setInterval(() => {
    if (pending) return
    pending = true
    void check()
      .catch(abort)
      .finally(() => {
        pending = false
      })
  }, 1000)
  try {
    const event = await isolated(async (dir): Promise<StarterEvent> => {
      const program = await locate()
      const problem = await checkProgram(program, dir, stop.signal, account)
      if (problem) return { kind: 'failed', reason: problem }
      await check()
      return start(task, program, dir, output, stop.signal)
    })
    await output.enqueue(event)
    return event.kind === 'failed' ? event.reason : null
  } catch (error) {
    if (stop.signal.aborted) return null
    const reason = error instanceof Denied && error.status === 403 ? 'blocked' : 'error'
    await output.enqueue({ kind: 'failed', reason }).catch(() => undefined)
    return reason
  } finally {
    clearInterval(beat)
    clearTimeout(timer)
    close.removeEventListener('abort', abort)
    stop.abort()
  }
}
