import { useQueryClient } from '@tanstack/react-query'
import { MailResult, type MailSettings } from '@crawlfoundry/contracts/mail'
import { read } from './api.ts'
import { useWords } from './context.ts'
import { Form } from './form-dialog.tsx'
import { mailApi, mailIssues, useMailAccess } from './mail-store.ts'
import { Refusal, refused } from './payment-board.ts'

export function RemoveMailServer({
  mail,
  close,
  removed,
}: {
  mail: MailSettings
  close: () => void
  removed?: () => void
}) {
  const { t } = useWords()
  const { headers, stored } = useMailAccess()
  const queries = useQueryClient()
  return (
    <Form
      title={t('gdRemoveTitle', { name: t('maServer') })}
      label={t('gdRemove')}
      ready
      close={close}
      run={async () => {
        const json = { version: mail.version, confirmed: true as const }
        const result = await read(mailApi.remove.$post({ json }, { headers }), MailResult)
        if (!result.ok) throw new Refusal(mailIssues[result.issue])
        // The steps of the setup start over with the next server.
        queries.removeQueries({ queryKey: ['operator-mail-setup'] })
        stored(result.settings)
        removed?.()
      }}
      failure={refused}
    >
      <p className="sub">{t(mail.connect ? 'mailConnectRemove' : 'mailRemoveConfirm')}</p>
    </Form>
  )
}
