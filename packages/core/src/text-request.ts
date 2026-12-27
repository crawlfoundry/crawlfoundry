import type { ChatRequest } from './providers/agent-models.ts'

// The whole request, so its highest price is known before anything is read.
export type TextSize = { chars: number; tokens: number; groups?: number }

export const requestSize = ({ messages, tools }: ChatRequest) => JSON.stringify([messages, tools]).length
// Escaping makes the sent text longer than the source.
export function fitting(request: (room: number) => ChatRequest, chars: number) {
  let room = chars
  while (requestSize(request(room)) > chars) room -= 500
  return request(room)
}
// One visible line. Invisible characters could hide words from the person.
export const plain = (value: string) =>
  value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .replace(/[\p{Cf}\p{Cs}]/gu, '')
    .trim()
