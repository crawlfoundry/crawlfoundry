import { useState, type ReactNode } from 'react'
import {
  canAdminister,
  canInvite,
  type Member,
  type TeamView,
} from '@crawlfoundry/contracts/organization'
import {
  ActionMenu,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  GhostTable,
  Icon,
  Notice,
  PageHeader,
  Panel,
  Select,
  ToolButton,
  type Column,
  type MenuAction,
} from '@crawlfoundry/ui'
import { initials } from './agents-labels.ts'
import { useBudgets } from './budget-parts.tsx'
import { displayDate } from './context.ts'
import { LoadProblem, useCommand, useDeadlines } from './evidence.tsx'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { assignable, editable, scopes, transferable, type Access } from './team-access.ts'
import { TeamDialog, type Intent } from './team-dialog.tsx'
import { area, roleLabel } from './team-permissions.tsx'
import { AccessRequests } from './team-requests.tsx'
import { MoreSpending } from './team-spending-request.tsx'
import { invitedSpending, memberSpending, spends } from './team-spending.tsx'

type Props = OrganizationPage<TeamView>
type TeamAction = Intent | { action: 'budget'; userId: string }
type ListProps = { page: Props; open: (intent: TeamAction) => void; delegated?: Set<string> }
type Invitation = TeamView['invitations'][number]
// Members and invitations share one table, so every group has the same columns.
type Row = {
  id: string
  name: string
  person: ReactNode
  note: ReactNode
  invited?: boolean
  access: Access
  spending: ReactNode
  last: ReactNode
  self?: boolean
  actions: MenuAction[]
}

function Group({
  page,
  title,
  rows,
  last,
  tools,
}: {
  page: Props
  title: string
  rows: Row[]
  // The heading of the last column. Open invitations show until when they work.
  last: string
  tools?: ReactNode
}) {
  const { t, view } = page
  const columns: Column<Row>[] = [
    {
      id: 'person',
      title: t('tmPerson'),
      mobile: true,
      display: ({ person, note, name, invited }) => (
        <span className="tm-person">
          <span className={'tm-mark' + (invited ? ' invited' : '')} aria-hidden="true">
            {invited ? <Icon name="mail" /> : initials(name)}
          </span>
          <span>
            {person}
            <small className={invited ? 'tm-until' : undefined}>{note}</small>
          </span>
        </span>
      ),
    },
    {
      id: 'access',
      title: t('tmKind'),
      mobile: true,
      display: ({ access }) => (
        <span className="tm-kind">
          {roleLabel(access, t)}
          {access.scope !== 'none' && <small>{area(view, access, t)}</small>}
        </span>
      ),
    },
    {
      id: 'sites',
      title: t('sites'),
      display: ({ access }) => (
        <span title={area(view, access, t, true)}>
          {access.scope === 'none' ? '–' : area(view, access, t)}
        </span>
      ),
    },
    { id: 'spending', title: t('tmSpent'), numeric: true, display: (row) => row.spending },
    { id: 'last', title: last, numeric: true, display: (row) => row.last },
    {
      id: 'menu',
      title: t('tmActions'),
      header: <span className="sr">{t('tmActions')}</span>,
      mobile: true,
      display: ({ self, name, actions }) =>
        self ? (
          <span className="sub">{t('tmYou')}</span>
        ) : (
          <ActionMenu label={t('tmActionsFor', { name })} items={actions} />
        ),
    },
  ]
  return (
    <Panel className="tm-table" title={title} tools={tools}>
      <DataTable
        caption={title}
        identify={(row) => row.id}
        columns={columns}
        rows={rows}
        empty={<Notice icon="search" title={t('tmNoMatch')} />}
      />
    </Panel>
  )
}

