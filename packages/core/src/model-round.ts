import type { ChatMessage, ChatOutcome, ToolCall } from './providers/agent-models.ts'

// Keep the newest file batch intact. Only compact the model input, never the relay's signed history.
export function fileHistory(messages: ChatMessage[], room: number) {
  const result = messages.slice()
  let latest = true
  let seen = false
  for (let i = result.length - 1; i >= 0; i--) {
    const message = result[i]!
    if (message.role === 'assistant' && seen) latest = false
    if (message.role !== 'tool' || !message.content.startsWith('<untrusted source="read_files">'))
      continue
    seen = true
    room -= message.content.length
    if (!latest && room < 0) result[i] = { ...message, content: '[cut: earlier file result omitted]' }
  }
  return result
}

// Pair only accepted calls with their answers, in model order.
export async function replyRound<T extends { content: string; finish?: string | undefined }>(
  messages: ChatMessage[],
  outcome: Extract<ChatOutcome, { ok: true }>,
  limit: number,
  characters: number,
  invoke: (calls: ToolCall[]) => Promise<T[]>,
  record: (result: T) => Promise<void>,
) {
  const text = outcome.text.slice(0, characters)
  const calls = outcome.toolCalls.slice(0, limit)
  messages.push({ role: 'assistant', content: text, toolCalls: calls })
  if (!outcome.toolCalls.length) return text
  const results = await invoke(calls)
  calls.length = results.length
  let finish: string | undefined
  for (const [index, result] of results.entries()) {
    messages.push({ role: 'tool', toolCallId: calls[index]!.id, content: result.content })
    await record(result)
    finish ??= result.finish
  }
  return finish
}
