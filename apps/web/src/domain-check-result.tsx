import type { ReactNode } from 'react'
import type { CheckResult } from '@crawlfoundry/contracts/domain-check-result'
import { AiCheckerResult, type Watch } from './ai-checker-result.tsx'
import { BacklinkCheckResult } from './backlink-check-result.tsx'
import { BrandCheckResult } from './brand-check-result.tsx'
import { PromptResult } from './prompt-result.tsx'

// Everything a view may offer besides its data. The frame passes an entry only when the
// person may use it, so a view shows what it gets and never asks for rights or prices.
export type CheckActions = {
  // Buttons of the frame, with their price.
  exportDisabled?: boolean
  more?: ReactNode
  checkLost?: ReactNode
  // Opens the prompt explorer with this question. Nothing is bought by that.
  ask?: (question: string) => void
  watch?: Watch
  task?: () => void
  track?: (() => void) | 'done'
}

export function CheckResultView({
  result,
  actions = {},
}: {
  result: CheckResult
  actions?: CheckActions
}) {
  const { more, checkLost, ask, task, track, exportDisabled = false } = actions
  switch (result.kind) {
    case 'links':
      return (
        <BacklinkCheckResult
          data={result.data}
          more={more}
          checkLost={checkLost}
          exportDisabled={exportDisabled}
        />
      )
    case 'mentions':
      return (
        <AiCheckerResult
          report={result.data.report}
          domain={result.data.domain}
          watch={actions.watch}
          {...(ask && { ask })}
        />
      )
    case 'brand':
      return <BrandCheckResult data={result.data} {...(task && { task })} />
    case 'prompt':
      return (
        <PromptResult
          answers={result.data.answers}
          brand={result.data.brand}
          domain={result.data.domain}
          {...(track && { track })}
        />
      )
  }
}
