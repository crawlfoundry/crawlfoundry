import type { ReadableStreamReadResult } from 'node:stream/web'
import { z } from 'zod'
import { chatLimits } from '@crawlfoundry/contracts/chat'
import type { ChatMessage, ChatOutcome, ChatRequest, ToolCall } from './agent-models.ts'
import type { StreamOptions } from './chat-stream.ts'

export const planEndpoints = {
  authorize: 'https://auth.openai.com/oauth/authorize',
  token: 'https://auth.openai.com/oauth/token',
  revoke: 'https://auth.openai.com/oauth/revoke',
  issuer: 'https://auth.openai.com',
  keys: 'https://auth.openai.com/.well-known/jwks.json',
  models: 'https://api.openai.com/v1/models',
  responses: 'https://api.openai.com/v1/responses',
}
export type PlanHttp = { endpoints?: typeof planEndpoints; send?: typeof fetch }
export type PlanFailure = 'quota' | 'reconnect' | 'ineligible' | 'unavailable' | 'invalid' | 'limit'
export type PlanReply = Extract<ChatOutcome, { ok: true }> | { ok: false; reason: PlanFailure }
const failure = (reason: PlanFailure) => ({ ok: false as const, reason })
export function planFailure(value: unknown, status = 0): PlanFailure {
  const err = z.object({ code: z.string() }).safeParse(value)
  const code = err.success ? err.data.code : value
  switch (code) {
    case 'subscription_sharing_usage_limit_exceeded':
      return 'quota'
    case 'subscription_sharing_invalid_user':
    case 'invalid_grant':
    case 'invalid_token':
      return 'reconnect'
    case 'subscription_sharing_user_not_eligible':
      return 'ineligible'
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return 'unavailable'
    default:
      return status === 401 ? 'reconnect' : status === 503 ? 'unavailable' : 'invalid'
  }
}

export async function planJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const part: ReadableStreamReadResult<Uint8Array> = await reader.read()
      if (part.done) return JSON.parse(Buffer.concat(chunks).toString('utf8'))
      size += part.value.length
      if (size > 512_000) return null
      chunks.push(part.value)
    }
  } catch {
    return null
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export async function planError(response: Response) {
  const body = z.object({ error: z.unknown() }).safeParse(await planJson(response))
  return planFailure(body.success ? body.data.error : null, response.status)
}

export async function planModels(token: string, http: PlanHttp, refresh?: string) {
  const url = (http.endpoints ?? planEndpoints).models
  const send = () =>
    (http.send ?? fetch)(url, {
      headers: { authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    })
  let response = await send()
  if (response.status === 503) {
    const first = await planError(response)
    if (first !== 'unavailable') return failure(first)
    response = await send()
  }
  if (!response.ok) return failure(await planError(response))
  const parsed = z
    .object({ data: z.array(z.object({ id: z.string() })) })
    .safeParse(await planJson(response))
  if (!parsed.success) return failure('invalid')
  const models = parsed.data.data
    .map((m) => m.id)
    .filter(
      (id) =>
        !id.includes(token) &&
        (!refresh || !id.includes(refresh)) &&
        !['local', 'personal', 'claude_computer', 'chatgpt_plan', 'gemini_key'].includes(id) &&
        /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/.test(id),
    )
  return models.length ? { ok: true as const, models } : failure('invalid')
}

function inputs(messages: readonly ChatMessage[]) {
  const input: object[] = []
  for (const m of messages) {
    if (m.role === 'system') continue
    if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.toolCallId, output: m.content })
      continue
    }
    if (m.content) input.push({ role: m.role, content: m.content })
    if (m.role === 'assistant')
      for (const call of m.toolCalls)
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        })
  }
  return input
}

const Item = z.object({
  type: z.literal('function_call'),
  call_id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  arguments: z.string(),
})
const Event = z.object({
  type: z.string(),
  delta: z.string().optional(),
  item: z.object({ type: z.string() }).passthrough().optional(),
  response: z
    .object({
      error: z.unknown().optional(),
      status: z.string().optional(),
      usage: z
        .object({
          output_tokens: z.int().nonnegative(),
          output_tokens_details: z.object({ reasoning_tokens: z.int().nonnegative() }).nullish(),
        })
        .nullish(),
    })
    .optional(),
  error: z.unknown().optional(),
  code: z.string().nullish(),
})

// Delay only a suffix that can still become a credential in the next frame.
export function protectedText(secrets: string[], emit?: StreamOptions['emit']) {
  let pending = ''
  return (delta?: string) => {
    pending += delta ?? ''
    if (secrets.some((value) => pending.includes(value))) return false
    let at = pending.length
    if (delta !== undefined) {
      for (const secret of secrets) {
        const first = secret.charAt(0)
        let i = pending.indexOf(first, Math.max(0, pending.length - secret.length + 1))
        while (i >= 0 && i < at) {
          if (secret.startsWith(pending.slice(i))) at = i
          i = pending.indexOf(first, i + 1)
        }
      }
    }
    if (at) emit?.({ kind: 'text', text: pending.slice(0, at) })
    pending = pending.slice(at)
    return true
  }
}

