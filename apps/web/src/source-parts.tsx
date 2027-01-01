import './source-parts.css'
import type { ReactNode } from 'react'
import { Icon, Tap, urlPath } from '@crawlfoundry/ui'
import { useOpportunities } from './content-api.ts'
import { useFigures } from './content-parts.tsx'
import { usePage } from './context.ts'

// One line below a field for the hint, the running request and what went wrong. It keeps its
// height, so nothing below it moves.
export function Said({
  tone,
  action,
  children,
}: {
  tone?: 'busy' | 'bad' | 'good' | undefined
  action?: ReactNode
  children: ReactNode
}) {
  const icon = { busy: 'loading', bad: 'error', good: 'done' } as const
  return (
    <div className="kx-said" data-tone={tone} role={tone === 'bad' ? 'alert' : 'status'}>
      {tone && <Icon name={icon[tone]} />}
      <span>{children}</span>
      {action}
    </div>
  )
}

// Pages of this website to pick instead of typing an address. What changed last comes first. A
// website whose texts no audit has seen changing shows the pages it has.
export function useOwnPages(most: number) {
  const { site } = usePage()
  const query = useOpportunities(
    { scope: 'all', sort: 'changed', limit: most },
    !!site.latest && site.modules?.includes('content') === true,
  )
  const pages = (query.data?.items ?? []).flatMap((row) =>
    row.pageId && row.url ? [{ ...row, url: row.url }] : [],
  )
  const changed = pages.filter((row) => row.changedAt)
  return { rows: changed.length ? changed : pages, changed: changed.length > 0 }
}

export function OwnPages({
  pages: { rows, changed },
  pick,
}: {
  pages: ReturnType<typeof useOwnPages>
  pick: (url: string) => void
}) {
  const { t, site } = usePage()
  const { day } = useFigures()
  if (!rows.length) return null
  return (
    <section className="kx-recent">
      <h3>{t(changed ? 'opChanged' : 'opPages', { domain: site.domain })}</h3>
      <ul>
        {rows.map(({ pageId, url, title, changedAt }) => (
          <li key={pageId}>
            <Tap className="kx-source" onClick={() => pick(url)}>
              <Icon name="link" />
              <span>
                <strong>{title ?? urlPath(url)}</strong>
                <small>
                  <bdi>{urlPath(url)}</bdi>
                </small>
              </span>
              {changedAt && <small>{day(changedAt)}</small>}
            </Tap>
          </li>
        ))}
      </ul>
    </section>
  )
}
