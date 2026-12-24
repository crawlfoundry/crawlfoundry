import { useState } from 'react'
import { Button, Check, Dialog, Field } from '@crawlfoundry/ui'
import { GoogleChange, type GoogleProvider } from '@crawlfoundry/contracts/google'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import type { GoogleAccount } from './google-match.ts'

// Name and sharing are settings of a stored account, never a step before sign-in.
export function AccountEditor({
  provider,
  account,
  close,
}: {
  provider: GoogleProvider
  account: GoogleAccount
  close: () => void
}) {
  const { t, site, client } = usePage()
  const { run, pending, problem } = useCommand()
  const [label, rename] = useState(account.label)
  const [shared, share] = useState(account.shared)
  const input = GoogleChange.safeParse({ provider, account: account.id, label, shared })
  return (
    <Dialog
      title={t('gcEdit')}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (input.success) run(() => client.googleChange(input.data), close)
        }}
      >
        <Field
          type="text"
          label={t('gcName')}
          value={label}
          change={rename}
          maxLength={100}
          disabled={pending}
          autoComplete="off"
        />
        <div className="stack compact">
          <Check
            label={t('gcShare', { name: site.organization })}
            checked={shared}
            change={share}
            disabled={pending}
          />
          <p className="sub">{t(shared ? 'gcSharing' : 'gcUnshared')}</p>
        </div>
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={pending ? 'loading' : 'check'}
            disabled={pending || !input.success}
          >
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