function useRows({ page, open, delegated }: ListProps) {
  const { t, view, data, locale } = page
  const { organization, invitations } = view
  const self = data.identity.subject
  const today = new Date()
  const day = today.setHours(0, 0, 0, 0)
  useDeadlines([day, new Date(day).setDate(today.getDate() + 1)])
  const deadline = useDeadlines(invitations.map(({ expiresAt }) => expiresAt))
  const yesterday = new Date(day).setDate(today.getDate() - 1)
  const short = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' })
  const dated = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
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
  function member(entry: Member): Row {
    const { id, name, email } = entry
    const edit = editable(view, self, entry)
    const actions: MenuAction[] = []
    if (edit) {
      actions.push({
        id: 'permissions',
        label: t('tmAccess'),
        icon: 'edit',
        act: () => open({ action: 'permissions', member: entry }),
      })
      const manages = entry.role === 'member' && entry.level === 'manage' && view.sites.length > 0
      if (delegated?.has(id) || manages)
        actions.push({
          id: 'budget',
          label: t('tmBudgets'),
          icon: 'edit',
          act: () => open({ action: 'budget', userId: id }),
        })
      if (transferable(view, self, entry))
        actions.push({
          id: 'transferOwner',
          label: t('tmTransfer'),
          icon: 'switch',
          act: () => open({ action: 'transferOwner', member: entry }),
        })
      actions.push({
        id: 'remove',
        label: t('tmRemove'),
        icon: 'trash',
        danger: true,
        act: () => open({ action: 'remove', member: entry }),
      })
    }
    return {
      id,
      name,
      note: <bdi>{email}</bdi>,
      person: edit ? (
        <Button
          className="tm-name"
          variant="link"
          aria-label={t('tmAccessFor', { name })}
          onClick={() => open({ action: 'permissions', member: entry })}
        >
          <bdi>{name}</bdi>
        </Button>
      ) : (
        <strong>
          <bdi>{name}</bdi>
        </strong>
      ),
      access: entry,
      spending: memberSpending(entry, t, locale),
      last: last(entry),
      self: id === self,
      actions,
    }
  }
  function invitation(entry: Invitation): Row {
    const { id, email, permission, expiresAt } = entry
    const actions: MenuAction[] = []
    if (assignable(view, permission))
      actions.push({
        id: 'renew',
        label: t(entry.delivery === 'failed' ? 'tmCopy' : view.mail ? 'tmResend' : 'tmRenew'),
        icon: 'refresh',
        act: () => open({ action: 'renew', invitation: entry }),
      })
    // Only the owner decides about invitations for admins.
    if (permission.role !== 'admin' || organization.role === 'owner')
      actions.push({
        id: 'revoke',
        label: t('tmRevoke'),
        icon: 'trash',
        danger: true,
        act: () => open({ action: 'revoke', invitation: entry }),
      })
    return {
      id,
      name: email,
      invited: true,
      person: (
        <strong>
          <bdi>{email}</bdi>
        </strong>
      ),
      note:
        expiresAt <= deadline
          ? t('tmExpired')
          : entry.delivery
            ? t(
                ({ pending: 'tmMailed', sent: 'tmDelivered', failed: 'tmDeliveryFailed' } as const)[
                  entry.delivery
                ],
              )
            : t('tmValidUntil', { date: short.format(expiresAt) }),
      access: permission,
      spending: spends(permission) ? invitedSpending(entry.spending, t, locale) : '–',
      last:
        expiresAt <= deadline ? (
          t('tmExpired')
        ) : (
          <time dateTime={new Date(expiresAt).toISOString()} title={displayDate(expiresAt, locale)}>
            {dated.format(expiresAt)}
          </time>
        ),
      actions,
    }
  }
  return { member, invitation, self }
}

