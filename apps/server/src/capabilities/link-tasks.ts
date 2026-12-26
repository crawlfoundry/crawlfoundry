import {
  LinkGapTasksInput,
  LinkTasksOpened,
  LostLinkTasksInput,
  sample,
} from '@crawlfoundry/contracts/agent/backlinks'
import { sample as gaps } from '@crawlfoundry/contracts/agent/competitors'
import { addresses, Fault } from '@crawlfoundry/core'
import { linkGapTasks, lostLinkTasks, type LinkTask } from '@crawlfoundry/core/link-tasks'
import { daysOf } from './market.ts'
import { capability, type Call } from './registry.ts'

// The tasks belong to the Action Center, so opening them needs the right to write there too.
export function taskHands({ actor, as }: Pick<Call, 'actor' | 'as'>) {
  const writer = as('actions', 'write')
  if (!writer) throw new Fault('forbidden')
  return { reader: actor, writer }
}
const opened = (tasks: LinkTask[]) => ({ data: { tasks }, link: addresses.sitePaths.actions })
const shared = { right: 'write', idempotent: true, additive: true, output: LinkTasksOpened } as const

export const gapTasks = capability({
  ...shared,
  id: 'competitors.link_gap_tasks',
  title: { de: 'Link-Lücken als Aufgaben', en: 'Link gaps as tasks' },
  text: {
    de: 'Legt je Domain aus den Link-Lücken eine Aufgabe im Action Center an, mit Wettbewerbern und Autorität. Dieselbe Domain ergibt nie eine zweite. Braucht dort das Schreibrecht. Kostenlos.',
    en: 'Opens one task in the Action Center per domain of the link gaps, with the competitors and its authority. The same domain never gets a second one. Needs the right to write there. Free.',
  },
  input: LinkGapTasksInput,
  rest: { method: 'POST', path: '/link-gaps/tasks' },
  example: { domains: [gaps.linkGap] },
  run: async (call, { domains }) =>
    opened(await linkGapTasks(call.db, taskHands(call), call.site.id, domains)),
})
export const lostTasks = capability({
  ...shared,
  id: 'backlinks.lost_link_tasks',
  title: { de: 'Verlorene Links als Aufgaben', en: 'Lost links as tasks' },
  text: {
    de: 'Legt je Domain, deren Link zwischen zwei gespeicherten Listen verschwand, eine Aufgabe im Action Center an, mit den Seiten, die verlinkt haben. Dieselbe Domain ergibt nie eine zweite. Braucht dort das Schreibrecht. Kostenlos.',
    en: 'Opens one task in the Action Center per domain whose link went away between two saved lists, with the pages that linked. Take the domains from backlinks_list with view changes and state lost, in the same period. The same domain never gets a second task. Needs the right to write there. Free.',
  },
  input: LostLinkTasksInput,
  rest: { method: 'POST', path: '/backlinks/lost/tasks' },
  example: { domains: [sample.lost], period: '1m' },
  async run(call, { domains, ...asked }) {
    const days = daysOf(call, asked)
    return opened(await lostLinkTasks(call.db, taskHands(call), call.site.id, { domains, ...days }))
  },
})
