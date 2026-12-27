import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Connection, ConnectionList } from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { RequestError } from './api.ts'
import { announce } from './closure-api.ts'
import { useSessionPage } from './context.ts'
import { usePrograms } from './program-api.ts'
import { useProgramCommand } from './program-command.tsx'
import { moveTo, reachLine, reachOf, sameReach, type Client, type Reach } from './program-reach.ts'

// Another reach applies at once and can be taken back. stop: this change needs a window
// first, because it would end the connection or because the connection cannot reach so far.
export function useReachChange(
  organization: Organization,
  tree: readonly Client[],
  stop: (connection: Connection, why: 'end' | 'again') => void,
) {
  const { t, locale } = useSessionPage()
  const { api, key } = usePrograms(organization)
  const cache = useQueryClient()
  const command = useProgramCommand('program-reach')
  // The switch stands at its new place while the answer is on its way.
  const [moving, move] = useState<{ id: string; reach: Reach }>()
  async function send(connection: Connection, next: Reach) {
    const step = moveTo(connection, next, tree)
    if (step.kind !== 'change') throw new RequestError('conflict')
    if (step.replaces) {
      // It writes every rule again. What somebody else changed meanwhile must not get lost.
      const { connections } = await api.list(new AbortController().signal)
      const now = connections.find(({ id }) => id === connection.id)
      if (!now || !sameReach(reachOf(now, tree), reachOf(connection, tree)))
        throw new RequestError('conflict')
    }
    const saved = await api.change(connection.id, step.change)
    cache.setQueryData<ConnectionList>(
      [...key, 'list'],
      (list) =>
        list && { ...list, connections: list.connections.map((c) => (c.id === saved.id ? saved : c)) },
    )
    return saved
  }
  const line = (connection: Connection, reach: Reach) =>
    t('vaReachNow', { program: connection.label, reach: reachLine(reach, tree, { t, locale }) })
  function change(connection: Connection, next: Reach, finished?: () => void) {
    const before = reachOf(connection, tree)
    if (sameReach(before, next)) return finished?.()
    const step = moveTo(connection, next, tree)
    if (step.kind !== 'change') return stop(connection, step.kind)
    move({ id: connection.id, reach: next })
    command.run(
      () => send(connection, next).finally(() => move(undefined)),
      (saved) => {
        finished?.()
        announce({
          text: line(saved, next),
          act: {
            text: t('arcUndo'),
            run: async () => {
              const back = await send(saved, before)
              cache.invalidateQueries({ queryKey: ['programs'] }).catch(() => undefined)
              announce({ text: line(back, before) })
            },
          },
        })
      },
    )
  }
  return {
    change,
    pending: command.pending,
    problem: command.problem,
    // Where a connection works, with a change that is just on its way.
    reach: (connection: Connection) =>
      moving?.id === connection.id ? moving.reach : reachOf(connection, tree),
  }
}
