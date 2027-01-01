import './competitor-study.css'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  StudyDetail,
  StudyHead,
  StudyHeads,
  StudyPage,
  StudyScope,
  Topic,
} from '@crawlfoundry/contracts/competitor-study'
import { Button, Notice, Select, ToolButton, type ToolAnswer } from '@crawlfoundry/ui'
import { useAi } from './ai-display.ts'
import { formatDay } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import type { useAnalysisScope } from './competitors-data.ts'
import { WordsFile } from './competitors-words-actions.tsx'
import { usePage } from './context.ts'
import { useStudyApi } from './competitor-study-api.ts'
import { StudyCards, StudyFigures } from './competitor-study-cards.tsx'
import {
  hasResult,
  isRunning,
  useStudyDetail,
  useStudyHeads,
  useStudyPages,
  useStudyPlan,
  useStudyRefresh,
  useStudyWatch,
} from './competitor-study-data.ts'
import { StudyLists, WordingWindow } from './competitor-study-dialog.tsx'
import { StudyIdeas } from './competitor-study-ideas.tsx'
import { StudyMap } from './competitor-study-map.tsx'
import { StudyPages } from './competitor-study-pages.tsx'
import { StudyArticle, StudyFindings, StudyTopic } from './competitor-study-side.tsx'
import {
  ChooseRival,
  Earlier,
  StudyEntry,
  passing,
  StudyRunning,
  StudyStopped,
  useOrdered,
  useStudyStart,
} from './competitor-study-start.tsx'
import { useStudyWords } from './competitor-study-words.ts'
import { failureLabel } from './failure-reasons.ts'
import { ResultPanel, useCommand } from './feature-state.tsx'
import { defaultRange, periodOf } from './period-range.ts'

export type HeadParts = { context?: ReactNode; actions?: ReactNode; main?: ReactNode }

// The competitor somebody looked at last, as long as the browser is open.
const lastKey = (workspace: string) => 'crawl-foundry:study:' + workspace

// A result belongs to the day of its run, so the page has no choice of a period. A run uses the
// saved lists of the last three months. The days move on, so they do not tell two runs apart.
const same = (a: StudyScope, b: StudyScope) =>
  JSON.stringify([a.market, a.filter]) === JSON.stringify([b.market, b.filter])

// The run a page shows: the one of the address, else what runs, else the newest result.
const usual = (heads: StudyHead[]) => heads.find(isRunning) ?? heads.find(hasResult) ?? heads[0]

// The deep analysis of one competitor. It stands in a tab of the competitor analysis and uses
// its market and pool.
export function StudyView({
  r,
  market,
  hosts,
  canBuy,
  header,
  openPool,
}: {
  r: ReturnType<typeof useAnalysisScope>
  market: StudyScope['market']
  // Confirmed competitors in the order of the pool.
  hosts: string[]
  canBuy: boolean
  header: (parts: HeadParts) => ReactNode
  openPool: () => void
}) {
  const { site, search, go, path } = usePage()
  const numbered = useStudyDetail(search.cpStudy)
  const named = numbered.data?.run.scope.host
  const last = sessionStorage.getItem(lastKey(site.workspaceId))
  const host =
    search.cpStudy !== undefined
      ? named
      : ([search.cpHost, last].find((one) => one && hosts.includes(one)) ?? search.cpHost ?? hosts[0])
  useEffect(() => {
    if (host) sessionStorage.setItem(lastKey(site.workspaceId), host)
  }, [host])
  const today = new Date().toISOString().slice(0, 10)
  const period = useMemo(() => periodOf(defaultRange), [today])
  const heads = useStudyHeads(host)
  const items = heads.data?.items ?? []
  const shown = search.cpStudy ?? usual(items)?.number
  const chosen = useStudyDetail(search.cpStudy === undefined ? shown : undefined)
  const detail = search.cpStudy === undefined ? chosen : numbered
  const show = ({ number, scope }: StudyHead) =>
    go(path, {
      ...{ site: search.site, zeit: search.zeit, cpView: 'studies', cpStudy: number },
      ...{ cpHost: undefined, kwMarket: scope.market.market, kwLanguage: scope.market.language },
      kwDevice: search.kwDevice,
      kwLocation: search.kwLocation,
    })
  const pick = (cpHost: string) =>
    go(path, {
      ...search,
      ...{ cpHost, cpStudy: undefined, cpTopic: undefined, cpShow: undefined },
      ...{ cpFind: undefined, page: undefined },
    })
  if (!host && search.cpStudy === undefined)
    return (
      <>
        {header({})}
        <ChooseRival choose={openPool} />
      </>
    )
  const { error } = numbered
  if (error instanceof RequestError && error.code === 'not_found')
    return (
      <>
        {header({})}
        <ChooseRival
          gone={error}
          choose={() => {
            go(path, { ...search, cpStudy: undefined, cpHost: undefined })
            if (!hosts.length) openPool()
          }}
        />
      </>
    )
  const scope = host ? { host, market, period, filter: r.filter } : undefined
  const frame = { scope, hosts, items, canBuy, header, show, pick, openPool }
  if (search.cpStudy !== undefined || shown !== undefined) return <Shown {...frame} query={detail} />
  return <Shown {...frame} query={heads} fresh />
}

