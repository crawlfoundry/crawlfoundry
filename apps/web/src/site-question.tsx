import { useEffect, useState } from 'react'
import { ChoiceRows, Field, GuideQuiet, GuideResult, Loading, Pager } from '@crawlfoundry/ui'
import type { Service } from '@crawlfoundry/contracts/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { errorLabel } from './api.ts'
import { useConnectionOverview } from './connection-overview.ts'
import { useSessionPage } from './context.ts'
import { pagerText } from './overview-pager.ts'
import { SiteNotice } from './site-parts.tsx'

const size = 6
// A service of the organization that several websites still lack or that hangs on several of
// them: the window first asks for which one. A single one needs no question.
export function SiteQuestion({
  name,
  service,
  broken,
  organization,
  choose,
  close,
}: {
  name: string
  service: Service
  // Websites where it no longer delivers, instead of those without it.
  broken: boolean
  organization: Organization
  choose: (site: WorkspaceId) => void
  close: () => void
}) {
  const { t, locale } = useSessionPage()
  const [text, type] = useState('')
  const [page, turn] = useState(1)
  const [picked, pick] = useState<WorkspaceId>()
  const search = text.trim()
  const query = useConnectionOverview(organization, {
    service,
    filter: broken ? 'attention' : 'missing',
    page,
    size,
    ...(search && { search }),
  })
  const { data } = query
  const items = data?.items ?? []
  const only = !search && data?.total === 1 ? items[0]?.workspaceId : undefined
  useEffect(() => {
    if (only) choose(only)
    // The answer decides once, and the choice closes this question.
  }, [only])
  const chosen = items.find((row) => row.workspaceId === picked) ?? items[0]
  if (data && !data.total && !search)
    return (
      <SiteNotice
        name={name}
        icon="check"
        state="ok"
        title={t(broken ? 'gsAllFine' : 'gsAllLinked')}
        why={t(broken ? 'gsAllFineWhy' : 'gsAllLinkedWhy', { name })}
        close={close}
      />
    )
  const many = !!data && (data.total > size || !!search)
  return (
    <SiteNotice
      name={name}
      icon="globe"
      title={t('gsWhichSite')}
      why={t(broken ? 'gsWhichBroken' : 'gsWhichOpen', { name })}
      list={
        query.isError ? (
          <GuideResult state="bad">{t(errorLabel(query.error))}</GuideResult>
        ) : !data || only ? (
          <Loading label={t('loading')} />
        ) : items.length ? (
          <>
            <ChoiceRows
              legend={t('gsWhichSite')}
              options={items.map((row) => ({
                value: row.workspaceId,
                title: row.domain,
                note: row.customer ?? undefined,
              }))}
              value={chosen?.workspaceId ?? ''}
              change={(value) => pick(items.find((row) => row.workspaceId === value)?.workspaceId)}
            />
            {data.total > size && (
              <Pager
                compact
                page={page}
                pageSize={size}
                total={data.total}
                change={({ page: next }) => turn(next)}
                text={pagerText(t, locale)}
              />
            )}
          </>
        ) : (
          <GuideResult state="open">{t('gsNoSite')}</GuideResult>
        )
      }
      left={<GuideQuiet label={t('close')} run={close} />}
      main={{
        label: t(query.isError ? 'gdCheckAgain' : 'next'),
        primary: true,
        busy: query.isFetching,
        disabled: !query.isError && !chosen,
        run: () => {
          if (query.isError) query.refetch().catch(() => undefined)
          else if (chosen) choose(chosen.workspaceId)
        },
      }}
      close={close}
    >
      {many && (
        <Field
          label={t('gsFindSite')}
          value={text}
          maxLength={100}
          change={(value) => {
            type(value)
            turn(1)
          }}
        />
      )}
    </SiteNotice>
  )
}
