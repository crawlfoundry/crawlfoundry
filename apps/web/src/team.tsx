import { useState } from 'react'
import {
  canAdminister,
  canInvite,
  type Member,
  type TeamView,
} from '@crawlfoundry/contracts/organization'
import {
  Badge,
  Button,
  DataTable,
  Field,
  PageHeader,
  Icon,
  Notice,
  Panel,
  type Column,
} from '@crawlfoundry/ui'
import { displayDate } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { assignable, editable, scopes, websiteCount } from './team-access.ts'
import { TeamDialog, type Intent } from './team-dialog.tsx'
import { Role, area, roleLabel } from './team-permissions.tsx'
import { AccessRequests } from './team-requests.tsx'

type Props = OrganizationPage<TeamView>
type ListProps = { page: Props; open: (intent: Intent) => void }

function Members({ page, open }: ListProps) {
  const { t, view, data, locale } = page
  const { organization } = view
  const admin = canAdminister(organization)
  const self = data.identity.subject
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<string>()
  const today = new Date()
  const day = today.setHours(0, 0, 0, 0)
  useDeadlines([day, new Date(day).setDate(today.getDate() + 1)])
  const yesterday = new Date(day).setDate(today.getDate() - 1)
  const short = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' })
  const dated = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  if (admin && organization.solo)
    return (
      <Panel>
        <Notice
          icon="team"
          tone="blue"
          title={t('tmAlone')}
          description={t('tmAloneHelp', { org: organization.name })}
        />
      </Panel>
    )
  const visible = admin ? view.members : view.members.filter((member) => member.id === self)
  const search = query.trim().toLocaleLowerCase(locale)
  const members = search
    ? visible.filter((member) =>
        [member.name, member.email].some((text) => text.toLocaleLowerCase(locale).includes(search)),
      )
    : visible
  function last({ lastActiveAt: time }: Member) {
    if (!time) return '–'
    const date = new Date(time)
    const value =
      time >= day
        ? t('tmToday')
        : time >= yesterday
          ? t('tmYesterday')
          : (date.getFullYear() === today.getFullYear() ? short : dated).format(date)
    return (
      <time
        dateTime={date.toISOString()}
        title={displayDate(time, locale) + ' · ' + t('tmActivityHelp')}
      >
        {value}
      </time>
    )
  }
  function count(member: Member) {
    const n = websiteCount(view, member)
    return n === null ? '–' : member.scope === 'all' ? t('tmAllCount', { n }) : n
  }
  function approvals(member: Member) {
    if (member.scope === 'none') return t('tmNo')
    if (member.role !== 'member' || member.level === 'manage') return t('tmWork')
    return t(member.level === 'customer' ? 'tmContent' : 'tmNo')
  }
  const toggle = (id: string) => setExpanded(expanded === id ? undefined : id)
  const columns: Column<Member>[] = [
    {
      id: 'person',
      title: t('tmMember'),
      mobile: true,
      display: (member) => {
        const edit = editable(view, self, member)
        return (
          <Button
            className="tm-name"
            variant="link"
            title={member.email}
            aria-expanded={edit ? undefined : expanded === member.id}
            aria-label={edit ? t('tmAccessFor', { name: member.name }) : member.name}
            onClick={() => (edit ? open({ action: 'permissions', member }) : toggle(member.id))}
          >
            <bdi>{member.name}</bdi>
            {edit && <Icon name="edit" />}
          </Button>
        )
      },
    },
    { id: 'role', title: t('tmRole'), mobile: true, display: (member) => roleLabel(member, t) },
    { id: 'sites', title: t('sites'), display: count },
    { id: 'approvals', title: t('tmApprovals'), display: approvals },
    { id: 'last', title: t('tmActivity'), numeric: true, display: last },
    {
      id: 'more',
      title: t('more'),
      mobile: true,
      display: ({ id, name }) => (
        <Button
          icon="expand"
          variant="ghost"
          aria-label={t('tmDetails', { name })}
          aria-expanded={expanded === id}
          onClick={() => toggle(id)}
        />
      ),
    },
  ]
  return (
    <Panel className="tm-table">
      <header className="toolbar">
        <span className="tm-chip">{admin ? t('tmTotal', { n: visible.length }) : t('tmOwn')}</span>
        {admin && (visible.length > 10 || query) && (
          <Field type="search" label={t('tmFind')} value={query} change={setQuery} />
        )}
      </header>
      <DataTable
        caption={t('tmMembers')}
        identify={(m) => m.id}
        columns={columns}
        rows={members}
        detail={(member) =>
          expanded === member.id && (
            <dl className="tm-expanded">
              <div>
                <dt>{t('sites')}</dt>
                <dd>{count(member)}</dd>
              </div>
              <div>
                <dt>{t('tmActivity')}</dt>
                <dd>{last(member)}</dd>
              </div>
              <div>
                <dt>{t('tmApprovals')}</dt>
                <dd>{approvals(member)}</dd>
              </div>
              <div>
                <dt>{t('tmScope')}</dt>
                <dd>{area(view, member, t, true)}</dd>
              </div>
              <div className="tm-mail">
                <dt>{t('email')}</dt>
                <dd>
                  <bdi>{member.email}</bdi>
                </dd>
              </div>
              <div>
                <dt>{t('tmBilling')}</dt>
                <dd>{t(member.billing ? 'yes' : 'no')}</dd>
              </div>
              {editable(view, self, member) && (
                <div>
                  <dt className="sr">{t('tmAccess')}</dt>
                  <dd>
                    <Button variant="link" onClick={() => open({ action: 'permissions', member })}>
                      {t('tmAccess')}
                    </Button>
                  </dd>
                </div>
              )}
            </dl>
          )
        }
        empty={<Notice icon="search" title={t('tmNoMatch')} />}
      />
      {admin && (
        <footer className="tm-count">
          {t('tmCount', { n: members.length, total: visible.length })}
        </footer>
      )}
    </Panel>
  )
}

