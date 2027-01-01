import { useState } from 'react'
import { Notice } from '@crawlfoundry/ui'
import type { CandidateQuery, SavedCandidates } from '@crawlfoundry/contracts/keyword-discovery'
import { usePage } from './context.ts'
import { useRefresh, useResearchOpen, type Discovery } from './keyword-discovery-data.ts'
import { ListWindow } from './keyword-list-window.tsx'

export type SaveRequest = { keys: string[] | 'all'; count: number; tracked: boolean }

// Saves candidates of a research with the normal keyword import and its limits, optionally tracked
// in the rankings.
export function SaveDialog({
  discovery,
  run,
  query,
  request,
  words = 'keywords',
  close,
  saved,
}: {
  discovery: Discovery
  run: number
  query: CandidateQuery
  request: SaveRequest
  // Questions are saved without the offer to track them in the rankings.
  words?: 'keywords' | 'questions'
  close: () => void
  saved: (result: SavedCandidates) => void
}) {
  const { t } = usePage()
  const active = useResearchOpen()
  const refresh = useRefresh(discovery)
  const [tracked, setTracked] = useState(request.tracked)
  const { count } = request
  const questions = words === 'questions'
  return (
    <ListWindow
      title={t(tracked ? 'kdTrackTitle' : 'kdSaveTitle')}
      line={t(questions ? 'kfSaveLine' : 'kdSaveLine', { count })}
      hint={t(questions ? 'kfSaveHint' : 'kdSaveHint')}
      action={t(questions ? 'kfSaveCount' : 'kdSaveCount', { count })}
      {...(!questions && { track: { chosen: tracked, change: setTracked } })}
      send={async (list) => {
        const answer = await discovery.api.save(run, {
          ...(request.keys === 'all' ? { filter: query } : { keys: request.keys }),
          list,
          tracked,
        })
        const { reason, added, existing, skipped } = answer
        if (!active.current) return { leave: refresh }
        if (!reason) return { leave: () => saved(answer) }
        return {
          // Part of a large selection can already be saved when a limit is reached.
          leave: added + existing > 0 ? () => saved(answer) : close,
          left:
            reason === 'language_unsupported' ? (
              <Notice tone="amber" title={t('kdSaveLanguage')} />
            ) : (
              <Notice
                tone="amber"
                title={t('kdSaveSkipped', { count: skipped })}
                description={t('kdSavedResult', { added, existing })}
              />
            ),
        }
      }}
      close={close}
    />
  )
}
