import { useQueryClient } from '@tanstack/react-query'
import type { CreatePackage } from '@crawlfoundry/contracts/evidence'
import type { z } from 'zod'
import {
  CreateTask,
  TaskCreated,
  TaskPageMatches,
  type FreeTaskInput,
} from '@crawlfoundry/contracts/task-work'
import { actionClient } from './action-client.ts'
import { read, write } from './api-response.ts'
import { usePage } from './context.ts'

// A task in the words of a person or of the view it starts from. The server answers with the
// open one when it exists already.
export function useFreeTask() {
  const { data, site } = usePage()
  const cache = useQueryClient()
  const { send } = actionClient(data.identity.session, site, undefined, () => Promise.resolve())
  const tasks = '/workspaces/' + site.workspaceId + '/tasks'
  const save = async (task: CreateTask) => {
    const body = CreateTask.parse(task)
    const created = await write(send(tasks, { method: 'POST', body }), TaskCreated)
    // The board read before does not know the task yet, and its page would not find it.
    await cache.invalidateQueries({ predicate: ({ queryKey }) => queryKey.includes('task-board') })
    return created
  }
  return {
    // Tasks belong to the Action Center. Without it nobody could open one.
    offered: site.canStart === true && site.modules?.includes('agents') === true,
    create: (task: z.input<typeof FreeTaskInput>) => save({ from: 'free', task }),
    finding: (finding: CreatePackage) => save({ from: 'finding', finding }),
    // One entry the server suggested. It knows what stands behind the reference.
    adopt: (ref: string) => save({ from: 'suggestion', ref }),
    // Up to three pages of the last audit whose address shares words with the text.
    suggest: async (text: string, signal: AbortSignal) => {
      const body = { text }
      const path = tasks + '/page-suggestions'
      return (await read(send(path, { method: 'POST', body, signal }), TaskPageMatches)).pages
    },
  }
}
