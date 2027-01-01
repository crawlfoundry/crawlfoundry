import { Prompt } from '@crawlfoundry/contracts/documents'

export const reversedDates = (start: string, end?: string | null) => !!end && end < start
export const shortGoal = (text: string) => text.trim().length < 4
export const unreadable = (text: string) => /[\p{Cc}\p{Cs}]/u.test(text.replace(/[\n\r\t]/g, ''))

export function questionIssue(text: string) {
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim() || Prompt.shape.text.safeParse(line).success) continue
    return { label: unreadable(line) ? 'badCharacters' : 'kvLongLine', line: i + 1 } as const
  }
  return undefined
}
