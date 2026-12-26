import type { ReactNode } from 'react'

// Contents for the same place, one of them shown. The others keep their room behind it, so a choice
// never changes the size of what is around.
export function Layers({ at, of }: { at: string; of: { key: string; node: ReactNode }[] }) {
  return (
    <div className="layers">
      {of.map(({ key, node }) => (
        <div key={key} inert={key !== at} className={key === at ? undefined : 'behind'}>
          {node}
        </div>
      ))}
    </div>
  )
}
