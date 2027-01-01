import type { ReactNode } from 'react'
import { Panel } from '@crawlfoundry/ui'

// A list of a fixed height. Its rows move inside the frame, so neither many rows nor another page
// of them moves anything else. Frames beside each other end on the same line.
export function ListFrame({
  title,
  label = title,
  tools,
  lead,
  foot,
  className = '',
  children,
}: {
  title: string
  // Names the rows for a screen reader when the title does not.
  label?: string
  tools?: ReactNode
  // Stays above the rows, such as a chart of all of them.
  lead?: ReactNode
  // Stays below the rows, such as their page numbers.
  foot?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <Panel className={'audit-table ax-frame ' + className} title={title} tools={tools}>
      {lead}
      <div className="ax-frame-rows" role="region" aria-label={label} tabIndex={0}>
        {children}
      </div>
      {foot}
    </Panel>
  )
}