type Frame = {
  scope: StudyScope | undefined
  hosts: string[]
  items: StudyHead[]
  canBuy: boolean
  header: (parts: HeadParts) => ReactNode
  show: (run: StudyHead) => void
  pick: (host: string) => void
  openPool: () => void
}

// Head and content of one competitor. What can be missing data is bought here, in every state.
function Shown({
  scope,
  hosts,
  items,
  canBuy,
  header,
  show,
  pick,
  openPool,
  query,
  fresh = false,
}: Frame & {
  query: {
    isError: boolean
    error: unknown
    data?: StudyDetail | StudyHeads | undefined
    refetch: () => Promise<unknown>
  }
  // Nobody looked at this competitor before.
  fresh?: boolean
}) {
  const { t, site } = usePage()
  const [window, open] = useState<'lists' | 'wording' | 'file'>()
  const [awaiting, wait] = useState(false)
  const host = scope?.host
  const confirmed = !!host && hosts.includes(host)
  const may = site.canStart === true && confirmed
  const ai = useAi()
  const plan = useStudyPlan(may ? scope : undefined, awaiting)
  const starter = useStudyStart(show)
  const order = useOrdered(may ? scope : undefined, plan.data, starter.start)
  useEffect(() => wait(order.waiting), [order.waiting])
  const found = query.data
  const detail = found && 'run' in found ? found : undefined
  const run = detail?.run
  const result = detail?.result
  const running = !!run && isRunning(run)
  const missing = plan.data?.missing ?? []
  const lists = may && canBuy && missing.length > 0 && !order.waiting
  // The same selection names the run before. Another market is a run of its own.
  const again =
    may && scope && run && !running && !plan.data?.active
      ? () => starter.start(scope, same(scope, run.scope) ? run.id : undefined)
      : undefined
  const buy = lists ? () => open('lists') : undefined
  const againButton = again && <AgainButton busy={starter.command.pending} again={again} />
  return (
    <>
      {header({
        context: host && <Choices {...{ host, hosts, items, run, pick, show }} />,
        actions: run && result && (
          <>
            {may && <WatchButton scope={run.scope} />}
            <ToolButton icon="download" label={t('klExport')} onClick={() => open('file')} />
          </>
        ),
        main: result && !repeatable(run) && againButton,
      })}
      {!fresh && starter.command.problem}
      {result && order.failed && <OrderNotice order={order} />}
      <ResultPanel query={query}>
        {() =>
          fresh && scope ? (
            <StudyEntry
              {...{ scope, confirmed, canBuy, plan, order, starter, show }}
              buy={() => open('lists')}
            />
          ) : !run ? null : running ? (
            <StudyRunning run={run} earlier={<Earlier heads={items} not={run.id} show={show} />} />
          ) : result ? (
            <Result
              key={run.id}
              detail={detail}
              waiting={order.waiting}
              again={againButton}
              openPool={openPool}
              buy={buy}
              improve={may && canBuy && ai ? () => open('wording') : undefined}
              file={window === 'file' ? () => open(undefined) : undefined}
            />
          ) : (
            <StudyStopped
              run={run}
              again={again}
              busy={starter.command.pending}
              buy={buy}
              earlier={<Earlier heads={items} not={run.id} show={show} />}
            />
          )
        }
      </ResultPanel>
      {window === 'lists' && scope && missing.length > 0 && (
        <StudyLists
          scope={scope}
          missing={missing}
          close={() => open(undefined)}
          ordered={(parts) => {
            open(undefined)
            order.ordered(parts)
          }}
        />
      )}
      {window === 'wording' && run && <WordingWindow id={run.id} close={() => open(undefined)} />}
    </>
  )
}

