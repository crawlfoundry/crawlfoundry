import { useState } from 'react'
import type { Connections, RemoveConnection } from '@crawlfoundry/contracts/connections'
import type { GoogleProvider } from '@crawlfoundry/contracts/google'
import { Button, Dialog } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { AccountEditor } from './google-account.tsx'
import { accountName, type GoogleAccount } from './google-match.ts'
import { sourceName } from './source-info.tsx'

// The Google accounts an organization signed in with. One window at a time: changing or
// removing an account takes its place and leads back to the list.
export function ConnectionAccounts({
  provider,
  accounts,
  owner,
  add,
  close,
}: {
  provider: GoogleProvider
  accounts: Connections[GoogleProvider]
  owner: boolean
  add: (() => void) | false
  close: () => void
}) {
  const { t, client, locale } = usePage()
  const [editing, edit] = useState<GoogleAccount>()
  const [removing, remove] = useState<GoogleAccount>()
  if (editing)
    return <AccountEditor provider={provider} account={editing} close={() => edit(undefined)} />
  if (removing)
    return (
      <RemovalDialog
        title={t('gcRemove')}
        label={removing.label}
        text={t('gcRemoveHint', { name: removing.label })}
        request={{ kind: 'account', provider, account: removing.id }}
        send={client.removeConnection}
        close={() => {
          remove(undefined)
        }}
      />
    )
  return (
    <Dialog title={sourceName(t, provider)} closeLabel={t('close')} close={close} settled>
      <div className="stack">
        <h3 className="sr">{t('vbAccounts')}</h3>
        <ul className="service-accounts">
          {accounts.map((account) => (
            <li key={account.id}>
              <span className="cell-label">
                <strong>{accountName(account, accounts, locale)}</strong>
                <span className="sub">
                  {t(account.shared ? 'gcShared' : 'gcPrivate')}
                  {account.inUse && ' · ' + t('gcBound')}
                </span>
              </span>
              <span className="actions">
                {account.own && (
                  <Button
                    icon="edit"
                    variant="ghost"
                    className="icon-only"
                    aria-label={t('gcEdit')}
                    title={t('gcEdit')}
                    onClick={() => edit(account)}
                  />
                )}
                {!account.inUse && (account.own || (account.shared && owner)) && (
                  <Button
                    icon="trash"
                    variant="ghost"
                    className="icon-only"
                    aria-label={t('gcRemove')}
                    title={t('gcRemove')}
                    onClick={() => remove(account)}
                  />
                )}
              </span>
            </li>
          ))}
        </ul>
        <p className="sub">{t('gcOrgHintShort')}</p>
        <div className="actions end">
          {add && (
            <Button icon="plus" onClick={add}>
              {t('gcCreate')}
            </Button>
          )}
          <Button variant="primary" onClick={close}>
            {t('vbDone')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export function RemovalDialog({
  title,
  label,
  text,
  hint,
  request,
  send,
  close,
}: {
  title: string
  label: string
  text: string
  hint?: string | undefined
  request: RemoveConnection
  send: (request: RemoveConnection) => Promise<unknown>
  close: () => void
}) {
  const { t } = usePage()
  const { run, pending, problem } = useCommand()
  return (
    <Dialog
      title={title}
      closeLabel={t('close')}
      settled
      close={() => {
        if (!pending) close()
      }}
    >
      <div className="stack">
        <strong className="url-path">{label}</strong>
        <p>{text}</p>
        {hint && <p>{hint}</p>}
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            disabled={pending}
            icon={pending ? 'loading' : 'trash'}
            onClick={() => run(() => send(request), close)}
          >
            {title}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
