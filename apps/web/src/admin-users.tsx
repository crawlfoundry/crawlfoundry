import { useState } from 'react'
import type { OperatorUsers } from '@crawlfoundry/contracts/operator-users'
import {
  Button,
  type Column,
  DataTable,
  Field,
  Loading,
  Pager,
  Panel,
  Segments,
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
  const channels = data?.users.some((person) => person.cloudUsed !== undefined)
  const spending = (person: User) =>
    person.cloudCents === undefined || person.connectCents === undefined ? (
      '—'
    ) : (
      <Two
        top={t('adCloudSpend', { amount: euro(person.cloudCents, locale) })}
        sub={t('adConnectSpend', { amount: euro(person.connectCents, locale) })}
      />
    )
  const usage: Column<User>[] = channels
    ? [
        {
          id: 'channels',
          title: t('adChannels'),
          mobile: true,
          display: (person) => {
            if (
              person.cloudUsed === undefined ||
              person.connectLinks === undefined ||
              person.connectCents === undefined ||
              person.cloudCents === undefined
            )
              return '—'
            const cloud = person.cloudUsed || person.cloudCents > 0
            const connect = person.connectLinks > 0 || person.connectCents > 0
            return (
              <>
                <Two
                  top={t(cloud ? (connect ? 'adBoth' : 'adCloud') : connect ? 'adConnect' : 'adNeither')}
                  sub={t('adPaired', { count: person.connectLinks })}
                />
                <span className="ad-small-usage">{spending(person)}</span>
              </>
            )
          },
        },
        {
          id: 'channelSpend',
          title: t('adChannelSpend'),
          numeric: true,
          display: spending,
        },
      ]
    : []
  return (
    <>
      <Panel
        title={t('adUsers')}
        className={channels ? 'ad-list ad-cloud-users' : 'ad-list'}
        tools={
          (admin.mail?.configured || data?.invitation) && (
            <Button variant="primary" icon="plus" onClick={() => setInvite(true)}>
              {t('adInvite')}
            </Button>
          )
        }
      >
        <div className="toolbar">
          <Segments
            label={t('adSignIn')}
            value={state}
            options={states.map((value) => ({ value, label: t(stateNames[value]) }))}
            change={(next) => {
              setState(next)
              search.setPage(1)
            }}
          />
          {data && <span className="count sub">{t('adPeople', { count: data.total })}</span>}
          <Field
            label={t('adSearchUsers')}
            value={search.text}
            change={search.setText}
            maxLength={120}
          />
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
                  <>
                    <Button
                      variant="link"
                      className="ad-name"
                      href={href('/betreiber', { s: 'users', entry: user.id })}
                      onClick={() => go('/betreiber', { s: 'users', entry: user.id })}
                    >
                      <Two top={user.name} sub={user.email} />
                    </Button>
                    {channels && (
                      <span className="ad-small-state">
                        <StateText check={signIn(user.state)} />
                      </span>
                    )}
                  </>
                ),
              },
              {
                id: 'organizations',
                title: t('adOrganizations'),
                numeric: true,
                display: (user) => user.organizations.toLocaleString(locale),
              },
              ...usage,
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
                mobile: !channels,
                display: (user) => <StateText check={signIn(user.state)} />,
              },
            ]}
          />
        )}
        {channels && <p className="sub ad-channel-help">{t('adChannelHelp')}</p>}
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
      {invite && <InviteDialog copy={data?.invitation === 'copy'} close={() => setInvite(false)} />}
    </>
  )
}