// A partial result carries its next step itself.
const repeatable = (run: StudyHead | undefined) => run?.state === 'partial' && passing(run.reason)

function AgainButton({ busy, again }: { busy: boolean; again: () => void }) {
  const { t } = usePage()
  return (
    <Button icon={busy ? 'loading' : 'refresh'} disabled={busy} title={t('cyAgainHint')} onClick={again}>
      {t('cyAgain')}
    </Button>
  )
}

function OrderNotice({ order: { failed, forget } }: { order: ReturnType<typeof useOrdered> }) {
  const { t, data } = usePage()
  const reason = failureLabel(failed?.reason ?? 'unknown', false, !!data.directory?.operator)
  return (
    <section className="panel">
      <Notice
        alert
        tone="red"
        title={t('cyComingFailed')}
        description={t(reason)}
        action={<Button onClick={forget}>{t('close')}</Button>}
      />
    </section>
  )
}

// Which competitor and which of its runs the page shows.
function Choices({
  host,
  hosts,
  items,
  run,
  pick,
  show,
}: Pick<Frame, 'hosts' | 'items' | 'pick' | 'show'> & { host: string; run: StudyHead | undefined }) {
  const { t, locale } = usePage()
  const finished = items.filter(hasResult)
  const dayOf = ({ createdAt }: StudyHead) =>
    formatDay(new Date(createdAt).toISOString().slice(0, 10), locale)
  // Two runs of one day are told apart by their time.
  const nameOf = (one: StudyHead) =>
    finished.some((other) => other.id !== one.id && dayOf(other) === dayOf(one))
      ? dayOf(one) +
        ', ' +
        new Date(one.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
      : dayOf(one)
  const names = [...new Set([host, ...hosts])]
  return (
    <>
      <Select
        label={t('cyRival')}
        value={host}
        options={[...names]
          .sort((a, b) => a.localeCompare(b))
          .map((one) => ({ value: one, label: one }))}
        change={pick}
      />
      {finished.length > 1 && run && (
        <Select
          className="select cst-run"
          label={t('cyRun')}
          value={String(run.number)}
          options={(finished.some(({ id }) => id === run.id) ? finished : [run, ...finished]).map(
            (one) => ({
              value: String(one.number),
              label: nameOf(one),
            }),
          )}
          change={(number) => {
            const next = finished.find((one) => String(one.number) === number)
            if (next) show(next)
          }}
        />
      )}
    </>
  )
}

function WatchButton({ scope }: { scope: StudyScope }) {
  const { t } = usePage()
  const api = useStudyApi()
  const refresh = useStudyRefresh()
  const command = useCommand('competitor-study-watch')
  const query = useStudyWatch(scope)
  const [answer, tell] = useState<ToolAnswer | null>(null)
  const on = query.data?.enabled === true
  return (
    <ToolButton
      icon="bell"
      label={t(on ? 'cyWatching' : 'cyWatch')}
      hint={t(on ? 'cyWatchingHint' : 'cyWatchHint')}
      aria-pressed={on}
      busy={command.pending}
      disabled={!query.data}
      answer={command.error ? { good: false, text: t('retry') } : answer}
      onClick={() => {
        command.clear()
        command.run(
          () => api.watch({ scope, enabled: !on }),
          ({ enabled }) => {
            tell({ good: true, text: t(enabled ? 'cyWatching' : 'cyWatch') })
            refresh().catch(() => undefined)
          },
        )
      }}
    />
  )
}

type Beside = { kind: 'page'; page: StudyPage; from?: Topic } | { kind: 'topic'; topic: Topic }

function Result({
  detail,
  waiting,
  again,
  openPool,
  buy,
  improve,
  file,
}: {
  detail: StudyDetail
  waiting: boolean
  again: ReactNode
  openPool: () => void
  buy: (() => void) | undefined
  improve: (() => void) | undefined
  // Set while the window for the file is open.
  file: (() => void) | undefined
}) {
  const { t } = usePage()
  const query = useStudyPages(detail.run.id)
  const side = useRef<HTMLElement>(null)
  const [beside, show] = useState<Beside>()
  const { run, wordingState } = detail
  const result = detail.result!
  const reason = run.reason ? t(`cyWhy_${run.reason}`) : t('cyPartialPlain')
  const back = () => show(undefined)
  const openTopic = (topic: Topic) => show({ kind: 'topic', topic })
  return (
    <div className="cst">
      {(waiting || run.state === 'partial' || wordingState === 'failed') && (
        <section className="panel cst-news">
          {waiting && <Notice icon="clock" title={t('cyComing')} description={t('cyComingText')} />}
          {run.state === 'partial' && (
            <Notice
              tone="amber"
              title={t('cyPartial')}
              description={t('cyPartialText', { read: run.read, planned: run.planned, reason })}
              action={
                repeatable(run) ? (
                  again
                ) : (
                  <Button icon="team" onClick={openPool}>
                    {t('cyChoose')}
                  </Button>
                )
              }
            />
          )}
          {wordingState === 'failed' && (
            <Notice
              tone="amber"
              title={t(detail.wordingReason === 'model_price' ? 'aiModelPrice' : 'cyWordingFailed')}
            />
          )}
        </section>
      )}
      <StudyFigures result={result} pages={query.data} />
      <ResultPanel query={query}>
        {(pages) => (
          <>
            <div className="cst-top-row">
              <StudyMap
                result={result}
                pages={pages}
                open={beside?.kind === 'page' ? beside.page.url : undefined}
                openPage={(page) => show({ kind: 'page', page })}
                openTopic={openTopic}
              />
              <section className="panel cst-side" aria-live="polite" ref={side}>
                {beside?.kind === 'page' ? (
                  <StudyArticle
                    page={beside.page}
                    result={result}
                    back={beside.from ? () => openTopic(beside.from!) : back}
                  />
                ) : beside ? (
                  <StudyTopic
                    topic={beside.topic}
                    pages={pages}
                    openPage={(page) => show({ kind: 'page', page, from: beside.topic })}
                    back={back}
                  />
                ) : (
                  <StudyFindings result={result} openTopic={openTopic} />
                )}
              </section>
            </div>
            <StudyIdeas detail={detail} pages={pages} improve={improve} />
            <StudyCards
              result={result}
              pages={pages}
              buy={buy}
              openPage={(page) => {
                show({ kind: 'page', page })
                side.current?.scrollIntoView({ block: 'nearest' })
              }}
            />
            <StudyPages result={result} pages={pages} />
            <Sources detail={detail} />
            {file && <StudyFile detail={detail} count={pages.length} close={file} />}
          </>
        )}
      </ResultPanel>
    </div>
  )
}

function Sources({ detail: { result } }: { detail: StudyDetail }) {
  const { t, locale } = usePage()
  // One day for each kind of data, the newest.
  const newest = new Map<string, NonNullable<typeof result>['sources'][number]>()
  for (const source of result?.sources ?? []) {
    const before = newest.get(source.kind)
    if (!before || before.day < source.day) newest.set(source.kind, source)
  }
  if (!newest.size) return null
  const names = [...newest.values()].map(({ kind, day, partial }) =>
    t(partial ? 'cyDataPart' : 'cyDataDay', {
      name: t(`cySource_${kind}`),
      date: formatDay(day, locale),
    }),
  )
  return <p className="sub cst-sources">{t('cyDataFrom', { names: names.join(' · ') })}</p>
}

function StudyFile({
  detail: { run },
  count,
  close,
}: {
  detail: StudyDetail
  count: number
  close: () => void
}) {
  const { t } = usePage()
  const words = useStudyWords()
  return (
    <WordsFile
      asked={{ kind: 'competitors.study', filter: { id: run.id } }}
      count={count}
      area={t('cyFile')}
      text={t('cyFileText', { count: words.count(count), host: run.scope.host })}
      close={close}
    />
  )
}
