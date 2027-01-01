import { amountOf } from './order-money-data.ts'
import { useState } from 'react'
import { Permission, type Spending } from '@crawlfoundry/contracts/organization'
import {
  OperatorInvite,
  OperatorUserChange,
  type OperatorUser,
} from '@crawlfoundry/contracts/operator-users'
import { Button, Field, Select } from '@crawlfoundry/ui'
import type { Team } from './admin-gift.tsx'
import { useOrganizations, usePeopleActions, useSearch } from './admin-people.ts'
import { Row } from './admin-parts.tsx'
import { errorLabel, RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import { InviteLink } from './team-dialog.tsx'
import { Form } from './form-dialog.tsx'
import type { Label } from './messages.ts'

function cents(value: string) {
  return /^\d{1,7}(?:[.,]|$)/.test(value.trim()) ? (amountOf(value) ?? 0) : 0
}
const uncertain = (error: unknown) =>
  error instanceof RequestError && ['network', 'proxy', 'unavailable'].includes(error.code)

export type PersonAction = OperatorUserChange['action']
const personTexts = {
  block: ['adBlockTitle', 'adBlockText', 'adBlock'],
  unblock: ['adUnblockTitle', 'adUnblockText', 'adUnblock'],
  endSessions: ['adEndTitle', 'adEndText', 'adEnd'],
  resetPassword: ['adResetTitle', 'adResetText', 'adResetSend'],
  resetFactor: ['adFactorTitle', 'adFactorText', 'adFactorReset'],
  delete: ['adDeleteTitle', 'adDeleteText', 'adDelete'],
} as const satisfies Record<PersonAction, readonly [Label, Label, Label]>

export function PersonDialog({
  user,
  action,
  close,
  deleted,
}: {
  user: OperatorUser
  action: PersonAction
  close: () => void
  deleted: () => void
}) {
  const { t } = useSessionPage()
  const { change } = usePeopleActions()
  const [reason, setReason] = useState('')
  const [email, setEmail] = useState('')
  // The state the question was asked about. A later change ends in a conflict.
  const [revision] = useState(user.revision)
  const [title, text, label] = personTexts[action]
  const explained = action !== 'endSessions' && action !== 'resetPassword'
  const input = OperatorUserChange.safeParse({
    action,
    ...(explained ? { reason } : {}),
    ...(action === 'delete' ? { email } : {}),
  })
  const same = action !== 'delete' || email.trim().toLowerCase() === user.email.toLowerCase()
  return (
    <Form
      title={t(title, { name: user.name })}
      label={t(label)}
      ready={input.success && same}
      close={close}
      run={async () => {
        if (!input.success) return
        const result = await change(user.id, { revision, change: input.data })
        if (!result.user) deleted()
      }}
      failure={(e) => {
        if (!(e instanceof RequestError)) return undefined
        if (e.code === 'conflict') return 'adPersonConflict'
        return e.code === 'rate_limited' && action === 'resetPassword' ? 'adResetWait' : undefined
      }}
      {...(action === 'resetPassword' ? { done: t('adResetSent', { email: user.email }) } : {})}
    >
      <p>{t(action === 'endSessions' && user.operator ? 'adEndOwnText' : text)}</p>
      {explained && (
        <Field
          type="text"
          label={t('adReason')}
          value={reason}
          change={setReason}
          maxLength={500}
          autoComplete="off"
        />
      )}
      {action === 'delete' && (
        <Field
          type="email"
          label={t('adDeleteConfirm', { email: user.email })}
          value={email}
          change={setEmail}
          autoComplete="off"
        />
      )}
    </Form>
  )
}

// The operator knows no client and no website of an organization. Its owner can
// narrow the access afterwards.
const accesses = {
  read: ['tmRead', 'tmReadHelp'],
  edit: ['tmEdit', 'tmEditHelp'],
  manage: ['tmManage', 'tmManageHelp'],
  admin: ['tmAdmin', 'tmAdminHelp'],
  none: ['tmNone', 'tmNoneHelp'],
} as const satisfies Record<string, readonly [Label, Label]>
type Access = keyof typeof accesses
const permission = (access: Access): Permission =>
  Permission.parse({
    role: access === 'admin' ? 'admin' : 'member',
    level: access === 'admin' ? 'manage' : access === 'none' ? 'read' : access,
    scope: access === 'none' ? 'none' : 'all',
    billing: access === 'admin' || access === 'none',
    targets: [],
  })
const spendings = {
  none: 'adSpendNone',
  limited: 'adSpendLimited',
  unlimited: 'adSpendUnlimited',
} as const satisfies Record<Spending['mode'], Label>

function TeamChoice({ team, choose }: { team: Team | undefined; choose: (team?: Team) => void }) {
  const { t } = useSessionPage()
  const search = useSearch(['name'])
  const query = useOrganizations(search.input)
  const found = query.data?.organizations.slice(0, 5) ?? []
  if (team)
    return (
      <ul className="ad-rows ad-framed">
        <Row top={team.name}>
          <Button onClick={() => choose()}>{t('adChange')}</Button>
        </Row>
      </ul>
    )
  return (
    <div className="stack compact">
      <Field label={t('adSearchOrgs')} value={search.text} change={search.setText} maxLength={120} />
      {query.isError ? (
        <p role="alert" className="feature-error">
          {t(errorLabel(query.error))}
        </p>
      ) : query.data && !found.length ? (
        <p className="sub">{t('adNoOrgs')}</p>
      ) : (
        <ul className="ad-rows ad-framed">
          {found.map((item) => (
            <Row key={item.id} top={item.name} sub={item.owner}>
              <Button aria-label={t('adChoose') + ': ' + item.name} onClick={() => choose(item)}>
                {t('adChoose')}
              </Button>
            </Row>
          ))}
        </ul>
      )}
    </div>
  )
}

export function InviteDialog({ close, copy }: { close: () => void; copy: boolean }) {
  const page = useSessionPage()
  const { t } = page
  const [link, setLink] = useState<{ token: string; expiresAt: number }>()
  const { invite } = usePeopleActions()
  const [chosen, setChosen] = useState<Team>()
  const [email, setEmail] = useState('')
  const [access, setAccess] = useState<Access>('edit')
  const [mode, setMode] = useState<Spending['mode']>('none')
  const [limit, setLimit] = useState('')
  // Reading and billing alone never start a paid request.
  const spends = access !== 'read' && access !== 'none'
  const input = OperatorInvite.safeParse({
    organizationId: chosen?.id,
    ...(copy && { copy: true }),
    email: email.trim().toLowerCase(),
    permission: permission(access),
    spending: !spends
      ? { mode: 'none' }
      : mode === 'limited'
        ? { mode, maximumCents: cents(limit) }
        : { mode },
  })
  const [, help] = accesses[access]
  if (link) return <InviteLink page={page} link={link} email={email.trim()} close={close} />
  return (
    <Form
      title={t('adInvite')}
      label={t(copy ? 'tmIssueLink' : 'adInviteSend')}
      ready={input.success}
      close={close}
      run={async () => {
        if (!input.success) return
        const { token, expiresAt } = await invite(input.data)
        if (token) setLink({ token, expiresAt })
      }}
      failure={(e) => {
        if (uncertain(e)) return 'adInviteUnclear'
        if (!(e instanceof RequestError)) return undefined
        if (e.code === 'duplicate' || e.code === 'conflict') return 'adInviteTwice'
        return e.code === 'limit_reached' ? 'tmLimit' : undefined
      }}
      done={t('adInviteSent', { email: email.trim() })}
    >
      <TeamChoice team={chosen} choose={setChosen} />
      <Field type="email" label={t('email')} value={email} change={setEmail} autoComplete="off" />
      <div className="field">
        <span>{t('adAccess')}</span>
        <Select
          label={t('adAccess')}
          value={access}
          options={(Object.keys(accesses) as Access[]).map((value) => ({
            value,
            label: t(accesses[value][0]),
          }))}
          change={setAccess}
        />
        <span className="sub">{t(help)}</span>
      </div>
      {spends && (
        <div className="field">
          <span>{t('adSpending')}</span>
          <Select
            label={t('adSpending')}
            value={mode}
            options={(Object.keys(spendings) as Spending['mode'][]).map((value) => ({
              value,
              label: t(spendings[value]),
            }))}
            change={setMode}
          />
        </div>
      )}
      {spends && mode === 'limited' && (
        <Field
          type="text"
          label={t('adSpendAmount')}
          value={limit}
          change={setLimit}
          maxLength={10}
          autoComplete="off"
        />
      )}
      <p className="sub">{t(copy ? 'tmLinkOnly' : 'adInviteText')}</p>
    </Form>
  )
}
