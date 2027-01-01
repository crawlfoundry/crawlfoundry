import { useState, type ReactNode } from 'react'
import { Button, HeadRoom, HeldText, Loading, PageHeader, ToolButton } from '@crawlfoundry/ui'
import { usePage, type Route, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { Find } from './visibility-find.tsx'
import { ExportAnswers } from './visibility-answer-export.tsx'
import { MeasureWindow, useAssistants, type Assistants } from './visibility-assistants.tsx'
import { rivalState } from './visibility-figures.ts'
import {
  runningRun,
  useDefaults,
  useMeasurements,
  useQuestions,
  useSchedulePage,
  type Area,
} from './visibility-measured.ts'
import { NewQuestions, type Asked } from './visibility-new.tsx'
import { Overview } from './visibility-overview.tsx'
import { Questions } from './visibility-questions.tsx'
import { answerCount } from './visibility-run-lines.tsx'
import { RunsWindow, type RunsTab } from './visibility-runs-window.tsx'
import { ScheduleSetup } from './visibility-schedule-setup.tsx'
import { needsDecision } from './visibility-schedule.tsx'
import { Sources } from './visibility-sources.tsx'
import { Spellings, type SpellingTab } from './visibility-spellings.tsx'
import { Start, type Tab } from './visibility-start.tsx'
import { TopicNote, type Note } from './visibility-topics-dialogs.tsx'
import { Topics } from './visibility-topics.tsx'
import { GoogleAi } from './search-ai.tsx'
import './visibility-area.css'
import './visibility-work.css'

const places: Record<Tab, readonly [Route, Search]> = {
  overview: ['/ki/tracking', {}],
  questions: ['/ki/prompts', {}],
  topics: ['/ki/tracking', { kiView: 'topics' }],
  sources: ['/ki/zitate', {}],
}

type Open =
  | { kind: 'ask'; asked: Asked }
  | { kind: 'measure' }
  | { kind: 'setup' }
  | { kind: 'runs'; tab: RunsTab }
  | { kind: 'spell'; tab: SpellingTab }

function useTab() {
  const { t, path, search, site, openSite, href } = usePage()
  const tab: Tab =
    path === '/ki/prompts'
      ? 'questions'
      : path === '/ki/zitate'
        ? 'sources'
        : search.kiView
          ? 'topics'
          : 'overview'
  return {
    tab,
    tabs: {
      label: t('visibility'),
      selected: tab,
      items: [
        { id: 'overview' as const, label: t('kvTabOverview') },
        { id: 'questions' as const, label: t('kvTabQuestions') },
        { id: 'topics' as const, label: t('kvTabTopics') },
        { id: 'sources' as const, label: t('kvTabSources') },
      ],
      change: (id: Tab) => openSite(site, ...places[id]),
      href: (id: Tab) => href(places[id][0], { ...places[id][1], site: site.workspaceId }),
    },
  }
}

// One area with four tabs. Every figure is about all assistants together, each one a click away.
export function Visibility() {
  const { t, search } = usePage()
  const { tab, tabs } = useTab()
  const page = useSchedulePage()
  const measured = useMeasurements(tab === 'overview' && !!search.ztSource)
  const defaults = useDefaults()
  const assistants = useAssistants(defaults)
  const failed = [page, measured, defaults].find((query) => query.isError && !query.data)
  return (
    <div className="stack kv-area">
      {page.data && measured.data && defaults.data ? (
        <Loaded
          area={{ page: page.data, measured: measured.data, providers: assistants.chosen }}
          assistants={assistants}
          tab={tab}
          tabs={tabs}
        />
      ) : (
        <>
          <PageHeader title={t('visibility')} tabs={tabs} />
          {failed ? <LoadProblem query={failed} /> : <Loading label={t('loading')} />}
        </>
      )}
    </div>
  )
}

function Loaded({
  area,
  assistants,
  tab,
  tabs,
}: {
  area: Area
  assistants: Assistants
} & ReturnType<typeof useTab>) {
  const { t, site, path, search, go } = usePage()
  const { page, measured, providers } = area
  const [chosen, show] = useState<Open>()
  // Orders and automations link to the schedule.
  const open: Open | undefined =
    chosen ?? (search.ansicht === 'automation' ? { kind: 'runs', tab: 'schedule' } : undefined)
  const [note, say] = useState<Note>()
  const [exporting, setExporting] = useState(false)
  const none = !page.questions.length
  // A measurement without a single answer has nothing to show.
  const figures = measured.current !== null
  const running = runningRun(page)
  const close = () => {
    show(undefined)
    if (search.ansicht) go(path, { ...search, ansicht: undefined }, true)
  }
  const ask = (asked: Asked = {}) => show({ kind: 'ask', asked })
  const tell = (text: string) => say({ text })
  const measure = () => show({ kind: 'measure' })
  const start = <Start area={area} tab={tab} assistants={assistants} measure={measure} ask={ask} />
  const waits = needsDecision(page)
  return (
    <>
      <PageHeader
        title={t('visibility')}
        tabs={tabs}
        actions={
          <>
            {figures && (
              <HeadRoom on={tab === 'questions' || tab === 'sources'}>
                <ToolButton icon="download" label={t('klExport')} onClick={() => setExporting(true)} />
              </HeadRoom>
            )}
            <ToolButton
              icon={waits ? 'warning' : 'history'}
              className={waits ? 'kv-warn' : ''}
              label={t(waits ? 'kvPlanWaits' : 'kvRunsAndPlan')}
              onClick={() => show({ kind: 'runs', tab: waits ? 'schedule' : 'runs' })}
            />
            {site.canStart && !none && (
              <ToolButton icon="plus" label={t('kvNew')} onClick={() => ask()} />
            )}
          </>
        }
        main={
          !none && (
            <Measure
              area={area}
              run={running}
              measure={measure}
              // Before the first figures the main button stands in the middle of the page, only
              // the list of the questions leaves no room for it.
              quiet={!figures && tab !== 'questions'}
              open={() => show({ kind: 'runs', tab: 'runs' })}
            />
          )
        }
      />
      {tab === 'questions' ? (
        <QuestionsTab
          area={area}
          start={start}
          say={tell}
          closeExport={exporting ? () => setExporting(false) : undefined}
        />
      ) : !figures || none ? (
        start
      ) : tab === 'overview' ? (
        <Overview
          area={area}
          open={(window) =>
            show(window === 'spell' ? { kind: 'spell', tab: 'own' } : { kind: 'runs', tab: window })
          }
          ask={ask}
        />
      ) : tab === 'topics' ? (
        <Topics
          measured={measured}
          spell={() => show({ kind: 'spell', tab: 'own' })}
          add={() => ask()}
        />
      ) : (
        <Sources area={area} say={tell} exporting={exporting} setExporting={setExporting} />
      )}
      {tab === 'overview' && <GoogleAi />}
      {open?.kind === 'ask' && (
        <NewQuestions
          asked={open.asked}
          page={page}
          assistants={assistants}
          close={close}
          done={(_, measuring) => {
            close()
            tell(t(measuring ? 'kvSentMeasuring' : 'kvSentSaved'))
          }}
        />
      )}
      {open?.kind === 'measure' && <MeasureWindow page={page} assistants={assistants} close={close} />}
      {open?.kind === 'runs' && (
        <RunsWindow
          page={page}
          tab={open.tab}
          change={(tab) => show({ kind: 'runs', tab })}
          close={close}
          setup={() => show({ kind: 'setup' })}
          add={() => ask()}
        />
      )}
      {open?.kind === 'setup' && (
        <ScheduleSetup
          page={page}
          assistants={providers}
          close={() => show({ kind: 'runs', tab: 'schedule' })}
        />
      )}
      {open?.kind === 'spell' && (
        <Spellings
          tab={open.tab}
          change={(tab) => show({ kind: 'spell', tab })}
          data={rivalState(measured)}
          close={close}
          done={(text) => {
            close()
            tell(text)
          }}
        />
      )}
      {note && <TopicNote note={note} pending={false} undo={() => undefined} say={say} />}
    </>
  )
}

function QuestionsTab({
  area,
  start,
  say,
  closeExport,
}: {
  area: Area
  start: ReactNode
  say: (text: string) => void
  closeExport: (() => void) | undefined
}) {
  const { t, search } = usePage()
  const none = !area.page.questions.length
  // Only questions nobody asks any more are still a list.
  const paused = useQuestions({ tracked: false, size: 10 }, 'paused', none && !search.kfView)
  if (search.kfView)
    return (
      <>
        <Find page={area.page} say={say} />
        {closeExport && <ExportAnswers prompts={[]} close={closeExport} />}
      </>
    )
  if (none && paused.isPending) return <Loading label={t('loading')} />
  return !none || paused.data?.total ? (
    <Questions area={area} say={say} closeExport={closeExport} />
  ) : (
    start
  )
}

// The one button of the area. It opens the window with the price. While answers arrive it says how
// many and opens the details.
function Measure({
  area: { page },
  measure,
  run,
  quiet,
  open,
}: {
  area: Area
  measure: () => void
  run: ReturnType<typeof runningRun>
  quiet: boolean
  open: () => void
}) {
  const { t } = usePage()
  // The running measurement and its end take the same place.
  const room = [t('kvMeasureNow'), t('kvOfHere', { part: 888, whole: 888 })]
  if (run) {
    const { delivered, asked } = answerCount(run.lines)
    return (
      <Button icon="loading" onClick={open}>
        <HeldText room={room}>{t('kvOfHere', { part: delivered, whole: asked })}</HeldText>
      </Button>
    )
  }
  if (!page.canBuy || !page.offers.length) return null
  return (
    <Button icon="refresh" variant={quiet ? 'plain' : 'primary'} onClick={measure}>
      <HeldText room={room}>{t('kvMeasureNow')}</HeldText>
    </Button>
  )
}