function Invitations({ page, open }: ListProps) {
  const { view, t, locale } = page
  const { invitations, organization } = view
  const deadline = useDeadlines(invitations.map(({ expiresAt }) => expiresAt))
  if (!canInvite(organization) || !invitations.length) return null
  return (
    <Panel title={t(canAdminister(organization) ? 'tmInvites' : 'tmMyInvites')}>
      <ul className="tm-invitations">
        {invitations.map((invitation) => {
          const { id, email, permission, expiresAt } = invitation
          return (
            <li key={id}>
              <div className="tm-details">
                <strong>{email}</strong>
                {expiresAt <= deadline ? (
                  <Badge tone="amber">{t('tmExpired')}</Badge>
                ) : (
                  <span className="sub">
                    {t('validUntil')} · {displayDate(expiresAt, locale)}
                  </span>
                )}
              </div>
              <div className="tm-details">
                <Role access={permission} t={t} />
                <span>{area(view, permission, t)}</span>
              </div>
              <div className="actions">
                {assignable(view, permission) && (
                  <Button
                    icon="refresh"
                    aria-label={t('tmRenewFor', { email })}
                    onClick={() => open({ action: 'renew', invitation })}
                  >
                    {t('tmRenew')}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  className="tm-remove"
                  icon="trash"
                  aria-label={t('tmRevokeFor', { email })}
                  title={t('tmRevoke')}
                  onClick={() => open({ action: 'revoke', invitation })}
                />
              </div>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

function TeamPage(page: Props) {
  const { t, view } = page
  const { organization } = view
  const [dialog, setDialog] = useState<Intent>()
  const [message, setMessage] = useState<Label>()
  function open(intent: Intent) {
    setMessage(undefined)
    setDialog(intent)
  }
  function close(result?: Label) {
    setDialog(undefined)
    setMessage(result)
  }
  return (
    <div className="stack tm-page">
      <PageHeader
        title={t('tmTitle')}
        actions={
          <>
            {organization.role !== 'owner' && (
              <Button icon="logout" onClick={() => open({ action: 'leave' })}>
                {t('tmLeave')}
              </Button>
            )}
            {scopes(view).length > 0 && (
              <Button
                icon="plus"
                variant={dialog ? 'plain' : 'primary'}
                onClick={() => open({ action: 'invite' })}
              >
                {t('tmInvite')}
              </Button>
            )}
          </>
        }
      />
      {message && <Notice title={t(message)} icon="done" tone="teal" />}
      <AccessRequests page={page} done={close} />
      <Members page={page} open={open} />
      <Invitations page={page} open={open} />
      {dialog && (
        <TeamDialog key={dialog.action} page={page} intent={dialog} open={open} close={close} />
      )}
    </div>
  )
}

export function Team(props: OrganizationPage<TeamView>) {
  const { organization } = props.view
  return (
    <TeamPage
      key={[organization.organizationId, organization.accessRevision, props.generation].join('/')}
      {...props}
    />
  )
}
