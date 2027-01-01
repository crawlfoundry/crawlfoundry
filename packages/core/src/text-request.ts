import type { ChatRequest } from './providers/agent-models.ts'
import { foldWhitespace } from '@crawlfoundry/contracts/whitespace'

// The whole request, so its highest price is known before anything is read.
export type TextSize = { chars: number; tokens: number; groups?: number }

export const requestSize = ({ messages, tools }: ChatRequest) => JSON.stringify([messages, tools]).length
// Escaping makes the sent text longer than the source.
export function fitting(request: (room: number) => ChatRequest, chars: number) {
  let room = chars
  while (requestSize(request(room)) > chars) room -= 500
  return request(room)
}
export const plain = (value: string) => foldWhitespace(value, 'line').trim()
