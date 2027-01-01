import type { BacklinkLinkRow } from '@crawlfoundry/contracts/backlinks'
import { Button, Icon } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { canRedirect, type LinkActions, type PageTask } from './backlinks-actions.tsx'
import { pathOf } from './backlinks-rows.tsx'
import type { SearchPage } from './backlinks-state.ts'

// Links of the opened row to own pages that no longer answer, with the page that fits instead.

type DeadEnd = { url: string; links: number; status: number; redirectTo?: string | undefined }
export const deadEndRows = 3

const answers = (status: number | null): status is number => status !== null && status >= 400
export function deadEnds(rows: readonly BacklinkLinkRow[]): DeadEnd[] {
  const found = new Map<string, DeadEnd>()
  for (const { to, toCut, state, status, redirectTo } of rows) {
    if (toCut || state === 'lost' || !answers(status)) continue
    const known = found.get(to)
    if (known) known.links++
    else found.set(to, { url: to, links: 1, status, redirectTo })
  }
  return [...found.values()].sort((a, b) => b.links - a.links)
}
export const deadPage = (row: {
  url: string
  links: number | null
  status: number | null
  redirectTo?: string | undefined
}): DeadEnd[] =>
  row.links && answers(row.status)
    ? [{ url: row.url, links: row.links, status: row.status, redirectTo: row.redirectTo }]
    : []

export function DeadEnds({
  list,
  count,
  clicks,
  actions,
}: {
  list: DeadEnd[]
  // Links into nowhere, also those beyond the ones read here.
  count: number
  // Of the opened page.
  clicks?: SearchPage | undefined
  actions: LinkActions
}) {
  const { t } = usePage()
  if (!list.length) return null
  const more = list.length - deadEndRows
  const taskOf = ({ url, links, status, redirectTo }: DeadEnd): PageTask => ({
    ...{ url, broken: true, links, status, redirectTo },
    ...{ clicks: clicks?.clicks ?? null, position: clicks?.position ?? null },
  })
  return (
    <section className="ln-dead" aria-label={t('lnDeadEnds', { count })}>
      <h3>
        <Icon name="warning" />
        {t('lnDeadEnds', { count })}
      </h3>
      <ul>
        {list.slice(0, deadEndRows).map((end) => (
          <li key={end.url}>
            <span>
              <b className="ln-clip" title={pathOf(end.url)}>
                {pathOf(end.url)}
              </b>
              <small className="sub">
                {t(canRedirect(end.status) ? 'lnDeadGone' : 'lnPageBroken', {
                  status: end.status,
                })}
              </small>
            </span>
            {canRedirect(end.status) && end.redirectTo && (
              <>
                <Icon name="right" />
                <span>
                  <b className="ln-clip" title={pathOf(end.redirectTo)}>
                    {pathOf(end.redirectTo)}
                  </b>
                  <small className="sub">{t('lnProposal')}</small>
                </span>
              </>
            )}
            {actions.tasks && (
              <Button
                disabled={actions.tasking}
                title={t('lnTaskHint')}
                aria-label={t(canRedirect(end.status) ? 'lnRedirectPath' : 'lnCheckPath', {
                  path: pathOf(end.url),
                })}
                onClick={() => actions.pageTasks([taskOf(end)])}
              >
                {t(canRedirect(end.status) ? 'lnRedirect' : 'lnCheckPage')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {more > 0 && <small className="sub">{t('lnDeadMore', { count: more })}</small>}
    </section>
  )
}
