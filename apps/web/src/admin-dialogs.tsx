import { useRef, useState, type ReactNode } from 'react'
import { Permission, type Spending } from '@crawlfoundry/contracts/organization'
import {
  OperatorCredit,
  OperatorInvite,
  operatorCreditMaximumCents,
  OperatorUserChange,
  type OperatorOrganizations,
  type OperatorUser,
} from '@crawlfoundry/contracts/operator-users'
import { Button, Dialog, Field, Select } from '@crawlfoundry/ui'
import { useOrganizations, usePeopleActions, useSearch } from './admin-people.ts'
import { Row } from './admin-parts.tsx'
import { errorLabel, RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'

export type Team = Pick<OperatorOrganizations['organizations'][number], 'id' | 'name' | 'availableCents'>

function cents(value: string) {
  const amount = value.trim().replace(',', '.')
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount)) return 0
  const [whole = '0', fraction = ''] = amount.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}
const uncertain = (error: unknown) =>
  error instanceof RequestError && ['network', 'proxy', 'unavailable'].includes(error.code)

// One form for every intervention: it runs once at a time, stays open when it
// fails and says what happened.
export function Form({
  title,
  label,
  ready,
  close,
  run,
  failure,
  done,
  children,
}: {
  title: string
  label: string
  ready: boolean
  close: () => void
  run: () => Promise<unknown>
  failure?: (error: unknown) => Label | undefined
  // What the closed dialog would hide, such as a sent mail.
  done?: string
  children: ReactNode
}) {
  const { t } = useSessionPage()
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [finished, setFinished] = useState(false)
  const [error, setError] = useState<Label>()
  const submit = () => {
    if (running.current || !ready) return
    running.current = true
    setBusy(true)
    setError(undefined)
    run()
      .then(() => (done ? setFinished(true) : close()))
      .catch((e: unknown) => setError(failure?.(e) ?? errorLabel(e)))
      .finally(() => {
        running.current = false
        setBusy(false)
      })
  }
  return (
    <Dialog
      title={title}
      close={() => {
        if (!running.current) close()
      }}
      closeLabel={t('close')}
      settled={finished}
    >
      {finished ? (
        <div className="stack">
          <p role="status">{done}</p>
          <div className="actions end">
            <Button variant="primary" onClick={close}>
              {t('gotIt')}
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <fieldset className="stack ad-form" disabled={busy}>
            {children}
          </fieldset>
          {error && (
            <p role="alert" className="feature-error">
              {t(error)}
            </p>
          )}
          <div className="actions end">
            <Button disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !ready}>
              {label}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  )
}

export function CreditDialog({ team, close }: { team: Team; close: () => void }) {
  const { t, locale } = useSessionPage()
  const { credit } = usePeopleActions()
  // Sending the same request again after a lost answer books nothing twice.
  const [requestId] = useState(() => crypto.randomUUID())
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const given = cents(amount)
  const input = OperatorCredit.safeParse({ requestId, cents: given, reason })
  const maximum = euro(operatorCreditMaximumCents, locale)
  const fits = given > 0 && given <= operatorCreditMaximumCents
  return (
    <Form
      title={t('adCreditTo', { name: team.name })}
      label={fits ? t('adCreditGive', { amount: euro(given, locale) }) : t('adCredit')}
      ready={input.success}
      close={close}
      run={() => (input.success ? credit(team.id, input.data) : Promise.resolve())}
      failure={(e) => {
        if (uncertain(e)) return 'adCreditUnclear'
        if (e instanceof RequestError && e.code === 'conflict') return 'adCreditConflict'
        return undefined
      }}
    >
      <Field
        type="text"
        label={t('adAmount', { limit: maximum })}
        value={amount}
        change={setAmount}
        maxLength={10}
        autoComplete="off"
      />
      {given > operatorCreditMaximumCents && (
        <p role="alert" className="feature-error">
          {t('adAmountHigh', { limit: maximum })}
        </p>
      )}
      <Field
        type="text"
        label={t('adReason')}
        value={reason}
        change={setReason}
        maxLength={500}
        autoComplete="off"
      />
      <ul className="ad-rows ad-framed">
        <Row top={t('adBalanceNow')}>{euro(team.availableCents, locale)}</Row>
        <Row top={t('adBalanceThen')}>
          <strong>{fits ? euro(team.availableCents + given, locale) : '–'}</strong>
        </Row>
      </ul>
      <p className="sub">{t('adCreditText')}</p>
    </Form>
  )
}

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

export function InviteDialog({ close }: { close: () => void }) {
  const { t } = useSessionPage()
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
    email: email.trim().toLowerCase(),
    permission: permission(access),
    spending: !spends
      ? { mode: 'none' }
      : mode === 'limited'
        ? { mode, maximumCents: cents(limit) }
        : { mode },
  })
  const [, help] = accesses[access]
  return (
    <Form
      title={t('adInvite')}
      label={t('adInviteSend')}
      ready={input.success}
      close={close}
      run={() => (input.success ? invite(input.data) : Promise.resolve())}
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
      <p className="sub">{t('adInviteText')}</p>
    </Form>
  )
}
