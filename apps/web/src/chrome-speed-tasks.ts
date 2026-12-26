import { pagesQuery } from './chrome-speed-data.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'

// Slow pages become tasks. The answer says how many are new, known already or fast enough.
export function useSpeedTasks(say: (text: string) => void) {
  const { client, t, site, search } = usePage()
  const command = useCommand()
  return {
    possible: site.canStart && site.modules?.includes('agents') === true,
    pending: command.pending,
    problem: command.problem,
    open: (pages: string[], done?: () => void) =>
      command.run(
        () => client.speedTasks({ device: pagesQuery(search).device, pages }),
        ({ created, known, skipped }) => {
          say(
            [
              t('csTasks', { count: created }),
              ...(known ? [t('csTasksKnown', { count: known })] : []),
              ...(skipped ? [t('csTasksSkipped', { count: skipped })] : []),
            ].join(' '),
          )
          done?.()
        },
      ),
  }
}
