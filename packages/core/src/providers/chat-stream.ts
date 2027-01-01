import { z } from 'zod'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { ProviderError } from '../fault.ts'
import type { ChatRequest, ChatUsage, ToolCall } from './agent-models.ts'
import { usageJson } from './receipt-json.ts'
import { reportedCost, usdText } from './receipt.ts'
import { GenerationId } from './visibility-openrouter.ts'

export type ChatEvent =
  | { kind: 'text'; text: string }
  | { kind: 'tool_delta'; index: number; id?: string; name?: string; arguments: string }
  | { kind: 'tool_call'; call: ToolCall }
  | { kind: 'usage'; usage: ChatUsage; receipt?: ProviderReceipt }
  | { kind: 'end'; reason: 'stop' | 'tool_calls' }
  | {
      kind: 'error'
      reason: 'aborted' | 'failed' | 'refused'
      billing: 'unbilled' | 'reported' | 'unknown'
    }

export type StreamOptions = {
  sessionId: string
  signal: AbortSignal
  emit: (event: ChatEvent) => void
}

const count = z.int().nonnegative()
const Usage = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  prompt_tokens_details: z
    .object({
      cached_tokens: count.nullish(),
      cache_write_tokens: count.nullish(),
    })
    .nullish(),
  cost: reportedCost.nullish(),
  is_byok: z.literal(false).optional(),
})
const Envelope = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  service_tier: z.literal('default').nullish(),
  usage: z.unknown().optional(),
})
const Piece = z.object({
  index: count.max(3),
  id: z.string().max(200).nullish(),
  type: z.literal('function').optional(),
  function: z.object({
    name: z.string().max(200).nullish(),
    arguments: z.string().nullish(),
  }),
})
const Chunk = z.object({
  error: z.null().optional(),
  choices: z
    .array(
      z.object({
        index: z.literal(0).optional(),
        error: z.null().optional(),
        finish_reason: z.enum(['stop', 'tool_calls']).nullish(),
        delta: z
          .object({
            role: z.literal('assistant').optional(),
            content: z.string().nullish(),
            refusal: z.null().optional(),
            function_call: z.null().optional(),
            tool_calls: z.array(Piece).max(4).nullish(),
          })
          .nullish(),
      }),
    )
    .max(1),
})

function invalid(): never {
  throw new ProviderError('invalid')
}

function readUsage(value: unknown): ChatUsage | null {
  const data = Usage.safeParse(value).data
  if (!data) return null
  return {
    inputTokens: data.prompt_tokens,
    outputTokens: data.completion_tokens,
    cacheReadTokens: data.prompt_tokens_details?.cached_tokens ?? undefined,
    cacheWriteTokens: data.prompt_tokens_details?.cache_write_tokens ?? undefined,
    costUsd: usdText(data.cost),
  }
}

// Decode once across byte boundaries. Only a blank line commits an SSE event.
function events(accept: (raw: string) => void) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let line = ''
  let cr = false
  let data: string[] = []
  return (bytes: Uint8Array) => {
    const text = decoder.decode(bytes, { stream: true })
    for (const char of text) {
      const skip = cr && char === '\n'
      cr = char === '\r'
      if (skip) continue
      if (!cr && char !== '\n') {
        line += char
        continue
      }
      if (!line && data.length) {
        const raw = data.join('\n')
        if (raw === '[DONE]') return true
        if (raw.includes('\uFFFD')) invalid()
        accept(raw)
        data = []
      } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      line = ''
    }
    return false
  }
}

export function chatStream(
  request: ChatRequest,
  options: StreamOptions,
  remote?: {
    matches: (model?: string, provider?: string) => boolean
  },
) {
  const { emit, signal } = options
  const calls = new Map<number, ToolCall>()
  const state = {
    id: null as string | null,
    modelVerified: false,
    usage: null as ChatUsage | null,
    text: '',
    done: false,
    finish: null as 'stop' | 'tool_calls' | null,
  }
  function append(piece: z.infer<typeof Piece>) {
    const {
      index,
      id,
      function: { name, arguments: args },
    } = piece
    const call = calls.get(index) ?? { id: '', name: '', arguments: '' }
    if (id && call.id && id !== call.id) invalid()
    if (id) call.id = id
    call.name += name ?? ''
    call.arguments += args ?? ''
    if (call.name.length > 200 || call.arguments.length > 65_536) invalid()
    calls.set(index, call)
    emit({ kind: 'tool_delta', index, ...(id && { id }), ...(name && { name }), arguments: args ?? '' })
  }

  const consume = events((raw) => {
    signal.throwIfAborted()
    const json = usageJson(raw)
    const envelope = Envelope.parse(json)
    if (remote) {
      if (!remote.matches(envelope.model, envelope.provider)) invalid()
      if (envelope.model) state.modelVerified = true
      if (envelope.id !== undefined) {
        const id = GenerationId.parse(envelope.id)
        if (state.id && state.id !== id) invalid()
        state.id = id
      }
    } else if (
      envelope.model &&
      envelope.model !== request.model &&
      envelope.model !== request.model + ':latest'
    )
      invalid()
    // An error finish or error envelope invalidates every pending call.
    const choice = Chunk.parse(json).choices[0]
    if (envelope.usage != null && (state.finish || choice?.finish_reason)) {
      if (state.usage) invalid()
      state.usage = readUsage(envelope.usage)
    }
    if (!choice) return
    if (state.finish) invalid()
    const text = choice.delta?.content
    if (text) {
      state.text += text
      emit({ kind: 'text', text })
    }
    for (const piece of choice.delta?.tool_calls ?? []) append(piece)
    state.finish = choice.finish_reason ?? null
  })

  function complete() {
    if (!state.done || !state.finish || signal.aborted) return null
    if (!calls.size) return state.finish === 'stop' && state.text.trim() ? [] : null
    if (remote && state.finish !== 'tool_calls') return null
    const result: ToolCall[] = []
    const ids = new Set<string>()
    for (let index = 0; index < calls.size; index++) {
      const call = calls.get(index)
      if (!call?.id.trim() || ids.has(call.id) || !request.tools.some((t) => t.name === call.name))
        return null
      if (Buffer.byteLength(call.arguments) > 65_536) return null
      try {
        const input = usageJson(call.arguments)
        if (!input || typeof input !== 'object' || Array.isArray(input)) return null
      } catch {
        return null
      }
      ids.add(call.id)
      result.push(call)
    }
    return result
  }

  return {
    state,
    complete,
    consume(bytes: Uint8Array) {
      state.done = consume(bytes)
      return state.done
    },
  }
}
