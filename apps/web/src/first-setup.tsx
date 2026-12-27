import '@crawlfoundry/ui/setup-sources.css'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loading, Panel } from '@crawlfoundry/ui'
import type { SetupProgress } from '@crawlfoundry/contracts/session'
import { useSessionPage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { FactorGate, useFactor } from './factor-setup.tsx'
import { ModePage, ModulesPage, RegistrationPage } from './first-setup-platform.tsx'
import { PaymentsPage, ProvidersPage } from './first-setup-providers.tsx'
import { ServicesPage } from './first-setup-services.tsx'
import { SourcesPage } from './first-setup-sources.tsx'
import { SetupFlowContext, type SetupFlow } from './first-setup-stage.tsx'
import { FinishPage, LegalPage, WebsitePage } from './first-setup-start.tsx'
import { openPage, pagesOf } from './setup-progress.ts'
import { useSetupData, useSetupProgress } from './setup-state.ts'
import type { Wish } from './setup-supply.ts'
import { isSetupPage, type SetupPage } from './setup-words.ts'

const pages = {
  mode: ModePage,
  modules: ModulesPage,
  registration: RegistrationPage,
  services: ServicesPage,
  sources: SourcesPage,
  providers: ProvidersPage,
  payments: PaymentsPage,
  legal: LegalPage,
  website: WebsitePage,
  finish: FinishPage,
} satisfies Record<SetupPage, () => React.ReactNode>

// The first setup of an installation, page by page. Later its tiles open one page on its own.
export function FirstSetup() {
  const progress = useSetupProgress()
  const factor = useFactor()
  if (factor.isLoading || progress.query.isPending) return <Waiting />
  if (factor.data?.required && !factor.data.enabled)
    return (
      <Alone>
        <FactorGate />
      </Alone>
    )
  if (!progress.query.data)
    return (
      <Alone>
        <Panel>
          <LoadProblem
            error={progress.query.error}
            retry={() => {
              progress.query.refetch().catch(() => undefined)
            }}
          />
        </Panel>
      </Alone>
    )
  return <Way progress={progress.query.data} save={(step) => progress.save(step)} />
}
const Alone = ({ children }: { children: React.ReactNode }) => (
  <main id="main" className="entry">
    <div className="entry-wrap">{children}</div>
  </main>
)
function Waiting() {
  const { t } = useSessionPage()
  return (
    <div className="entry">
      <Loading label={t('loading')} />
    </div>
  )
}

const ownKey = 'cf.setup.own'
const storedWish = (): Wish => {
  const own = sessionStorage.getItem(ownKey)
  return own === null ? {} : { own: own === '1' }
}
// The page the address names, or why it leads somewhere else.
function placeOf(progress: SetupProgress, wanted: string | undefined, change: boolean, ended: boolean) {
  if (!isSetupPage(wanted)) return progress.finished ? undefined : openPage(progress)
  if (wanted === 'finish') return ended ? undefined : wanted
  if (change || pagesOf(progress.mode).includes(wanted)) return wanted
  return openPage(progress)
}

function Way({ progress, save }: { progress: SetupProgress; save: SetupFlow['save'] }) {
  const { search, go } = useSessionPage()
  const setup = useSetupData(progress.mode)
  const [kept] = useState(() => new Map<string, unknown>())
  const [wish, setWish] = useState(storedWish)
  const choose = useCallback((next: Wish) => {
    if (next.own !== undefined) sessionStorage.setItem(ownKey, next.own ? '1' : '0')
    setWish(next)
  }, [])
  // Opened from a tile: the page leads back to it.
  const { from } = search
  const change = progress.finished || from === 'finish' || from === 'overview'
  // The last page stays until its button has led to the dashboard.
  const [ended] = useState(progress.finished)
  const page = placeOf(progress, search.s, change, ended)
  // The bare address leads to the page the setup stopped at, a finished one to its tiles.
  const moved = !page || page !== search.s
  useEffect(() => {
    if (!moved) return
    if (page) go('/einrichtung', { s: page }, true)
    else go('/betreiber', {}, true)
  }, [moved, page, go])
  const flow = useMemo(
    (): SetupFlow | undefined =>
      page && {
        page,
        progress,
        save,
        setup,
        change,
        open: (next, replace) => go('/einrichtung', { s: next }, replace),
        leave: () =>
          from === 'finish' && !progress.finished
            ? go('/einrichtung', { s: 'finish' })
            : go('/betreiber'),
        wish,
        choose,
        kept,
      },
    [page, progress, save, setup, change, from, wish, choose, kept, go],
  )
  const waits =
    setup.modules.isPending ||
    setup.registration.isPending ||
    setup.sources.isPending ||
    setup.capabilities.isPending ||
    setup.connect.query.isPending
  if (moved || !flow || waits) return <Waiting />
  const Shown = pages[page]
  return (
    <SetupFlowContext.Provider value={flow}>
      <Shown key={page + String(change)} />
    </SetupFlowContext.Provider>
  )
}
