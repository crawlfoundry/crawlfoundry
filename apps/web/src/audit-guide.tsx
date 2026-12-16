import { useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { ProofValue } from '@crawlfoundry/contracts/evidence'
import { instructions } from './evidence.tsx'

export function AuditGuide({
  guide,
  selection = false,
  sample = false,
}: {
  guide: string
  selection?: boolean
  sample?: boolean
}) {
  const { t } = usePage()
  const [state, set] = useState<'copied' | 'copyUnavailable'>()
  async function copy() {
    await navigator.clipboard.writeText(guide)
    set('copied')
  }
  return (
    <>
      <Button
        variant={selection ? 'plain' : 'link'}
        icon="copy"
        onClick={() => {
          copy().catch(() => set('copyUnavailable'))
        }}
      >
        {t(selection ? 'auGuide' : sample ? 'auPromptSample' : 'auPromptCopy')}
      </Button>
      {state && <span role="status">{t(state)}</span>}
      {state === 'copyUnavailable' && (
        <pre tabIndex={0} className="audit-guide">
          {guide}
        </pre>
      )}
    </>
  )
}

export function SelectionGuide({
  rows,
  selection = false,
}: {
  rows: ProofValue[]
  selection?: boolean
}) {
  const { t, locale } = usePage()
  if (!rows.length) return null
  const guide = [t('auGuideTitle'), ...rows.map((item) => instructions(item, t))].join('\n\n')
  const button = (
    <AuditGuide selection={selection} key={locale + rows.map((row) => row.urlId).join()} guide={guide} />
  )
  return selection ? (
    button
  ) : (
    <div className="audit-explain-section audit-example-selection sub">
      {t('auVisibleGuide', { count: rows.length })}
      {button}
    </div>
  )
}
