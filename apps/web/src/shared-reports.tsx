import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, DataTable, Heading, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { periodLabel } from './reports-data.ts'
import { customerReport } from './shared-reports-api.ts'
import { CustomerCopy } from './shared-reports-document.tsx'

export function SharedReports(props: OrganizationPage) {
  const { organization } = props.view
  if (
    organization.role !== 'member' ||
    organization.level !== 'customer' ||
    organization.billing ||
    organization.scope === 'none'
  )
    return <Notice title={props.t('notAvailable')} />
  return (
    <Reading
      key={[props.generation, organization.organizationId, organization.accessRevision].join(':')}
      {...props}
    />
  )
}

function Reading({ data, t, locale, generation, view }: OrganizationPage) {
  const { organization } = view
  const [page, go] = useState(1)
  const [key, open] = useState<string>()
  const result = useQuery({
    queryKey: [
      'shared-reports',
      generation,
      organization.organizationId,
      organization.accessRevision,
      organization.revision,
      page,
      key,
    ],
    queryFn: ({ signal }) => customerReport(data.identity.session, organization, page, key, signal),
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: 10000,
  })
  const value = result.data
  const back = key && (
    <div className="rp-tools">
      <Button icon="left" variant="ghost" onClick={() => open(undefined)}>
        {t('rpSharedBack')}
      </Button>
    </div>
  )
  if (result.isError) {
    const removed =
      result.error instanceof RequestError &&
      ['forbidden', 'not_found', 'unauthorized'].includes(result.error.code)
    return (
      <div className="stack">
        {back}
        <Notice
          alert
          tone="amber"
          title={removed ? t('rpNoAccess') : t(errorLabel(result.error))}
          action={
            <Button
              onClick={() => {
                result.refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          }
        />
      </div>
    )
  }
  if (!value) return <Loading label={t('loading')} />
  if ('key' in value)
    return (
      <CustomerCopy
        key={value.key}
        report={value}
        locale={locale}
        back={back}
        reload={async () => {
          const current = await result.refetch({ throwOnError: true })
          return current.data && 'key' in current.data ? current.data : undefined
        }}
      />
    )
  return (
    <div className="stack">
      <Heading title={t('rpSharedTitle')} subtitle={organization.name} />
      <Panel className="table-panel rp-list">
        <DataTable
          caption={t('rpSharedTitle')}
          rows={value.items}
          identify={(r) => r.key}
          columns={[
            {
              id: 'title',
              title: t('rpName'),
              mobile: true,
              display: (r) => (
                <Button variant="link" onClick={() => open(r.key)}>
                  <bdi>{r.title}</bdi>
                </Button>
              ),
            },
            {
              id: 'domain',
              title: t('docWebsite'),
              mobile: true,
              display: (r) => <bdi>{r.domain}</bdi>,
            },
            {
              id: 'period',
              title: t('rpPeriod'),
              mobile: true,
              display: (r) => periodLabel(r.period, locale),
            },
          ]}
          empty={<Notice icon="report" title={t('rpSharedEmpty')} />}
        />
        {(page > 1 || value.more) && (
          <div className="feature-footer actions">
            <Button icon="left" disabled={page === 1} onClick={() => go(page - 1)}>
              {t('kwEarlier')}
            </Button>
            <Button icon="right" disabled={!value.more} onClick={() => go(page + 1)}>
              {t('kwMore')}
            </Button>
          </div>
        )}
      </Panel>
    </div>
  )
}
