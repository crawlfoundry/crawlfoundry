import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  OrganizationChange,
  type Member,
  type Permission,
  type OrganizationResult,
  type Spending,
  type TeamView,
} from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Field, Icon, StepDialog, type DialogStep } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { orgApi } from './organization-api.ts'
import { displayDate } from './context.ts'
import { invitationUrl } from './paths.ts'
import { useExpired } from './evidence.tsx'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { assignable, forScope, memberPermission, samePermission, scopes } from './team-access.ts'
import { AccessField, AreaFields, choosesArea, Rights, area, roleLabel } from './team-permissions.tsx'
import { useAllowance } from './team-spending.tsx'
import { useNarrow } from './window-frame.tsx'

export type Intent =
  | { action: 'invite'; email?: string }
  | { action: 'leave' }
  | { action: 'renew' | 'revoke'; invitation: TeamView['invitations'][number] }
  | { action: 'permissions'; member: Member }
  | { action: 'remove' | 'transferOwner'; member: Member }
type Page = OrganizationPage<TeamView>
type Link = NonNullable<OrganizationResult['invitation']>

function command(
  intent: Intent,
  email: string,
  permission: Permission,
  spending: Spending | undefined,
  mail: boolean,
): OrganizationChange {
  const { action } = intent
  switch (action) {
    case 'invite':
      return {
        action,
        email,
        permission,
        ...(spending ? { spending } : {}),
        ...(mail ? { mail } : {}),
      }
    case 'permissions':
      return { action, userId: intent.member.id, permission }
    case 'renew':
      return {
        action,
        invitationId: intent.invitation.id,
        ...(mail ? { mail } : {}),
      }
    case 'revoke':
      return { action, invitationId: intent.invitation.id }
    case 'remove':
      return { action, userId: intent.member.id }
    case 'transferOwner':
      return { action, userId: intent.member.id, confirmed: true }
    case 'leave':
      return { action }
  }
}
const buttons = {
  invite: 'tmCreate',
  permissions: 'save',
  remove: 'tmRemove',
  transferOwner: 'tmTransfer',
  leave: 'tmLeave',
  renew: 'tmRenew',
  revoke: 'tmRevoke',
} as const
const hints = {
  renew: 'tmRenewHint',
  revoke: 'tmRevokeHint',
  transferOwner: 'tmTransferHint',
  remove: 'tmRemoveKeeps',
  leave: 'tmLeaveHint',
} as const
const success = {
  permissions: 'tmSaved',
  remove: 'tmRemoved',
  transferOwner: 'tmTransferred',
  revoke: 'tmRevoked',
  leave: 'tmLeft',
} as const

function titleOf(intent: Intent, t: Page['t']) {
  if (intent.action === 'invite') return t('tmInvite')
  if (intent.action === 'permissions') return t('tmAccess')
  if (intent.action === 'remove') return t('tmRemoveFor', { name: intent.member.name })
  return t(buttons[intent.action])
}