function responseReader(request: ChatRequest, secrets: string[], emit?: StreamOptions['emit']) {
  let text = ''
  const output = protectedText(secrets, emit)
  let bytes = 0
  let argumentsBytes = 0
  const calls: ToolCall[] = []
  const tokens = Math.min(2048, request.maxOutputTokens)
  // A byte per token also bounds dense output until final usage arrives.
  const maximum = tokens
  return (data: string): PlanReply | undefined => {
    const event = Event.parse(JSON.parse(data))
    const { type, response, item } = event
    if (type === 'error' || type === 'response.failed' || response?.error)
      return failure(planFailure(response?.error ?? event.error ?? event.code))
    if (type === 'response.incomplete' || type.startsWith('response.refusal.')) return failure('invalid')
    if (type === 'response.output_text.delta' || type === 'response.function_call_arguments.delta') {
      if (event.delta === undefined) return failure('invalid')
      bytes += Buffer.byteLength(event.delta)
      if (bytes > maximum) return failure('limit')
      if (type === 'response.output_text.delta') {
        text += event.delta
        if (!output(event.delta)) return failure('invalid')
      }
    }
    if (type === 'response.output_item.done' && item?.type === 'function_call') {
      const call = Item.parse(item)
      if (secrets.some((value) => call.arguments.includes(value) || call.call_id.includes(value)))
        return failure('invalid')
      argumentsBytes += Buffer.byteLength(call.arguments)
      if (argumentsBytes + Buffer.byteLength(text) > maximum || calls.length >= chatLimits.callsPerRound)
        return failure('limit')
      if (
        !request.tools.some((tool) => tool.name === call.name) ||
        calls.some((c) => c.id === call.call_id)
      )
        return failure('invalid')
      calls.push({ id: call.call_id, name: call.name, arguments: call.arguments })
    }
    if (type === 'response.completed') {
      if (response?.status !== 'completed' || (!text && !calls.length)) return failure('invalid')
      const hidden = response.usage?.output_tokens_details?.reasoning_tokens ?? 0
      if (
        (response.usage?.output_tokens ?? 0) - hidden > tokens ||
        argumentsBytes + Buffer.byteLength(text) > maximum
      )
        return failure('limit')
      output()
      return { ok: true, text, toolCalls: calls, usage: null }
    }
    return undefined
  }
}

async function stream(
  response: Response,
  request: ChatRequest,
  signal: AbortSignal,
  secrets: string[],
  emit?: StreamOptions['emit'],
) {
  const reader = response.body?.getReader()
  if (!reader) return failure('invalid')
  const decode = new TextDecoder('utf-8', { fatal: true })
  const accept = responseReader(request, secrets, emit)
  let buffer = ''
  let total = 0
  const stop = () => void reader.cancel().catch(() => undefined)
  signal.addEventListener('abort', stop, { once: true })
  try {
    while (!signal.aborted) {
      const part: ReadableStreamReadResult<Uint8Array> = await reader.read()
      if (part.done || signal.aborted) break
      total += part.value.length
      if (total > 2_000_000) return failure('limit')
      buffer += decode.decode(part.value, { stream: true })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop()!
      for (const frame of frames) {
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        const result = accept(data)
        if (result) return result
      }
      if (buffer.length > 256_000) return failure('limit')
    }
    return failure('invalid')
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}

export async function chatgptResponse(
  token: string,
  request: ChatRequest,
  authorize: () => Promise<boolean>,
  http: PlanHttp = {},
  options?: StreamOptions,
  refresh?: string,
): Promise<PlanReply> {
  const signal = AbortSignal.any([
    AbortSignal.timeout(chatLimits.durationMs),
    ...(options ? [options.signal] : []),
    ...(request.signal ? [request.signal] : []),
  ])
  const instructions = request.messages.flatMap((m) => (m.role === 'system' ? [m.content] : []))
  instructions.push(
    'Keep the entire response under ' + Math.min(2048, request.maxOutputTokens) + ' tokens.',
  )
  const body = JSON.stringify({
    model: request.model,
    instructions: instructions.join('\n'),
    input: inputs(request.messages),
    tools: request.tools.map((tool) => ({ ...tool, type: 'function', strict: false })),
    store: false,
    stream: true,
  })
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal.aborted || !(await authorize())) return failure('invalid')
      const response = await (http.send ?? fetch)((http.endpoints ?? planEndpoints).responses, {
        method: 'POST',
        redirect: 'error',
        body,
        signal,
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
      })
      if (response.ok)
        return await stream(
          response,
          request,
          signal,
          refresh ? [token, refresh] : [token],
          options?.emit,
        )
      const reason = await planError(response)
      if (reason !== 'unavailable' || response.status !== 503 || attempt) return failure(reason)
    }
  } catch {
    // Never propagate provider data or retry an uncertain send.
    return failure('invalid')
  }
  return failure('unavailable')
}
