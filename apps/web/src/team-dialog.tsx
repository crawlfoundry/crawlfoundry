import { useRef, useState } from 'react'
import {
  OrganizationChange,
  type Member,
  type Permission,
  type OrganizationResult,
  type TeamView,
} from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Field, Loading } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { displayDate } from './context.ts'
import { useExpired } from './evidence.tsx'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import {
  assignable,
  forScope,
  memberPermission,
  samePermission,
  scopes,
  transferable,
} from './team-access.ts'
import { Permissions, Role, area } from './team-permissions.tsx'

export type Intent =
  | { action: 'invite' | 'leave' }
  | { action: 'renew' | 'revoke'; invitation: TeamView['invitations'][number] }
  | { action: 'permissions' | 'remove' | 'transferOwner'; member: Member }
type Page = OrganizationPage<TeamView>
type Link = NonNullable<OrganizationResult['invitation']>

function command(intent: Intent, email: string, permission: Permission): OrganizationChange {
  const { action } = intent
  switch (action) {
    case 'invite':
      return { action, email, permission }
    case 'permissions':
      return { action, userId: intent.member.id, permission }
    case 'renew':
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
  remove: 'tmRemoveHint',
  leave: 'tmLeaveHint',
} as const
const success = {
  permissions: 'tmSaved',
  remove: 'tmRemoved',
  transferOwner: 'tmTransferred',
  revoke: 'tmRevoked',
  leave: 'tmLeft',
} as const

function InviteLink({
  page,
  link,
  email,
  close,
}: {
  page: Page
  link: Link
  email: string
  close: () => void
}) {
  const { t, locale } = page
  const [copy, setCopy] = useState<Label>('tmCopy')
  const text = useRef<HTMLElement>(null)
  const expired = useExpired(link.expiresAt)
  const url = new URL(location.pathname + '#/einladung?invite=' + link.token, location.origin).href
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

type Props = {
  page: Page
  intent: Intent
  open: (intent: Intent) => void
  close: (message?: Label) => void
}

export function TeamDialog({ page, intent, open, close }: Props) {
  const { view, t, feed, generation, data } = page
  const { organization } = view
  const { action } = intent
  const [revision] = useState(organization.revision)
  const [permission, setPermission] = useState(() =>
    intent.action === 'permissions'
      ? memberPermission(intent.member)
      : forScope(scopes(view)[0] ?? 'site'),
  )
  const [address, setAddress] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [failure, setFailure] = useState<Label>()
  const [link, setLink] = useState<Link>()
  const [busy, setBusy] = useState(false)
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
  const editing = action === 'invite' || action === 'permissions'
  const title =
    action === 'invite' ? t('tmInvite') : action === 'permissions' ? t('tmAccess') : t(buttons[action])
  const confirm = action === 'leave' ? organization.name : action === 'transferOwner' ? email : undefined
  const changed =
    intent.action !== 'permissions' || !samePermission(memberPermission(intent.member), permission)
  const candidate = OrganizationChange.safeParse(command(intent, email, permission))
  const stale = revision !== organization.revision
  const valid =
    changed &&
    candidate.success &&
    !stale &&
    (!editing || assignable(view, permission)) &&
    (confirm === undefined || confirmation === confirm)

  function submit() {
    if (submitting.current || !valid || !candidate.success) return
    submitting.current = true
    setBusy(true)
    setFailure(undefined)
    page
      .change(candidate.data)
      .then((result) => {
        if (
          feed.getSnapshot().generation !== generation ||
          result.organizationId !== organization.organizationId
        )
          return
        if (action === 'invite' || action === 'renew') {
          if (result.invitation) setLink(result.invitation)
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
        else setFailure(uncertain ? 'tmUnclear' : errorLabel(error))
      })
      .finally(() => {
        submitting.current = false
        setBusy(false)
      })
  }

  return (
    <Dialog title={title} close={dismiss} closeLabel={t('close')}>
      {stale ? (
        busy ? (
          <Loading label={t('loading')} />
        ) : (
          <p role="alert">{t('tmStale')}</p>
        )
      ) : (
        <form
          className="tm-dialog stack"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <div className="tm-scroll">
            <fieldset className="stack" disabled={busy}>
              <strong>{organization.name}</strong>
              {action === 'invite' && <p className="sub">{t('tmInviteHint')}</p>}
              {editing ? (
                <>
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
                    <p>{email}</p>
                  )}
                  <Permissions value={permission} update={setPermission} t={t} view={view} />
                  {action === 'permissions' && changed && <p className="sub">{t('tmChangeHint')}</p>}
                </>
              ) : (
                <>
                  <p>{t(hints[action], { email, org: organization.name })}</p>
                  {intent.action === 'renew' && (
                    <div className="stack compact">
                      <Role access={intent.invitation.permission} t={t} />
                      <span>{area(view, intent.invitation.permission, t, true)}</span>
                    </div>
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
              )}
              {intent.action === 'permissions' && (
                <div className="tm-admin stack compact">
                  {transferable(view, data.identity.subject, intent.member) ? (
                    <Button onClick={() => open({ action: 'transferOwner', member: intent.member })}>
                      {t('tmTransfer')}
                    </Button>
                  ) : (
                    organization.role === 'owner' && <p className="sub">{t('tmTransferRule')}</p>
                  )}
                  <Button
                    className="tm-remove"
                    icon="trash"
                    onClick={() => open({ action: 'remove', member: intent.member })}
                  >
                    {t('tmRemove')}
                  </Button>
                </div>
              )}
            </fieldset>
          </div>
          {failure && (
            <p className="tm-failure" role="alert">
              {t(failure)}
            </p>
          )}
          <div className="actions end">
            <Button disabled={busy} onClick={dismiss}>
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!valid || busy}
              className={editing || action === 'renew' ? '' : 'tm-destructive'}
              icon={busy ? 'loading' : undefined}
            >
              {t(buttons[action])}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
