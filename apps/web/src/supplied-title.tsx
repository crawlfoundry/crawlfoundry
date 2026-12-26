import { createContext, useContext } from 'react'
import { supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import { SourcedValue } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { displayDay } from './supplied-figures.ts'

// The day of the first supplier's values for cards only it can fill, while the choice also shows
// the second one. Their titles then name the source, so nobody takes them for the other's values.
const FirstOnly = createContext<number | undefined>(undefined)
export const FromFirst = FirstOnly.Provider
export const firstDay = (
  second: { held: boolean; shown: string; at: { dataforseo: number } } | undefined,
) => (second?.held && second.shown !== 'dataforseo' ? second.at.dataforseo : undefined)

export function CardTitle({ title }: { title: string }) {
  const { locale } = usePage()
  const at = useContext(FirstOnly)
  if (!at) return title
  const source = { name: supplierNames.dataforseo, value: '', date: displayDay(at, locale) }
  return (
    <SourcedValue mark tip={{ title, rows: [source] }}>
      {title}
    </SourcedValue>
  )
}