function Lists(props: ListProps) {
  const { page } = props
  const { t, view, locale } = page
  const { organization, members, invitations } = view
  const { member, invitation } = useRows(props)
  const [query, setQuery] = useState('')
  const people = members.filter((entry) => entry.role === 'member')
  const search = query.trim().toLocaleLowerCase(locale)
  const found = people.filter((entry) =>
    [entry.name, entry.email].some((text) => text.toLocaleLowerCase(locale).includes(search)),
  )
  const leaders = members
    .filter((entry) => entry.role !== 'member')
    .toSorted((a, b) => Number(b.role === 'owner') - Number(a.role === 'owner'))
  return (
    <>
      <Group page={page} title={t('tmOrganization')} last={t('tmActivity')} rows={leaders.map(member)} />
      {people.length > 0 && (
        <Group
          page={page}
          title={t('tmPeople')}
          last={t('tmActivity')}
          rows={found.map(member)}
          tools={
            people.length > 10 && (
              <Field type="search" label={t('tmFind')} value={query} change={setQuery} />
            )
          }
        />
      )}
      {canInvite(organization) && invitations.length > 0 && (
        <Group
          page={page}
          title={t('tmInvites')}
          last={t('tmValid')}
          rows={invitations.map(invitation)}
        />
      )}
    </>
  )
}

// Members see their own access. Everything about others stays with the admins.
function OwnAccess({ page, open }: ListProps) {
  const { t, view, locale } = page
  const { organization, members, invitations } = view
  const { invitation, self } = useRows({ page, open })
  const own = members.find((entry) => entry.id === self)
  if (!own) return null
  return (
    <>
      <Panel title={t('tmOwn')}>
        <dl className="tm-own">
          <div>
            <dt>{t('tmKind')}</dt>
            <dd>{roleLabel(own, t)}</dd>
          </div>
          {own.scope !== 'none' && (
            <div>
              <dt>{t('sites')}</dt>
              <dd>{own.scope === 'all' ? t('tmAll') : view.sites.map((s) => s.domain).join(', ')}</dd>
            </div>
          )}
          {spends(own) && (
            <div>
              <dt>{t('tmSpent')}</dt>
              <dd>
                {memberSpending(own, t, locale)}
                {own.spending.mode !== 'unlimited' && <MoreSpending organization={organization} />}
              </dd>
            </div>
          )}
          <div>
            <dt>{t('tmBilling')}</dt>
            <dd>{t(own.billing ? 'yes' : 'no')}</dd>
          </div>
        </dl>
      </Panel>
      {canInvite(organization) && invitations.length > 0 && (
        <Group
          page={page}
          title={t('tmMyInvites')}
          last={t('tmValid')}
          rows={invitations.map(invitation)}
        />
      )}
    </>
  )
}

function Alone({ page, open }: ListProps) {
  const { t } = page
  const [email, setEmail] = useState('')
  return (
    <EmptyState
      state="empty"
      backdrop={
        <GhostTable
          label={t('tmTitle')}
          columns={[t('tmPerson'), t('tmKind'), t('sites'), t('tmSpent'), t('tmActivity')]}
          rows={6}
          marks
        />
      }
      title={t('tmAlone')}
      note={t('tmAloneHelp')}
      action={
        <form
          className="tm-quick"
          onSubmit={(event) => {
            event.preventDefault()
            open({ action: 'invite', email })
          }}
        >
          <Field
            label={t('email')}
            type="email"
            autoComplete="off"
            placeholder={t('tmMailExample')}
            value={email}
            change={setEmail}
          />
          <Button type="submit" variant="primary">
            {t('tmNext')}
          </Button>
        </form>
      }
    />
  )
}

