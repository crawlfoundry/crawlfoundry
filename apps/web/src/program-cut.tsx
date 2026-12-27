import { Button, Dialog, Icon } from '@crawlfoundry/ui'
import type { Connection } from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { announce } from './closure-api.ts'
import { useSessionPage } from './context.ts'
import { usePrograms } from './program-api.ts'
import { useProgramCommand } from './program-command.tsx'

// Ends a connection. last: its last website was just switched off, and without one it is over.
export function CutDialog({
  organization,
  connection,
  last = false,
  close,
  leave = close,
}: {
  organization: Organization
  connection: Connection
  last?: boolean
  close: () => void
  leave?: () => void
}) {
  const { t } = useSessionPage()
  const { api } = usePrograms(organization)
  const command = useProgramCommand('program-cut')
  const program = connection.label
  const key = !connection.client
  return (
    <Dialog
      title={t(key ? 'vaRevokeTitle' : 'vaCutTitle', { program })}
      close={close}
      closeLabel={t('close')}
      dismissible
    >
      <div className="stack compact va-window">
        <p>{t(last ? 'vaCutLast' : 'vaCutText', { program })}</p>
        <ul className="va-may">
          {(['vaCutKeeps', 'vaCutRunning', 'vaCutWaiting'] as const).map((text) => (
            <li key={text}>
              <Icon name="check" />
              <span>{t(text, { program })}</span>
            </li>
          ))}
        </ul>
        {command.problem}
        <div className="actions end">
          <Button disabled={command.pending} onClick={close}>
            {t('vaKeep')}
          </Button>
          <Button
            className="closure-danger"
            variant="primary"
            icon={command.pending ? 'loading' : undefined}
            disabled={command.pending}
            onClick={() =>
              command.run(
                () => api.end(connection.id),
                () => {
                  announce({ text: t(key ? 'vaRevokeDone' : 'vaCutDone', { program }) })
                  leave()
                },
              )
            }
          >
            {t(key ? 'vaRevoke' : 'vaCut')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
