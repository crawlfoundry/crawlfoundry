import { Button, EmptyState } from '@crawlfoundry/ui'
import { isAppProvider } from '@crawlfoundry/contracts/visibility'
import type { VisibilityRun } from '@crawlfoundry/contracts/visibility-schedule'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import type { Assistants } from './visibility-assistants.tsx'
import { Backdrop } from './visibility-backdrop.tsx'
import { useQuestionIdeas } from './visibility-ideas.ts'
import { runningRun, type Area } from './visibility-measured.ts'
import { Composer, type Asked } from './visibility-new.tsx'
import { gaps, nameOf } from './visibility-parts.tsx'
import { answerCount } from './visibility-run-lines.tsx'
import { AnswerLink } from './provider-link.tsx'
import { settledOutside } from './provider-links.ts'

export type Tab = 'overview' | 'questions' | 'topics' | 'sources'

type Props = {
  area: Area
  tab: Tab
  assistants: Assistants
  // Opens the window with the price.
  measure: () => void
  ask: (asked: Asked) => void
}

// The page before its first figures: nothing asked yet, ready to measure, on its way, or failed.
export function Start(props: Props) {
  const { page, measured } = props.area
  const { site } = usePage()
  const running = runningRun(page)
  const [last] = page.runs
  if (running) return <Running run={running} tab={props.tab} />
  if (measured.reason === 'running') return <Running run={undefined} tab={props.tab} />
  if (measured.reason === 'counting') return <Counting tab={props.tab} />
  if (!page.questions.length) return site.canStart ? <Empty {...props} /> : <Closed tab={props.tab} />
  if (last && last.status !== 'running' && !answerCount(last.lines).delivered)
    return <Failed {...props} run={last} />
  return <Ready {...props} />
}

function Closed({ tab }: { tab: Tab }) {
  const { t } = usePage()
  const lock = useLocked(true)
  return (
    <EmptyState state="locked" backdrop={<Backdrop tab={tab} />} title={t('kvEmpty')} ask={lock.ask} />
  )
}

function Empty({ area: { page }, tab, assistants, ask }: Props) {
  const { t, site, openSite } = usePage()
  // Beside writing them down, questions can be found. That takes the place of one idea.
  const finds = tab === 'questions' && site.modules?.includes('keywords')
  const ideas = useQuestionIdeas(finds ? 1 : 2)
  return (
    <EmptyState
      state="start"
      backdrop={<Backdrop tab={tab} />}
      title={t('kvEmpty')}
      action={<Composer page={page} assistants={assistants} open={ask} />}
      fine={
        (ideas.length > 0 || finds) && (
          <span className="kv-suggest">
            {finds && (
              <Button
                variant="link"
                icon="search"
                onClick={() => openSite(site, '/ki/prompts', { kfView: 'find' })}
              >
                {t('kfFindInstead')}
              </Button>
            )}
            {ideas.map(({ id, question, market, language }) => (
              <Button
                key={id}
                variant="link"
                onClick={() => ask({ text: question, preset: { market, language } })}
              >
                <bdi>{question}</bdi>
              </Button>
            ))}
          </span>
        )
      }
    />
  )
}

function Ready({ area: { page }, tab, measure }: Props) {
  const { t } = usePage()
  const lock = useLocked(!page.canBuy)
  return (
    <EmptyState
      state={page.canBuy ? 'start' : 'locked'}
      backdrop={<Backdrop tab={tab} />}
      title={t('kvReady', { count: page.questions.length })}
      ask={lock.ask}
      note={page.canBuy ? (page.offers.length ? t('kvReadyNote') : t('vsNoOffers')) : undefined}
      action={
        page.canBuy && page.offers.length ? (
          <Button variant="primary" icon="refresh" onClick={measure}>
            {t('kvMeasureNow')}
          </Button>
        ) : undefined
      }
    />
  )
}

function Counting({ tab }: { tab: Tab }) {
  const { t } = usePage()
  return (
    <EmptyState
      state="running"
      backdrop={<Backdrop tab={tab} />}
      title={t('kvCounting')}
      note={t('kvSoon')}
    />
  )
}

// Whether a run can still be stopped, and the click that does it.
export function useStop(run: string | undefined) {
  const { client } = usePage()
  const command = useCommand('visibility-stop')
  const query = useSiteQuery(
    ['visibility-stop', run ?? ''],
    (signal) => client.stopMeasurement({ run: run ?? '' }, signal),
    !!run,
  )
  return {
    can: !!query.data?.cancellable,
    stopping: !!query.data?.stopping,
    pending: command.pending,
    problem: command.problem,
    stop: () => {
      if (!run) return
      command.run(
        () => client.stopMeasurement({ run, stop: true }),
        () => {
          query.refetch().catch(() => undefined)
        },
      )
    },
  }
}

export function StopButton({ stop }: { stop: ReturnType<typeof useStop> }) {
  const { t } = usePage()
  if (!stop.can) return null
  return (
    <Button variant="link" disabled={stop.pending} onClick={stop.stop}>
      {t('kvStop')}
    </Button>
  )
}

function Running({ run, tab }: { run: VisibilityRun | undefined; tab: Tab }) {
  const { t } = usePage()
  const stop = useStop(run?.id)
  const { delivered, asked, missing } = answerCount(run?.lines ?? [])
  const apps = run?.lines.some((line) => line.provider && isAppProvider(line.provider))
  return (
    <>
      <EmptyState
        state="running"
        backdrop={<Backdrop tab={tab} />}
        title={t('kvRunning')}
        note={t(stop.stopping ? 'kvStopped' : 'kvSoon')}
        progress={{
          done: delivered + missing,
          total: Math.max(asked, 1),
          label: t('kvOfHere', { part: delivered, whole: asked }),
          ...(!stop.stopping && { eta: t(apps ? 'kvEtaApps' : 'kvEta') }),
        }}
        cancel={stop.can ? <StopButton stop={stop} /> : undefined}
      />
      {stop.problem}
    </>
  )
}

function Failed({ area: { page }, tab, measure, run }: Props & { run: VisibilityRun }) {
  const { t, locale } = usePage()
  const stopped = run.status === 'cancelled'
  // Assistants with the same reason share one sentence.
  const reasons = Map.groupBy(
    run.lines.filter((line) => line.missing),
    (line) => line.reason ?? 'unavailable',
  )
  const names = new Intl.ListFormat(locale)
  const outside = [...reasons].find(([reason]) => settledOutside(reason))
  const note = [...reasons]
    .map(
      ([reason, lines]) =>
        names.format(lines.map((line) => nameOf(line.provider))) + ': ' + t(gaps[reason]),
    )
    .join(' ')
  return (
    <EmptyState
      state={stopped ? 'start' : 'failed'}
      backdrop={<Backdrop tab={tab} />}
      title={t(stopped ? 'kvStoppedTitle' : 'kvFailed')}
      note={stopped ? undefined : note}
      action={
        page.canBuy && page.offers.length ? (
          <Button variant="primary" icon="refresh" onClick={measure}>
            {t('kvAgain')}
          </Button>
        ) : undefined
      }
      fine={
        <>
          {run.costCents === 0 && t('esNothingCharged')}{' '}
          {outside && (
            <AnswerLink providers={outside[1].map((line) => line.provider)} reason={outside[0]} />
          )}
        </>
      }
      reference={
        stopped
          ? undefined
          : {
              text: t('fvReference', { id: run.id.slice(0, 8) }),
              value: run.id,
              copyLabel: t('fvCopyReference'),
            }
      }
    />
  )
}
