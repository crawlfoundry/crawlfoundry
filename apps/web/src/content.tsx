import { useEffect, useRef } from 'react'
import { UrlId } from '@crawlfoundry/contracts/access'
import type { Opportunity } from '@crawlfoundry/contracts/agent/content'
import { Button, EmptyState, Notice, PageHeader } from '@crawlfoundry/ui'
import { TextCheck } from './content-check.tsx'
import { ContentExport } from './content-export.tsx'
import { Overview } from './content-overview.tsx'
import { ContentPage, rememberTitle } from './content-page.tsx'
import { GhostPages, useFigures } from './content-parts.tsx'
import { Planning } from './content-planning.tsx'
import { underway, usePage, type Search } from './context.ts'
import { useCrawlPrice, useLocked } from './empty-state-owner.tsx'
import { AuditStart } from './first-audit-crawl.tsx'
import { useStartState } from './start.tsx'

type Area = 'chances' | 'planning'
// How somebody last looked at the list of a website, for the way back from one page.
const lastLook = new Map<string, Search>()

export function Content() {
  const { site, t, search, path, href, go, openSite } = usePage()
  const page = UrlId.optional().safeParse(search.url)
  const start = useStartState()
  const area: Area = search.coView === 'planning' ? 'planning' : 'chances'
  const listed = search.url === undefined && area === 'chances'
  const latest = useRef(search)
  latest.current = search
  useEffect(() => {
    if (listed) lastLook.set(site.workspaceId, latest.current)
  })
  const chances = (): Search => ({ ...lastLook.get(site.workspaceId), site: site.workspaceId })
  const at = (id: Area): Search =>
    id === 'planning' ? { site: site.workspaceId, coView: 'planning' } : chances()
  const open = (row: Opportunity) => {
    rememberTitle(row)
    if (row.pageId) openSite(site, '/content', { url: row.pageId })
    else if (row.url) openSite(site, '/uebersicht', { tab: 'google' })
    else if (row.keyword) openSite(site, '/content', { coView: 'planning', term: row.keyword })
  }
  if (page.success && page.data)
    return (
      <div className="stack cx-page">
        <ContentPage key={page.data} pageId={page.data} back={() => go(path, chances())} />
      </div>
    )
  // Google already names pages before the first audit read one.
  const early = !site.latest
  const google = !!site.indicators?.search && site.modules?.includes('googleSearch') === true
  const running = site.operations.find((job) => underway(job.status))
  const progress = running?.progress
  const shown = !early || google
  return (
    <div className="stack cx-page">
      <PageHeader<Area>
        title={t('ctTitle')}
        tabs={{
          label: t('coViews'),
          selected: area,
          items: [
            { id: 'chances', label: t('coChances') },
            { id: 'planning', label: t('coPlanning') },
          ],
          change: (id) => go(path, at(id)),
          href: (id) => href(path, at(id)),
        }}
        actions={
          <>
            <TextCheck key={site.workspaceId} />
            {site.canStart &&
              !early &&
              (running ? (
                <Button
                  variant="ghost"
                  className="icon-only"
                  icon="loading"
                  disabled
                  title={progressText(t, progress)}
                  aria-label={progressText(t, progress)}
                />
              ) : (
                <AuditStart state={start} icon={t('coCheckPages')} />
              ))}
            {shown && <ContentExport />}
          </>
        }
      />
      {!page.success ? (
        <Notice
          title={t('notAvailable')}
          description={t('wrongTarget')}
          tone="amber"
          action={<Button onClick={() => openSite(site, '/content')}>{t('coBack')}</Button>}
        />
      ) : area === 'planning' ? (
        <Planning key={site.workspaceId} />
      ) : shown ? (
        <Overview key={site.workspaceId} open={open} early={early && <FirstAudit bar />} />
      ) : (
        <FirstAudit />
      )}
    </div>
  )
}

const progressText = (
  t: ReturnType<typeof usePage>['t'],
  progress: { checked: number; planned: number } | null | undefined,
) =>
  progress ? t('coReadPages', { done: progress.checked, total: progress.planned }) : t('coReadingSite')

// Nothing read yet: the finished view in the background and one way in. With figures from Google
// already on the page only a line above them.
function FirstAudit({ bar = false }: { bar?: boolean }) {
  const { t, site } = usePage()
  const { number } = useFigures()
  const start = useStartState()
  const lock = useLocked(!site.canStart)
  const price = useCrawlPrice()
  const running = site.operations.find((job) => underway(job.status))
  const failed = !running && site.operations[0]?.status === 'failed'
  const progress = running?.progress
  const button = site.canStart && !running && <AuditStart state={start} />
  if (bar)
    return (
      <section className="panel cx-err calm" role="status">
        <span className="grow">
          <b>{t(running ? 'coReadingSite' : failed ? 'coReadFailed' : 'coNotAudited')}</b>{' '}
          {running ? progressText(t, progress) : t('coNotAuditedText')}
        </span>
        {button && <span className="sub">{price}</span>}
        {button}
      </section>
    )
  return (
    <EmptyState
      state={running ? 'running' : !site.canStart ? 'locked' : failed ? 'failed' : 'start'}
      backdrop={<GhostPages />}
      title={t(running ? 'coReadingSite' : failed ? 'coReadFailed' : 'coWhichWorth')}
      note={t(running ? 'coKeepWorking' : 'coWhichWorthText')}
      {...(progress &&
        progress.planned > 0 && {
          progress: {
            ...{ done: progress.checked, total: progress.planned },
            label: t('coReadPages', {
              done: number(progress.checked),
              total: number(progress.planned),
            }),
          },
        })}
      action={button}
      fine={button && price}
      ask={lock.ask}
    />
  )
}
