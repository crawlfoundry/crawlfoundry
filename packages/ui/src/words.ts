import { createContext, useContext } from 'react'

// The few words shared parts say on their own. The app hands them over once in the
// language of the person, so no page repeats them.
export type SharedWords = {
  // Button that holds the tabs without room.
  more: string
  // Button that holds the tools of a head without room.
  tools: string
  // The path in the top bar, the button for its hidden places and the way back on a phone.
  path: string
  above: string
  back: (place: string) => string
  // Question before a window with entries closes.
  discard: { title: string; text: string; stay: string; leave: string }
  // Buttons of a window in steps.
  steps: { back: string; next: string; cancel: string; at: (at: number, of: number) => string }
}
const Words = createContext<SharedWords | null>(null)
export const SharedWordsProvider = Words.Provider
export const useSharedWords = () => useContext(Words)
