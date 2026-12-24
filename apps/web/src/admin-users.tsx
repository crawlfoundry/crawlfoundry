import { useState } from 'react'
import type { OperatorUsers } from '@crawlfoundry/contracts/operator-users'
import {
  Button,
  DataTable,
  Field,
  Loading,
  PageHeader,
  Pager,
  Panel,
  Select,
  State,
} from '@crawlfoundry/ui'
import { InviteDialog } from './admin-dialogs.tsx'
import { StateText, Two } from './admin-parts.tsx'
import { peoplePageSize, signIn, useSearch, useUsers } from './admin-people.ts'
import type { Admin } from './admin-state.ts'
import { errorLabel } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'

type User = OperatorUsers['users'][number]
const sorts = ['name', 'lastLoginAt', 'monthCents'] as const
const states = ['all', 'active', 'blocked'] as const
const stateNames = { all: 'adAllUsers', active: 'adAllowed', blocked: 'adBlocked' } as const

export function AdminUsers({ admin }: { admin: Admin }) {
  const { t, locale, go, href } = useSessionPage()
  const search = useSearch(sorts)
  const [state, setState] = useState<(typeof states)[number]>('all')
  const [invite, setInvite] = useState(false)
  const query = useUsers({
    ...search.input,
    ...(state === 'all' ? {} : { state }),
  })
  const { data } = query
  return (
    <>
      <PageHeader
        title={t('adUsers')}
        actions={
          admin.mail?.configured && (
            <Button variant="primary" icon="plus" onClick={() => setInvite(true)}>
              {t('adInvite')}
            </Button>
          )
        }
      />
      <Panel className="ad-list">
        <div className="toolbar">
          <Field
            label={t('adSearchUsers')}
            value={search.text}
            change={search.setText}
            maxLength={120}
          />
          <Select
            label={t('adSignIn')}
            value={state}
            options={states.map((value) => ({ value, label: t(stateNames[value]) }))}
            change={(next) => {
              setState(next)
              search.setPage(1)
            }}
          />
          {data && <span className="count sub">{t('adPeople', { count: data.total })}</span>}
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
          <DataTable<User>
            caption={t('adUsers')}
            rows={data.users}
            serverSort={search.serverSort}
            identify={(user) => user.id}
            empty={<State title={t('adNoUsers')} />}
            columns={[
              {
                id: 'name',
                title: t('adName'),
                mobile: true,
                sort: (user) => user.name,
                display: (user) => (
                  <Button
                    variant="link"
                    className="ad-name"
                    href={href('/betreiber', { s: 'users', entry: user.id })}
                    onClick={() => go('/betreiber', { s: 'users', entry: user.id })}
                  >
                    <Two top={user.name} sub={user.email} />
                  </Button>
                ),
              },
              {
                id: 'organizations',
                title: t('adOrganizations'),
                numeric: true,
                display: (user) => user.organizations.toLocaleString(locale),
              },
              {
                id: 'lastLoginAt',
                title: t('adLastLogin'),
                sort: (user) => user.lastLoginAt ?? 0,
                display: (user) =>
                  user.lastLoginAt ? displayDate(user.lastLoginAt, locale) : t('adNever'),
              },
              {
                id: 'monthCents',
                title: t('adMonthUsed'),
                numeric: true,
                sort: (user) => user.monthCents,
                display: (user) => euro(user.monthCents, locale),
              },
              {
                id: 'state',
                title: t('adSignIn'),
                mobile: true,
                display: (user) => <StateText check={signIn(user.state)} />,
              },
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
      {invite && <InviteDialog close={() => setInvite(false)} />}
    </>
  )
}
