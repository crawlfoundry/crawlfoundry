import { useState } from 'react'
import { Button, HeadRoom, Loading, PageHeader } from '@crawlfoundry/ui'
import { usePage, type Route, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { ExportAnswers } from './visibility-answer-export.tsx'
import { AssistantsWindow, useAssistants, type Assistants } from './visibility-assistants.tsx'
import { BuyButton, measureOrder, useBuy, type Buying } from './visibility-buy.tsx'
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
  | { kind: 'assistants' }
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
  const buying = useBuy(page, [measureOrder(page, providers)], () => undefined)
  // Only questions nobody asks any more are still a list.
  const none = !page.questions.length
  const paused = useQuestions({ tracked: false, size: 10 }, 'paused', none && tab === 'questions')
  const listed = !none || !!paused.data?.total
  // A measurement without a single answer has nothing to show.
  const figures = measured.current !== null
  const running = runningRun(page)
  const close = () => {
    show(undefined)
    if (search.ansicht) go(path, { ...search, ansicht: undefined }, true)
  }
  const ask = (asked: Asked = {}) => show({ kind: 'ask', asked })
  const tell = (text: string) => say({ text })
  const start = <Start area={area} tab={tab} assistants={assistants} buying={buying} ask={ask} />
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
                {tab === 'sources' ? (
                  <Button
                    variant="ghost"
                    icon="download"
                    className="icon-only"
                    aria-label={t('klExport')}
                    title={t('klExport')}
                    onClick={() => setExporting(true)}
                  />
                ) : (
                  <ExportAnswers prompts={page.questions.map((row) => row.prompt)} />
                )}
              </HeadRoom>
            )}
            <Button
              variant="ghost"
              icon={waits ? 'warning' : 'history'}
              className={'icon-only' + (waits ? ' kv-warn' : '')}
              aria-label={t(waits ? 'kvPlanWaits' : 'kvRunsAndPlan')}
              title={t(waits ? 'kvPlanWaits' : 'kvRunsAndPlan')}
              onClick={() => show({ kind: 'runs', tab: waits ? 'schedule' : 'runs' })}
            />
            {page.canBuy && (
              <Button
                variant="ghost"
                icon="sliders"
                className="icon-only"
                aria-label={t('kvChooseAssistants')}
                title={t('kvChooseAssistants')}
                onClick={() => show({ kind: 'assistants' })}
              />
            )}
            {site.canStart && !none && (
              <Button
                variant="ghost"
                icon="plus"
                className="icon-only"
                aria-label={t('kvNew')}
                title={t('kvNew')}
                onClick={() => ask()}
              />
            )}
            {/* Before the first figures the button stands in the middle of the page, only the
                list of the questions leaves no room for it. */}
            {!none && (
              <HeadRoom on={figures || !!running || tab === 'questions'}>
                <Measure
                  area={area}
                  buying={buying}
                  run={running}
                  open={() => show({ kind: 'runs', tab: 'runs' })}
                />
              </HeadRoom>
            )}
          </>
        }
      />
      {tab === 'questions' && none && paused.isPending ? (
        <Loading label={t('loading')} />
      ) : tab === 'questions' && listed ? (
        <Questions area={area} say={tell} />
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
      {buying.trouble}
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
      {open?.kind === 'assistants' && (
        <AssistantsWindow page={page} assistants={assistants} cents={buying.cents} close={close} />
      )}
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
      {note && <TopicNote note={note} raised={false} pending={false} undo={() => undefined} say={say} />}
    </>
  )
}

// The one button of the area. While answers arrive it says how many and opens the details.
function Measure({
  area: { page },
  buying,
  run,
  open,
}: {
  area: Area
  buying: Buying
  run: ReturnType<typeof runningRun>
  open: () => void
}) {
  const { t } = usePage()
  if (run) {
    const { delivered, asked } = answerCount(run.lines)
    return (
      <Button icon="loading" onClick={open}>
        {t('kvOfHere', { part: delivered, whole: asked })}
      </Button>
    )
  }
  if (!page.canBuy || !page.offers.length) return null
  return <BuyButton buying={buying} label={t('kvMeasureNow')} />
}
