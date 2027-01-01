import { useState } from 'react'
import type { OperatorUser } from '@crawlfoundry/contracts/operator-users'
import { Button, DataTable, Loading, Panel, State } from '@crawlfoundry/ui'
import { PersonDialog, type PersonAction } from './admin-dialogs.tsx'
import { GiftDialog, type Team } from './admin-gift.tsx'
import { Row, Stamp, StateText, SubHead, TeamLink, Two } from './admin-parts.tsx'
import { signIn, useOrganizations, useUser } from './admin-people.ts'
import { errorLabel, RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { roleLabel } from './team-permissions.tsx'

type Membership = OperatorUser['organizations'][number]
const obstacles = {
  operator: 'adOwnAccount',
  owner: 'adOwnsTeam',
  mail: 'mailUnavailable',
  blocked: 'adUnblockFirst',
} as const satisfies Record<string, Label>
const events = {
  block: 'adEvBlock',
  unblock: 'adEvUnblock',
  endSessions: 'adEvEnd',
  resetPassword: 'adEvReset',
  passwordSet: 'adEvPassword',
  delete: 'adEvDelete',
  endSession: 'adEvEndOne',
  changeEmail: 'adEvEmail',
  approveSignup: 'adEvSignup',
  giftAllow: 'adEvGift',
  giftDeny: 'adEvNoGift',
  resetFactor: 'adEvFactor',
} as const satisfies Record<OperatorUser['events'][number]['action'], Label>

export function AdminUser({ id }: { id: string }) {
  const { t, go } = useSessionPage()
  const query = useUser(id)
  const back = () => go('/betreiber', { s: 'users' })
  // An older answer never stands in for one that just failed.
  if (query.isError) {
    const gone = query.error instanceof RequestError && query.error.code === 'not_found'
    return (
      <Panel title={t('adUsers')}>
        <State
          kind={gone ? 'empty' : 'error'}
          title={t(gone ? 'adPersonGone' : errorLabel(query.error))}
          action={
            <Button
              onClick={() => {
                if (gone) back()
                else query.refetch().catch(() => undefined)
              }}
            >
              {t(gone ? 'adToUsers' : 'retry')}
            </Button>
          }
        />
      </Panel>
    )
  }
  return query.data ? <Person user={query.data} back={back} /> : <Loading label={t('loading')} />
}

function Person({ user, back }: { user: OperatorUser; back: () => void }) {
  const { t, locale } = useSessionPage()
  const [action, setAction] = useState<PersonAction>()
  const [team, setTeam] = useState<Team>()
  const credit = useOrganizations({ page: 1 }).data?.credit === true
  const spent = user.organizations.reduce((sum, item) => sum + item.monthCents, 0)
  const blocked = user.state === 'blocked'
  const why = (key: keyof OperatorUser['obstacles']) => {
    const obstacle = user.obstacles[key]
    return obstacle && t(obstacles[obstacle])
  }
  const allowance = ({ spending }: Membership) =>
    spending.mode === 'none'
      ? t('adSpendNone')
      : spending.mode === 'unlimited'
        ? t('adSpendUnlimited')
        : t('adSpendUpTo', { limit: euro(spending.maximumCents, locale) })
  return (
    <>
      <SubHead to={{ s: 'users' }} title={user.name} sub={user.email} />
      <div className="ad-two cn-even">
        <Panel title={t('adSignIn')}>
          <ul className="ad-rows">
            <Row
              top={<StateText check={signIn(user.state)} />}
              sub={user.blocked ? user.blocked.reason : why('block')}
            >
              {(blocked || !user.obstacles.block) && (
                <Button onClick={() => setAction(blocked ? 'unblock' : 'block')}>
                  {t(blocked ? 'adUnblock' : 'adBlock')}
                </Button>
              )}
            </Row>
            <Row top={t('adSessions')} sub={t('adSessionsOpen', { count: user.sessions })}>
              {user.sessions > 0 && (
                <Button onClick={() => setAction('endSessions')}>{t('adEnd')}</Button>
              )}
            </Row>
            <Row top={t('password')} sub={why('resetPassword') ?? t('adResetHint')}>
              {!user.obstacles.resetPassword && (
                <Button onClick={() => setAction('resetPassword')}>{t('adResetSend')}</Button>
              )}
            </Row>
            <Row top={t('sfTitle')} sub={t(user.factor ? 'adFactorOn' : 'adFactorOff')}>
              {user.factor && !user.operator && (
                <Button onClick={() => setAction('resetFactor')}>{t('adFactorReset')}</Button>
              )}
            </Row>
            <Row top={t('adDeleteRow')} sub={why('delete') ?? t('adDeleteHint')}>
              {!user.obstacles.delete && (
                <Button aria-label={t('adDeleteRow')} onClick={() => setAction('delete')}>
                  {t('adDelete')}
                </Button>
              )}
            </Row>
          </ul>
        </Panel>
        <Panel title={t('adAccount')}>
          <ul className="ad-rows">
            <Row top={t('email')} sub={t(user.emailVerified ? 'adVerified' : 'adUnverified')} />
            <Row top={t('adLastLogin')}>
              {user.lastLoginAt ? <Stamp at={user.lastLoginAt} /> : t('adNever')}
            </Row>
            <Row top={t('adCreated')}>
              <Stamp at={user.createdAt} />
            </Row>
            <Row top={t('adMonthUsed')} sub={t('adAllTeams')}>
              {euro(spent, locale)}
            </Row>
          </ul>
        </Panel>
      </div>
      <Panel title={t('adOrganizations')} className="ad-list">
        <DataTable<Membership>
          caption={t('adOrganizations')}
          rows={user.organizations}
          identify={(item) => item.id}
          empty={<State title={t('adNoTeams')} />}
          columns={[
            {
              id: 'name',
              title: t('adOrganization'),
              mobile: true,
              sort: (item) => item.name.toLowerCase(),
              display: (item) => (
                <Two
                  top={<TeamLink id={item.id} name={item.name} />}
                  sub={roleLabel({ ...item, targets: [], billing: false }, t)}
                />
              ),
            },
            {
              id: 'allowance',
              title: t('adSpending'),
              display: allowance,
            },
            {
              id: 'spent',
              title: t('adMonthUsed'),
              numeric: true,
              sort: (item) => item.monthCents,
              display: (item) => (
                <Two
                  top={euro(item.monthCents, locale)}
                  sub={t('adOfTeam', { total: euro(item.totalCents, locale) })}
                />
              ),
            },
            {
              id: 'balance',
              title: t('adBalance'),
              numeric: true,
              mobile: true,
              sort: (item) => item.availableCents,
              display: (item) => euro(item.availableCents, locale),
            },
            ...(credit
              ? [
                  {
                    id: 'act',
                    title: '',
                    mobile: true,
                    display: (item: Membership) => (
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
      </Panel>
      {user.events.length > 0 && (
        <Panel title={t('adPersonEvents')}>
          <ul className="ad-rows">
            {user.events.map((event) => (
              <Row
                key={event.id}
                top={t(events[event.action])}
                sub={[event.actor, event.reason].filter(Boolean).join(' · ')}
              >
                <Stamp at={event.at} />
              </Row>
            ))}
          </ul>
        </Panel>
      )}
      {action && (
        <PersonDialog user={user} action={action} close={() => setAction(undefined)} deleted={back} />
      )}
      {team && <GiftDialog team={team} close={() => setTeam(undefined)} />}
    </>
  )
}
