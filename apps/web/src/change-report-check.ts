import { useState } from 'react'
import type { ChangedPage, ChangeReports } from '@crawlfoundry/contracts/change-reports'
import { indexCheckLimit } from '@crawlfoundry/contracts/index-monitor'
import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useIndexCommands } from './index-monitor-api.ts'
import { sourceIssue } from './source-info.tsx'

// Google does not hold the changed page in its index yet, as far as anybody knows.
export const openAtGoogle = ({ google, checkable }: ChangedPage) =>
  checkable && !(google?.fetched && google.status === 'indexed')

// Asks Google about pages through the check of the index, as many at once as it takes.
export function useGoogleCheck(google: ChangeReports['google'], say: (text: string) => void) {
  const { t, locale } = usePage()
  const { check } = useIndexCommands()
  const command = useCommand()
  const [busy, setBusy] = useState<readonly string[]>([])
  async function ask({ source, origin }: NonNullable<typeof google>, paths: string[]) {
    let answered = 0
    let issue: SourceFailure | undefined
    for (let from = 0; from < paths.length && !issue; from += indexCheckLimit) {
      const part = paths.slice(from, from + indexCheckLimit)
      setBusy(paths.slice(from))
      const result = await check({ source, paths: part.map((path) => origin + path) })
      if (result.ok) answered += result.items.length
      else issue = result.issue
    }
    return { answered, issue, open: paths.length - answered }
  }
  return {
    busy,
    pending: command.pending,
    problem: command.problem,
    check: (paths: string[], done?: () => void) => {
      const wanted = [...new Set(paths)]
      if (!google?.mayCheck || !wanted.length) return
      return command.run(
        () => ask(google, wanted).finally(() => setBusy([])),
        ({ answered, issue, open }) => {
          say(
            [
              t('cwChecked', { count: answered }),
              ...(issue === 'quota'
                ? [t('cwQuota', { limit: google.limit.toLocaleString(locale) })]
                : issue
                  ? [t(sourceIssue[issue])]
                  : open
                    ? [t('cwUnanswered', { count: open })]
                    : []),
            ].join(' '),
          )
          done?.()
        },
      )
    },
  }
}
