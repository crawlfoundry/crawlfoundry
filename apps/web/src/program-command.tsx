import { useQueryClient } from '@tanstack/react-query'
import { Notice } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import type { Translate } from './messages.ts'

// Somebody changed a website, a client, the payer or this connection while it stood here. The
// server refused, and the page shows everything as it is now.
export const isChanged = (error: unknown) => error instanceof RequestError && error.code === 'conflict'
export const Changed = ({ t }: { t: Translate }) => (
  <Notice alert icon="refresh" tone="amber" title={t('vaChanged')} description={t('vaChangedText')} />
)

// A command about connections. List, page and budget show the change at once, also after a
// command that stopped halfway.
export function useProgramCommand(scope: string) {
  const { t } = useSessionPage()
  const cache = useQueryClient()
  const command = useCommand(scope)
  return {
    ...command,
    problem: isChanged(command.error) ? <Changed t={t} /> : command.problem,
    run: <T,>(send: () => Promise<T>, finished?: (value: T) => void) => {
      const refresh = () => {
        cache.invalidateQueries({ queryKey: ['programs'] }).catch(() => undefined)
      }
      command.run(
        () =>
          send().catch((error: unknown) => {
            refresh()
            throw error
          }),
        // First the caller, who may leave the page of a connection that just ended.
        (value) => {
          finished?.(value)
          refresh()
        },
      )
    },
  }
}
