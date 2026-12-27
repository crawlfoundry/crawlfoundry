export type SetupPart = { label: string; pages: ('done' | 'now' | 'open')[] }

// One bar per part of the way. The current part is divided into its pages.
export function SetupWay({ label, parts }: { label?: string; parts: readonly SetupPart[] }) {
  return (
    <ol className="su-way" aria-label={label}>
      {parts.map(({ label, pages }) => {
        const now = pages.includes('now')
        const done = pages.every((page) => page === 'done')
        const divided = now || (!done && pages.includes('done'))
        const bars = divided ? pages : [done ? ('done' as const) : ('open' as const)]
        return (
          <li key={label} aria-current={now ? 'step' : undefined}>
            <span className="su-bars" aria-hidden="true">
              {bars.map((state, index) => (
                <i key={index} className={state} />
              ))}
            </span>
            <span className="su-name">{label}</span>
          </li>
        )
      })}
    </ol>
  )
}
