import type { ReactNode } from 'react'
import { Button, EmptyState } from '@crawlfoundry/ui'
import { api } from './api.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'

// An address that only exists for AI, such as a saved link. The way back is right here.
export function AiOff({ backdrop }: { backdrop: ReactNode }) {
  const { t, data } = usePage()
  const command = useCommand('ai-display')
  const show = () =>
    command.run(() => api.changeAccount(data.identity.session, { action: 'aiDisplay', visible: true }))
  return (
    <EmptyState
      state="start"
      backdrop={backdrop}
      title={t('acAiOff')}
      note={t('acAiOffNote')}
      action={
        <Button
          variant="primary"
          icon={command.pending ? 'loading' : 'eye'}
          disabled={command.pending}
          onClick={show}
        >
          {t('acAiBack')}
        </Button>
      }
      fine={command.problem}
    />
  )
}
