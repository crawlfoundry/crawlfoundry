import { createContext, useContext } from 'react'
import type { AdoptionState } from './keyword-window.tsx'

// What the window of the domain overview shows: keywords of one kind, the
// keywords of a page, or a list one level above such keywords.
export type Axis =
  | 'band'
  | 'intent'
  | 'zone'
  | 'difficulty'
  | 'volume'
  | 'change'
  | 'serp'
  | 'risk'
  | 'brand'
  | 'chance'
  | 'authority'
  | 'gap'
  | 'paid'
export type View =
  // `value` is one part of the axis, 'all' for every part.
  | { kind: 'keywords'; axis: Axis; value: string }
  | { kind: 'page'; url: string }
  | { kind: 'pages' }
  | { kind: 'rivals' }

export const WindowContext = createContext<
  { open: (view: View) => void; state: AdoptionState } | undefined
>(undefined)
export function useWindow() {
  const value = useContext(WindowContext)
  if (!value) throw new Error('The domain overview has no window')
  return value
}