function BudgetAccess({
  page,
  query,
  userId,
  close,
}: {
  page: Props
  query: ReturnType<typeof useBudgets>
  userId: string
  close: (result?: Label) => void
}) {
  const { t, view } = page
  const { organization } = view
  const member = view.members.find((entry) => entry.id === userId)
  const command = useCommand(userId)
  const [chosen, choose] = useState('')
  const [revision] = useState(organization.revision)
  const budgets = query.data
  const assigned = new Set(
    budgets?.delegates.filter((item) => item.userId === userId).map((item) => item.workspaceId),
  )
  const active = new Set(
    budgets?.items.filter((item) => item.kind === 'workspace').map((item) => item.target),
  )
  // An old permission can still be withdrawn after the person's scope changes.
  const sites = view.sites.filter(({ workspaceId, customerId }) => {
    if (assigned.has(workspaceId)) return true
    if (!active.has(workspaceId) || member?.role !== 'member' || member.level !== 'manage') return false
    return (
      member.scope === 'all' ||
      (member.scope === 'site' && member.targets.includes(workspaceId)) ||
      (member.scope === 'customer' && customerId !== null && member.targets.includes(customerId))
    )
  })
  const site = sites.find((item) => item.workspaceId === chosen) ?? sites[0]
  const stale = revision !== organization.revision || revision !== budgets?.revision || !member
  const dismiss = () => {
    if (!command.busy) close()
  }
  function save() {
    if (!site || stale) return
    const workspaceId = site.workspaceId
    const enabled = !assigned.has(workspaceId)
    command.run(
      () => page.change({ action: 'budgetDelegate', workspaceId, userId, enabled }),
      () => close(enabled ? 'tmBudgetGranted' : 'tmBudgetRevoked'),
    )
  }
  return (
    <Dialog title={t('tmBudgets')} close={dismiss} closeLabel={t('close')}>
      <div className="stack">
        {query.isError ? (
          <LoadProblem query={query} />
        ) : !budgets || query.isPlaceholderData ? (
          <p>{t('loading')}</p>
        ) : stale ? (
          <Notice alert title={t('tmStale')} />
        ) : !site ? (
          <p>{t('tmNoBudgetSite')}</p>
        ) : (
          <>
            <p>{t('tmBudgetHelp', { email: member.email })}</p>
            <Select
              label={t('sites')}
              value={site.workspaceId}
              disabled={command.busy}
              options={sites.map((s) => ({ value: s.workspaceId, label: s.domain }))}
              change={(id) => choose(id)}
            />
            {command.error !== undefined && <LoadProblem error={command.error} />}
            <div className="actions end">
              <Button disabled={command.busy} onClick={dismiss}>
                {t('cancel')}
              </Button>
              <Button variant="primary" disabled={command.busy} onClick={save}>
                {t(assigned.has(site.workspaceId) ? 'tmBudgetRevoke' : 'tmBudgetGrant')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}

function TeamPage(page: Props) {
  const { t, view, data } = page
  const { organization } = view
  const admin = canAdminister(organization)
  const alone = admin && organization.solo && !view.invitations.length
  const budgets = useBudgets(organization, admin && !alone && view.sites.length > 0)
  const delegated = new Set(budgets.data?.delegates.map((item) => item.userId))
  const own = view.members.find((entry) => entry.id === data.identity.subject)
  const [dialog, setDialog] = useState<TeamAction>()
  const [message, setMessage] = useState<Label>()
  function open(intent: TeamAction) {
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
            {admin && own && organization.role !== 'owner' && own.spending.mode !== 'unlimited' && (
              <MoreSpending head organization={organization} />
            )}
            {organization.role !== 'owner' && (
              <ToolButton icon="logout" label={t('tmLeave')} onClick={() => open({ action: 'leave' })} />
            )}
          </>
        }
        main={
          !alone &&
          scopes(view).length > 0 && (
            <Button
              icon="plus"
              variant={dialog ? 'plain' : 'primary'}
              onClick={() => open({ action: 'invite' })}
            >
              {t('tmInvite')}
            </Button>
          )
        }
      />
      {message && <Notice title={t(message)} icon="done" tone="teal" />}
      <AccessRequests page={page} done={close} />
      {alone ? (
        <Alone page={page} open={open} />
      ) : admin ? (
        <Lists page={page} open={open} delegated={delegated} />
      ) : (
        <OwnAccess page={page} open={open} />
      )}
      {dialog?.action === 'budget' ? (
        <BudgetAccess page={page} query={budgets} userId={dialog.userId} close={close} />
      ) : (
        dialog && <TeamDialog key={dialog.action} page={page} intent={dialog} close={close} />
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
