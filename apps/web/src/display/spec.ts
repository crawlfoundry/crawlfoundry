import type { Frame } from '@crawlfoundry/contracts/agent/common'
import type { Label } from '../messages.ts'
import type { Child } from './dom.ts'
import type { Formats } from './format.ts'
import type { CommonWord, Locale, Values, Words } from './words.ts'

// The answer of a tool: the shared frame around the data of its area.
export type Answer<T = Record<string, unknown>> = Partial<Frame> & { data: T }
// The caller has looked at the fields that tell the answers of a tool apart.
export const typed = <T>(answer: Answer) => answer as Answer<T>
export type Refusal = {
  code: string
  reference: string | null
  // Which conflict it is.
  reason?: string
}
export type Reply<T> = { answer: Answer<T>; refusal?: never } | { refusal: Refusal; answer?: never }
export type Input = Record<string, unknown>
export type View<K extends string = CommonWord> = {
  locale: Locale
  t: (word: K | CommonWord, values?: Values) => string
  f: Formats
  // The tool this display belongs to and what it was called with.
  tool: string
  input: Input
  // Whether the program passes calls on and the connection holds the right for this tool.
  can: (tool: string) => boolean
  // Calls a tool with the rights of the connection, for the website of the answer.
  call: <T>(tool: string, input: Input) => Promise<Reply<T>>
  // Opens a page of the app in the browser. Undefined where the program cannot.
  open: ((url: string) => void) | undefined
  // Tells the model what the person did here. It reads that with the next message.
  tell: (text: string) => void
  // Shows the display again after a change.
  draw: () => void
}
export type Paint = () => Child
export type Display<K extends string = string> = {
  // Tools whose answers this display shows. 'previews' stands for every tool that names a
  // price and buys nothing.
  shows: readonly string[]
  // Tools its buttons call. A button without the right for its tool does not appear.
  calls: readonly string[]
  words: Words
  // Entries of the app's own catalog.
  catalog?: readonly Label[]
  // Called with every answer. What it returns draws the display and runs again after draw().
  show: (answer: Answer, view: View<K>) => Paint
}
export function display<const W extends Words, const L extends Label = never>(
  spec: Omit<Display, 'words' | 'catalog' | 'show'> & {
    words: W
    catalog?: readonly L[]
    show: (answer: Answer, view: View<(keyof W & string) | L>) => Paint
  },
): Display {
  // The build hands start() exactly the words named here.
  return spec
}
