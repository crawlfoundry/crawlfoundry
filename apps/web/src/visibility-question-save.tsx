import type { MeasuredQuestion } from '@crawlfoundry/contracts/visibility-measured'
import type { QuestionsSaved } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { ListWindow } from './keyword-list-window.tsx'
import { useReload } from './visibility-topics-query.ts'
import { byReason, LeftOut } from './left-out.tsx'

const reasons = {
  missing: 'kfStayMissing',
  not_watched: 'kfStayPaused',
  too_long: 'kfStayLong',
  duplicate: 'kfStayDuplicate',
  invalid_request: 'kfStayWords',
  limit_reached: 'kfStayLists',
  conflict: 'kfStayConflict',
} as const satisfies Record<QuestionsSaved['refused'][number]['reason'], string>

// Saves watched questions as keywords, so their searches, rankings and lists belong to them too.
export function SaveQuestions({
  rows,
  close,
  done,
  say,
}: {
  rows: MeasuredQuestion[]
  close: () => void
  done: () => void
  say: (text: string) => void
}) {
  const { t, client, feed } = usePage()
  const reload = useReload()
  const count = rows.length
  return (
    <ListWindow
      title={t('kdSaveToList')}
      line={t('kfSaveLine', { count })}
      hint={t('kfSaveHint')}
      action={t('kfSaveCount', { count })}
      close={close}
      send={async (list) => {
        const { saved, refused } = await client.saveQuestions({
          promptIds: rows.map((row) => row.prompt),
          list,
        })
        feed.refresh()
        reload()
        const leave = () => {
          if (!saved) return close()
          say(t('kfSavedNow', { count: saved }))
          done()
        }
        if (!refused.length) return { leave }
        const names = new Map(rows.map((row) => [row.prompt, row.question]))
        return {
          leave,
          left: (
            <LeftOut
              groups={byReason(
                refused.map(({ promptId, reason }) => ({
                  reason: t(reasons[reason]),
                  name: names.get(promptId) ?? '',
                })),
              )}
            />
          ),
        }
      }}
    />
  )
}
