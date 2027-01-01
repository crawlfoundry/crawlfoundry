import type { ReadableStreamReadResult } from 'node:stream/web'
import { z } from 'zod'
import { chatLimits } from '@crawlfoundry/contracts/chat'
import { decimal, units } from '../amount.ts'
import { Fault } from '../fault.ts'
import { wire, type ChatRequest } from './agent-models.ts'
import { chatStream, type StreamOptions } from './chat-stream.ts'
import { planJson, protectedText, type PlanHttp, type PlanReply } from './chatgpt-plan.ts'
import { visibilityMaximumUsd } from './visibility-limits.ts'
import { visibilityModelIds } from './visibility-models.ts'

const endpoint = 'https://generativelanguage.googleapis.com/v1beta/'
const output = 2048
export function googleInvoice(model: string, quantity: number) {
  const unitMaximum = visibilityMaximumUsd('gemini', model, output, false)
  if (!unitMaximum || !model.startsWith('gemini-')) throw new Fault('not_configured')
  return {
    model,
    quantity,
    unitMaximum,
    currency: 'USD' as const,
    maximum: decimal(units(unitMaximum) * BigInt(quantity)),
    fees: 0 as const,
    reuse: 0 as const,
  }
}

export const geminiModels = visibilityModelIds().filter(
  (model) => model.startsWith('gemini-') && !!visibilityMaximumUsd('gemini', model, output, false),
)

export async function checkGemini(key: string, selected: string | undefined, http: PlanHttp) {
  if (selected && !geminiModels.includes(selected)) throw new Fault('not_configured')
  try {
    const response = await (http.send ?? fetch)(endpoint + 'models?pageSize=1000', {
      headers: { 'x-goog-api-key': key },
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Fault(response.status >= 500 ? 'unavailable' : 'invalid_request')
    }
    const { models } = z
      .object({
        models: z.array(
          z.object({
            name: z.string(),
            supportedGenerationMethods: z.array(z.string()).optional(),
          }),
        ),
      })
      .parse(await planJson(response))
    const found = geminiModels.find(
      (model) =>
        (!selected || model === selected) &&
        models.some(
          (item) =>
            item.name === 'models/' + model &&
            item.supportedGenerationMethods?.includes('generateContent'),
        ),
    )
    if (!found) throw new Fault('not_configured')
    return found
  } catch (error) {
    if (error instanceof Fault) throw error
    throw new Fault('unavailable')
  }
}

// Google's Chat Completions endpoint accepts the same bounded function tools and SSE frames.
export async function geminiResponse(
  key: string,
  request: ChatRequest,
  authorize: () => Promise<boolean>,
  http: PlanHttp,
  options?: StreamOptions,
): Promise<PlanReply> {
  const signal = AbortSignal.any([
    AbortSignal.timeout(chatLimits.durationMs),
    ...(options ? [options.signal] : []),
    ...(request.signal ? [request.signal] : []),
  ])
  const invalid = { ok: false, reason: 'invalid' } as const
  if (!geminiModels.includes(request.model) || request.maxOutputTokens > output) return invalid
  const body = JSON.stringify({
    model: request.model,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: request.maxOutputTokens,
    messages: request.messages.map((message) =>
      wire(
        message.role === 'tool'
          ? { ...message, content: JSON.stringify({ untrusted: true, data: message.content }) }
          : message,
      ),
    ),
    ...(request.tools.length && {
      tools: request.tools.map((tool) => ({ type: 'function', function: tool })),
      tool_choice: options ? 'auto' : 'required',
    }),
  })
  if (Buffer.byteLength(body) > 900_000 || !(await authorize())) return invalid
  try {
    const response = await (http.send ?? fetch)(endpoint + 'openai/chat/completions', {
      method: 'POST',
      body,
      redirect: 'error',
      signal,
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      const reason =
        response.status === 429
          ? 'quota'
          : [400, 401, 403].includes(response.status)
            ? 'reconnect'
            : 'unavailable'
      return { ok: false, reason }
    }
    const reader = response.body.getReader()
    const forward = protectedText([key], options?.emit)
    let size = 0
    const stream = chatStream(request, {
      signal,
      sessionId: options?.sessionId ?? '',
      emit(event) {
        if (event.kind === 'text' && !forward(event.text)) throw new Fault('unavailable')
      },
    })
    try {
      while (!signal.aborted) {
        const part: ReadableStreamReadResult<Uint8Array> = await reader.read()
        if (part.done || (size += part.value.length) > 512_000) return invalid
        if (!stream.consume(part.value)) continue
        const toolCalls = stream.complete()
        const { text, usage } = stream.state
        if (
          !toolCalls ||
          text.length > 32_000 ||
          JSON.stringify(toolCalls).includes(key) ||
          (usage && usage.outputTokens > request.maxOutputTokens) ||
          !(await authorize())
        )
          return invalid
        forward()
        return { ok: true, text, usage, toolCalls }
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
  } catch {
    return invalid
  }
  return invalid
}
