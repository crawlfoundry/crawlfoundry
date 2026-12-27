import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ProgramId } from '@crawlfoundry/contracts/agent/connections'
import { freshChoice, withBudget, type Choice } from './program-choice.ts'
import type { Reach } from './program-reach.ts'

// What somebody chose in the window before the program opened the page that asks. That page
// starts with it and still asks for everything. Nothing here is secret, and it soon expires.
const Hint = z.strictObject({
  at: z.int(),
  organization: z.string(),
  program: ProgramId,
  reach: z.strictObject({
    everywhere: z.boolean(),
    clients: z.array(z.uuid()),
    sites: z.array(WorkspaceId),
    offClients: z.array(z.uuid()),
    offSites: z.array(WorkspaceId),
  }),
  writes: z.boolean(),
  perPeriodCents: z.int().min(0),
})
const key = 'crawlfoundry-connect'
const valid = 3600000
export type Started = Pick<z.infer<typeof Hint>, 'organization' | 'program'> & {
  reach: Reach
  choice: Choice
}
export const started = {
  write: ({ organization, program, reach, choice }: Started) => {
    try {
      window.localStorage.setItem(
        key,
        JSON.stringify({
          at: Date.now(),
          organization,
          program,
          reach,
          writes: choice.level !== 'view',
          perPeriodCents: choice.budget?.perPeriodCents ?? 0,
        }),
      )
    } catch {
      // Without storage the next page starts with its usual choice.
    }
  },
  read: (): Started | undefined => {
    try {
      const { at, writes, perPeriodCents, ...hint } = Hint.parse(
        JSON.parse(window.localStorage.getItem(key) ?? 'null'),
      )
      if (Math.abs(Date.now() - at) > valid) return undefined
      const choice = freshChoice(writes ? 'work' : 'view')
      return { ...hint, choice: writes ? withBudget(choice, perPeriodCents) : choice }
    } catch {
      return undefined
    }
  },
}
