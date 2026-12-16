import { useLayoutEffect, useRef } from 'react'
import { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import { Button, Heading, Notice } from '@crawlfoundry/ui'
import { TextCheck } from './content-check.tsx'
import { Examples, Inventory } from './content-inventory.tsx'
import { GoogleInventory } from './content-landings.tsx'
import { PageReview } from './content-review.tsx'
import { usePage } from './context.ts'

export function Content() {
  const { site, t, search, openSite } = usePage()
  const audit = AuditId.safeParse(search.report ?? site.latest?.auditId)
  const page = UrlId.optional().safeParse(search.url)
  const empty = !site.latest && search.report === undefined && search.url === undefined
  const google = !!site.indicators?.search && site.modules?.includes('googleSearch')
  const list =
    search.url === undefined && (search.report === undefined || search.report === site.latest?.auditId)
  const landings = google && list && (empty || search.ansicht === 'leistung')
  const heading = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    heading.current?.querySelector('h1')?.focus()
  }, [search.url, landings])
  return (
    <div ref={heading} className="stack ct-page">
      <Heading
        title={t(search.url !== undefined ? 'ctPageReview' : 'ctTitle')}
        subtitle={
          audit.success && page.success && page.data ? (
            <Button
              icon="left"
              variant="link"
              onClick={() =>
                openSite(site, '/content', {
                  ...search,
                  report: audit.data,
                  url: undefined,
                  ansicht: search.quelle === 'g' ? 'leistung' : undefined,
                })
              }
            >
              {t('ctBack')}
            </Button>
          ) : (
            t('ctSubtitle', { domain: site.domain })
          )
        }
        actions={
          <>
            {google && list && !empty && (
              <Button
                onClick={() => openSite(site, '/content', landings ? {} : { ansicht: 'leistung' })}
              >
                {t(landings ? 'ctCrawlList' : 'ctGoogleList')}
              </Button>
            )}
            <TextCheck key={site.workspaceId} />
          </>
        }
      />
      {landings ? (
        <GoogleInventory key={site.workspaceId} />
      ) : empty ? (
        <Examples />
      ) : !audit.success || !page.success ? (
        <Notice
          title={t('notAvailable')}
          description={t('wrongTarget')}
          tone="amber"
          action={<Button onClick={() => openSite(site, '/content')}>{t('ctBack')}</Button>}
        />
      ) : page.data ? (
        <PageReview key={audit.data + page.data} auditId={audit.data} urlId={page.data} />
      ) : (
        <Inventory auditId={audit.data} />
      )}
    </div>
  )
}