export function InviteLink({
  page,
  link,
  email,
  close,
}: {
  page: Pick<Page, 't' | 'locale'>
  link: Link
  email: string
  close: () => void
}) {
  const { t, locale } = page
  const [copy, setCopy] = useState<Label>('tmCopy')
  const text = useRef<HTMLElement>(null)
  const expired = useExpired(link.expiresAt)
  const url = invitationUrl(link.token)
  const copyLink = async () => {
    await navigator.clipboard.writeText(url)
    setCopy('copied')
  }
  return (
    <Dialog title={t('tmIssued', { email })} close={close} closeLabel={t('close')}>
      <div className="stack tm-dialog">
        {expired ? (
          <p role="alert">{t('tmExpired')}</p>
        ) : (
          <>
            <p>{t('tmShare')}</p>
            <div className="stack compact">
              <strong>{t('tmLink')}</strong>
              <code ref={text} className="tm-link" dir="ltr">
                {url}
              </code>
              <span className="sub">
                {t('validUntil')} · {displayDate(link.expiresAt, locale)}
              </span>
            </div>
            {copy === 'tmManual' && <p role="alert">{t(copy)}</p>}
          </>
        )}
        <div className="actions end">
          <Button onClick={close}>{t('gotIt')}</Button>
          {!expired && (
            <Button
              variant="primary"
              icon={copy === 'copied' ? 'check' : 'copy'}
              onClick={() => {
                copyLink().catch(() => {
                  if (text.current) window.getSelection()?.selectAllChildren(text.current)
                  setCopy('tmManual')
                })
              }}
            >
              {t(copy === 'copied' ? 'copied' : 'tmCopy')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

// What happens to the person, the invitation or the organization, before the last click.
function Consequence({
  page,
  intent,
  email,
  mailing,
  confirm,
  confirmation,
  setConfirmation,
}: {
  page: Page
  intent: Exclude<Intent, { action: 'invite' } | { action: 'permissions' }>
  email: string
  mailing: boolean
  confirm: string | undefined
  confirmation: string
  setConfirmation: (value: string) => void
}) {
  const { t, view } = page
  const org = view.organization.name
  const { action } = intent
  return (
    <>
      {action === 'remove' && (
        <>
          <strong>{t('tmRemoveEnds')}</strong>
          <ul className="tm-ends">
            {(['tmEndsAccess', 'tmEndsLinks', 'tmEndsSpending'] as const).map((item) => (
              <li key={item}>
                <Icon name="close" />
                {t(item, { org })}
              </li>
            ))}
          </ul>
        </>
      )}
      <p>{t(action === 'renew' && mailing ? 'tmResendHint' : hints[action], { email, org })}</p>
      {intent.action === 'renew' && (
        <p className="tm-who">
          <strong>{roleLabel(intent.invitation.permission, t)}</strong>
          <span className="sub">{area(view, intent.invitation.permission, t, true)}</span>
        </p>
      )}
      {confirm !== undefined && (
        <Field
          type="text"
          label={t('tmConfirm', { value: confirm })}
          autoComplete="off"
          value={confirmation}
          change={setConfirmation}
        />
      )}
    </>
  )
}

function sendByMail(view: TeamView, intent: Intent) {
  // With a mail server the invitation goes out directly. The link alone stays possible.
  return (
    view.mail &&
    (intent.action === 'invite' ||
      (intent.action === 'renew' && intent.invitation.delivery !== 'failed'))
  )
}

type Props = {
  page: Page
  intent: Intent
  close: (message?: Label) => void
}

export function TeamDialog({ page, intent, close }: Props) {
  const { view, t, feed, generation, data } = page
  const { organization } = view
  const { action } = intent
  const queries = useQueryClient()
  const [revision] = useState(organization.revision)
  const [permission, setPermission] = useState(() =>
    intent.action === 'permissions'
      ? memberPermission(intent.member)
      : forScope(scopes(view)[0] ?? 'site'),
  )
  const allowed = useAllowance(
    page,
    permission,
    intent.action === 'permissions' ? intent.member : undefined,
  )
  const { spending } = allowed
  const fields = useRef<HTMLDivElement>(null)
  const narrow = useNarrow(fields, 480)
  const [address, setAddress] = useState(intent.action === 'invite' ? (intent.email ?? '') : '')
  const [confirmation, setConfirmation] = useState('')
  const [failure, setFailure] = useState<Label>()
  const [link, setLink] = useState<Link>()
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState(0)
  const submitting = useRef(false)
  const email =
    'member' in intent
      ? intent.member.email
      : 'invitation' in intent
        ? intent.invitation.email
        : address.trim().toLowerCase()
  const dismiss = () => {
    if (!submitting.current) close()
  }
  if (link) return <InviteLink page={page} link={link} email={email} close={dismiss} />
  const editing = intent.action === 'invite' || intent.action === 'permissions'
  const mailing = sendByMail(view, intent)
  const confirm = action === 'leave' ? organization.name : action === 'transferOwner' ? email : undefined
  const accessChanged =
    intent.action !== 'permissions' || !samePermission(memberPermission(intent.member), permission)
  const changed = accessChanged || allowed.changed
  const candidate = OrganizationChange.safeParse(
    command(intent, email, permission, spending ?? undefined, false),
  )
  const stale = revision !== organization.revision
  const valid =
    changed &&
    candidate.success &&
    spending !== null &&
    !stale &&
    (!editing || !accessChanged || assignable(view, permission)) &&
    (confirm === undefined || confirmation === confirm)

  // Access and allowance are two changes. The second one needs the state after
  // the first, or it would be refused as outdated.
  async function send(change: OrganizationChange) {
    if (intent.action !== 'permissions' || !allowed.changed || !spending) return page.change(change)
    const allow = { action: 'spending' as const, userId: intent.member.id, spending }
    if (!accessChanged) return page.change(allow)
    const api = orgApi(data.identity.session, organization)
    try {
      await api.change(allow)
      const { organization: next } = await api.team(new AbortController().signal)
      return await orgApi(data.identity.session, next).change(change)
    } finally {
      // Shows the new state before the dialog closes, also when only the first
      // change worked.
      feed.refresh()
      await queries.invalidateQueries({
        queryKey: ['directory', generation, organization.organizationId],
      })
    }
  }

  function submit(mail: boolean) {
    if (submitting.current || !valid || !candidate.success) return
    submitting.current = true
    setBusy(true)
    setFailure(undefined)
    send(mail ? command(intent, email, permission, spending ?? undefined, true) : candidate.data)
      .then((result) => {
        if (
          feed.getSnapshot().generation !== generation ||
          result.organizationId !== organization.organizationId
        )
          return
        if (action === 'invite' || action === 'renew') {
          if (result.mailed) close('tmMailed')
          else if (result.invitation) setLink(result.invitation)
          else setFailure('tmUnclear')
        } else close(success[action])
      })
      .catch((error: unknown) => {
        if (feed.getSnapshot().generation !== generation) return
        const uncertain =
          (action === 'invite' || action === 'renew') &&
          error instanceof RequestError &&
          ['network', 'proxy', 'unavailable'].includes(error.code)
        if (error instanceof RequestError && error.code === 'conflict')
          setFailure(action === 'invite' ? 'tmConflict' : 'tmStale')
        else if (error instanceof RequestError && error.code === 'limit_reached') setFailure('tmLimit')
        else if (error instanceof RequestError && error.code === 'rate_limited') setFailure('tmMailWait')
        else setFailure(uncertain ? 'tmUnclear' : errorLabel(error))
      })
      .finally(() => {
        submitting.current = false
        setBusy(false)
      })
  }

  const problem = failure && (
    <p className="tm-failure" role="alert">
      {t(failure)}
    </p>
  )
  if (stale && !busy)
    return (
      <Dialog title={titleOf(intent, t)} close={dismiss} closeLabel={t('close')}>
        <p role="alert">{t('tmStale')}</p>
      </Dialog>
    )
  const linkOnly = !view.mail && (action === 'invite' || action === 'renew') && (
    <p className="sub">{t('tmLinkOnly')}</p>
  )
  const hint = action === 'permissions' && accessChanged && <p className="sub">{t('tmChangeHint')}</p>
  const asked = { value: permission, update: setPermission, t, view }
  const wheres = editing && choosesArea(permission)
  // On a phone the budget has a step of its own.
  const apart = narrow && !!allowed.field
  const editSteps = (): DialogStep[] => [
    {
      id: 'access',
      label: t('tmKind'),
      ready: (action !== 'invite' || address.trim() !== '') && (apart || spending !== null),
      content: (
        <>
          {linkOnly}
          <div className="tm-access" ref={fields}>
            <div className="stack">
              {action === 'invite' ? (
                <Field
                  label={t('email')}
                  type="email"
                  name="email"
                  autoComplete="off"
                  value={address}
                  change={setAddress}
                />
              ) : (
                <p className="tm-who">
                  <strong>
                    <bdi>{'member' in intent ? intent.member.name : email}</bdi>
                  </strong>
                  <span className="sub">
                    <bdi>{email}</bdi>
                  </span>
                </p>
              )}
              <AccessField {...asked} />
              {!apart && allowed.field}
              {!wheres && hint}
            </div>
            <Rights access={permission} t={t} />
          </div>
          {!wheres && !apart && problem}
        </>
      ),
    },
    ...(apart
      ? [
          {
            id: 'spending',
            label: t('buTitle'),
            ready: spending !== null,
            content: (
              <>
                {allowed.field}
                {!wheres && problem}
              </>
            ),
          },
        ]
      : []),
    ...(wheres
      ? [
          {
            id: 'where',
            label: t('sites'),
            content: (
              <>
                <AreaFields {...asked} />
                {hint}
                {problem}
              </>
            ),
          },
        ]
      : []),
  ]
  const steps = editing
    ? editSteps()
    : [
        {
          id: 'confirm',
          label: titleOf(intent, t),
          content: (
            <>
              {linkOnly}
              <Consequence
                page={page}
                intent={intent}
                email={email}
                mailing={mailing}
                confirm={confirm}
                confirmation={confirmation}
                setConfirmation={setConfirmation}
              />
              {problem}
            </>
          ),
        },
      ]
  return (
    <StepDialog
      title={titleOf(intent, t)}
      closeLabel={t('close')}
      close={dismiss}
      busy={busy}
      steps={steps}
      turned={setStep}
      other={
        mailing && step >= steps.length - 1
          ? { label: t('tmOnlyLink'), ready: valid, run: () => submit(false) }
          : undefined
      }
      finish={{
        label: t(mailing ? (action === 'renew' ? 'tmResend' : 'tmSend') : buttons[action]),
        ready: valid,
        className: editing || action === 'renew' ? undefined : 'tm-destructive',
        run: () => submit(mailing),
      }}
    />
  )
}
