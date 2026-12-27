import '@crawlfoundry/ui/setup-way.css'
import './setup-resume.css'
import { useEffect } from 'react'
import { Button, Panel } from '@crawlfoundry/ui'
import { SetupWay } from '@crawlfoundry/ui/setup-board'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { openPage, pagesLeft, wayOf, wayParts } from './setup-progress.ts'
import { useSetupProgress } from './setup-state.ts'
import type { SetupPage } from './setup-words.ts'

const names = {
  mode: 'fsMode',
  modules: 'fsModules',
  registration: 'fsAccess',
  services: 'fsServices',
  sources: 'fsSources',
  providers: 'fsProviders',
  payments: 'fsPayments',
  legal: 'fsLegal',
  website: 'fsSite',
  finish: 'fsDone',
} as const satisfies Record<SetupPage, Label>

// Whether this browser knows an open setup. The card then keeps its place while it loads.
const hint = 'cf.setup.open'
export function useOpenSetup() {
  const { data } = useSessionPage()
  const operator = !!data.directory?.operator
  const { query } = useSetupProgress(operator)
  const progress = query.data
  const key = hint + '.' + data.identity.subject
  const finished = progress?.finished
  useEffect(() => {
    if (finished) localStorage.removeItem(key)
    else if (finished === false) localStorage.setItem(key, '1')
  }, [finished, key])
  return {
    progress: operator && progress && !progress.finished ? progress : undefined,
    expected: operator && query.isPending && localStorage.getItem(key) !== null,
  }
}

// The way back into the first setup, for the operator alone and only until it is finished.
export function SetupResume({
  open: { progress, expected },
}: {
  open: ReturnType<typeof useOpenSetup>
}) {
  const { t, go, href } = useSessionPage()
  if (!progress) return expected ? <div className="setup-resume waits" aria-hidden="true" /> : null
  const page = openPage(progress)
  const way = wayOf(page, progress.mode)
  return (
    <Panel className="setup-resume operator-blue">
      <div>
        <h2>{t('fsResume', { page: t(names[page]) })}</h2>
        <p>{t('fsResumeText', { count: pagesLeft(progress) })}</p>
        <SetupWay
          label={t('fsPage', { at: Math.min(way.at, way.of), of: way.of })}
          parts={wayParts(t, way)}
        />
      </div>
      <Button
        variant="primary"
        href={href('/einrichtung')}
        onClick={() => go('/einrichtung', { s: page })}
      >
        {t('fsResumeGo')}
      </Button>
    </Panel>
  )
}
