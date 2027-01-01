import { useState } from 'react'
import type { OperatorOrganizations } from '@crawlfoundry/contracts/operator-users'
import { Button, DataTable, Field, Loading, Pager, Panel, State } from '@crawlfoundry/ui'
import { HeldDeletions } from './admin-closures.tsx'
import { GiftDialog, type Team } from './admin-gift.tsx'
import { TeamLink, Two } from './admin-parts.tsx'
import { peoplePageSize, useOrganizations, useSearch } from './admin-people.ts'
import { errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'

type Item = OperatorOrganizations['organizations'][number]
const sorts = ['name', 'members', 'monthCents', 'availableCents'] as const

export function AdminOrganizations() {
  const { t, locale, go, href } = useSessionPage()
  const search = useSearch(sorts)
  const [team, setTeam] = useState<Team>()
  const query = useOrganizations(search.input)
  const { data } = query
  return (
    <>
      <HeldDeletions />
      <Panel title={t('adOrganizations')} className="ad-list">
        <div className="toolbar">
          {data && <span className="count sub">{t('adTeams', { count: data.total })}</span>}
          <Field label={t('adSearchOrgs')} value={search.text} change={search.setText} maxLength={120} />
        </div>
        {query.isError ? (
          <State
            kind="error"
            title={t(errorLabel(query.error))}
            action={
              <Button
                icon="refresh"
                onClick={() => {
                  query.refetch().catch(() => undefined)
                }}
              >
                {t('retry')}
              </Button>
            }
          />
        ) : !data ? (
          <Loading label={t('loading')} />
        ) : (
          <DataTable<Item>
            caption={t('adOrganizations')}
            rows={data.organizations}
            serverSort={search.serverSort}
            identify={(item) => item.id}
            empty={<State title={t('adNoOrgs')} />}
            columns={[
              {
                id: 'name',
                title: t('adOrganization'),
                mobile: true,
                sort: (item) => item.name,
                display: (item) => {
                  const person = item.ownerId && { s: 'users' as const, entry: item.ownerId }
                  return (
                    <Two
                      top={<TeamLink id={item.id} name={item.name} />}
                      sub={
                        person ? (
                          <Button
                            variant="link"
                            className="ad-name"
                            href={href('/betreiber', person)}
                            onClick={() => go('/betreiber', person)}
                          >
                            {item.owner}
                          </Button>
                        ) : (
                          t('adNoOwner')
                        )
                      }
                    />
                  )
                },
              },
              {
                id: 'members',
                title: t('adMembers'),
                numeric: true,
                sort: (item) => item.members,
                display: (item) => item.members.toLocaleString(locale),
              },
              {
                id: 'monthCents',
                title: t('adMonthUsed'),
                numeric: true,
                sort: (item) => item.monthCents,
                display: (item) => euro(item.monthCents, locale),
              },
              {
                id: 'availableCents',
                title: t('adBalance'),
                numeric: true,
                mobile: true,
                sort: (item) => item.availableCents,
                display: (item) => euro(item.availableCents, locale),
              },
              ...(data.credit
                ? [
                    {
                      id: 'act',
                      title: '',
                      mobile: true,
                      display: (item: Item) => (
                        <Button
                          icon="plus"
                          aria-label={t('obGift') + ': ' + item.name}
                          onClick={() => setTeam(item)}
                        >
                          <span className="desktop">{t('obGiveNone')}</span>
                        </Button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
        {data && data.total > peoplePageSize && (
          <Pager
            page={search.page}
            pageSize={peoplePageSize}
            sizes={[peoplePageSize]}
            total={data.total}
            change={({ page }) => search.setPage(page)}
            text={pagerText(t, locale)}
          />
        )}
      </Panel>
      {team && <GiftDialog team={team} close={() => setTeam(undefined)} />}
    </>
  )
}
