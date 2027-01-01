import './content-comparison.css'
import './content-comparison-result.css'
import './visibility-work.css'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ComparisonView, Result } from '@crawlfoundry/contracts/content-comparison'
import { shortReference } from '@crawlfoundry/contracts/errors'
import {
  Button,
  EmptyState,
  Icon,
  Loading,
  PageHeader,
  ToolButton,
  urlPath,
  type HeaderTabs,
  type SymbolName,
} from '@crawlfoundry/ui'
import { gone } from './content-api.ts'
import { Answers } from './content-comparison-answers.tsx'
import { useComparisonRoute, useComparisonView } from './content-comparison-api.ts'
import {
  comparisonWish,
  delivered,
  gapsOf,
  lostParts,
  names,
  ranked,
  sourceRows,
  standing,
  steps,
  thin,
  working,
  type Step,
} from './content-comparison-data.ts'
import { exportComparison } from './content-comparison-file.ts'
import { Gaps } from './content-comparison-gaps.tsx'
import { ComparisonHome, GhostBook } from './content-comparison-start.tsx'
import { Thin } from './content-comparison-thin.tsx'
import { Wants } from './content-comparison-wants.tsx'
import { Finish, useEntries, Write } from './content-comparison-write.tsx'
import { useEndText } from './content-comparison-lost.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { useDraftKey } from './knowledge-source.ts'
import type { Translate } from './messages.ts'
import { euro } from './order-money-data.ts'

export type ContentArea = 'chances' | 'planning' | 'comparisons'
type Tabs = HeaderTabs<ContentArea>

// What people want to know, who answers it, what is missing on the own page and what to write:
// four steps with one thought each.
export function ContentComparison({ tabs }: { tabs: Tabs }) {
  const { t, search } = usePage()
  return (
    <div className="cv stack">
      {search.comparison ? (
        <Single key={search.comparison} number={search.comparison} tabs={tabs} />
      ) : (
        <>
          <PageHeader title={t('ctTitle')} tabs={tabs} />
          <ComparisonHome />
        </>
      )}
    </div>
  )
}

function Single({ number, tabs }: { number: number; tabs: Tabs }) {
  const { t, site, href, openSite } = usePage()
  const query = useComparisonView(number)
  const key = useDraftKey()
  const view = query.data
  const list = () => openSite(site, '/content', { coView: 'comparisons' })
  // Nobody is asked who was left out before.
  const again = ({ phrase, ownChoice: own, assistants }: ComparisonView) => {
    comparisonWish.put(key, { phrase, assistants, ...(own && { own }) })
    list()
  }
  const fresh = view && site.canStart && !working(view.state) ? () => again(view) : undefined
  const head = (
    <PageHeader
      title={t('ctTitle')}
      tabs={tabs}
      actions={
        <>
          <ToolButton
            icon="list"
            label={t('cvAll')}
            href={href('/content', { site: site.workspaceId, coView: 'comparisons' })}
            onClick={list}
          />
          {fresh && (
            <ToolButton icon="refresh" label={t('cvAgain')} hint={t('cvAgainHint')} onClick={fresh} />
          )}
          {view?.result && !working(view.state) && (
            <ToolButton
              icon="download"
              label={t('cvExport')}
              onClick={() => exportComparison(t, view)}
            />
          )}
        </>
      }
    />
  )
  if (!view)
    return (
      <>
        {head}
        {gone(query.error) ? (
          <EmptyState
            state="failed"
            backdrop={<GhostBook />}
            title={t('cvGone')}
            action={
              <Button variant="primary" icon="list" onClick={list}>
                {t('cvAll')}
              </Button>
            }
          />
        ) : query.isError ? (
          <LoadProblem query={query} />
        ) : (
          <Frame items={blank(t)} step={1} scenes={[<Loading key="wait" label={t('loading')} />]} />
        )}
      </>
    )
  return (
    <>
      {head}
      {working(view.state) ? (
        <Running view={view} />
      ) : thinly(view) ? (
        <Thin view={view} again={fresh} />
      ) : view.result ? (
        <Book view={view} result={view.result} />
      ) : (
        <Without view={view} again={fresh} />
      )}
    </>
  )
}

// Too little for four steps: nothing came although it was asked for, or Google and most assistants
// are missing.
const thinly = ({ state, result, parts }: ComparisonView) =>
  result ? thin(result) : state === 'failed' && lostParts(parts).length > 0

// ---------- The frame ----------
type Item = { name: string; short: string }
const blank = (t: Translate): Item[] =>
  [t('cvStep1'), t('cvStep2'), t('cvStep3'), t('cvStep4')].map((name) => ({ name, short: '' }))

// The four steps and their scenes. All scenes lie on top of each other, so the frame keeps its
// height from step to step. Without `go` the steps only say what is to come.
function Frame({
  items,
  step,
  scenes,
  go,
}: {
  items: Item[]
  step: Step
  scenes: ReactNode[]
  go?: (step: Step) => void
}) {
  const { t } = usePage()
  const list = useRef<HTMLElement>(null)
  const book = useRef<HTMLElement>(null)
  const last = useRef(step)
  // The new step starts at its top, also after a click far below.
  useEffect(() => {
    if (last.current === step) return
    last.current = step
    if (book.current && book.current.getBoundingClientRect().top < 0) book.current.scrollIntoView()
  }, [step])
  const move = (event: KeyboardEvent) => {
    const { key } = event
    const by = ['ArrowDown', 'ArrowRight'].includes(key)
      ? step + 1
      : ['ArrowUp', 'ArrowLeft'].includes(key)
        ? step - 1
        : key === 'Home'
          ? 1
          : key === 'End'
            ? 4
            : undefined
    const next = steps.find((one) => one === by)
    if (by === undefined || !go) return
    event.preventDefault()
    if (!next) return
    go(next)
    list.current?.querySelectorAll<HTMLElement>('[role=tab]')[next - 1]?.focus()
  }
  return (
    <section className="panel cv-book" ref={book}>
      <nav
        className="cv-steps"
        ref={list}
        aria-label={t('cvSteps')}
        {...(go && { role: 'tablist', onKeyDown: move })}
      >
        {items.map(({ name, short }, i) => {
          const at = steps[i] ?? 1
          const on = at === step
          return (
            <Button
              key={at}
              variant="ghost"
              disabled={!go && !on}
              {...(go
                ? {
                    ...{ role: 'tab', id: 'cv-step-' + at, 'aria-controls': 'cv-scene-' + at },
                    ...{ 'aria-selected': on, tabIndex: on ? 0 : -1, onClick: () => go(at) },
                  }
                : on && { 'aria-current': 'step' as const })}
            >
              <i>{at}</i>
              <span>
                <strong>{name}</strong>
                <small>{short}</small>
              </span>
            </Button>
          )
        })}
      </nav>
      <div className="cv-scenes">
        {scenes.map((scene, i) => {
          const at = steps[i] ?? 1
          return (
            <div
              key={at}
              className="cv-scene"
              inert={at !== step}
              {...(go && {
                ...{ role: 'tabpanel', id: 'cv-scene-' + at, 'aria-labelledby': 'cv-step-' + at },
              })}
            >
              {scene}
            </div>
          )
        })}
      </div>
    </section>
  )
}

// ---------- On the way ----------
function Running({ view }: { view: ComparisonView }) {
  const { t, site } = usePage()
  const route = useComparisonRoute()
  const command = useCommand('content-comparison-stop')
  const { state, progress } = view
  const asks = view.parts.filter(({ kind }) => kind !== 'text')
  const arrived = asks.filter((part) => ['stored', 'ready'].includes(part.state)).length
  const lost = asks.filter((part) => ['failed', 'skipped'].includes(part.state)).length
  const unclear = view.parts.some((part) => part.state === 'unknown')
  const alone = !view.assistants.length
  const at = { queued: -1, asking: 0, reading: 1, matching: 3 }[
    state as 'queued' | 'asking' | 'reading' | 'matching'
  ]
  const { own } = view
  const rows = [
    {
      name: t(alone ? 'cvDo1Google' : 'cvDo1'),
      now: t('cvDoneOf', { done: arrived, count: asks.length }),
      done: t(lost ? 'cvDoneFew' : 'cvDoneOf', { done: arrived, count: asks.length }),
    },
    {
      name: t('cvDo2'),
      now: progress.total ? t('cvPagesOf', { ...progress, count: progress.total }) : t('cvPagesSoon'),
      done: t('cvPagesOf', { done: progress.done, count: progress.total }),
    },
    {
      name: t('cvDo3'),
      now: t('cvOwnNow'),
      done: own && 'url' in own ? urlPath(own.url) : t('cvDoDone'),
    },
    { name: t('cvDo4'), now: t('cvDoNow'), done: t('cvDoDone') },
  ]
  const phase = (i: number) => {
    if (i < at || (i === 2 && own && 'url' in own)) return 'done'
    return i === at || (i === 2 && at === 1) ? 'now' : 'later'
  }
  const icons: Record<ReturnType<typeof phase>, SymbolName> = {
    done: 'done',
    now: 'loading',
    later: 'clock',
  }
  const title =
    state === 'asking' && alone
      ? t('cvRun_askingGoogle')
      : t(`cvRun_${state as 'queued' | 'asking' | 'reading' | 'matching'}`)
  return (
    <Frame
      items={blank(t)}
      step={1}
      scenes={[
        <>
          <small>
            <bdi>{view.phrase}</bdi>
          </small>
          <h2>{title}</h2>
          <p className="sr" role="status">
            {title}
          </p>
          <div className="cv-body">
            <ol className="cv-way">
              {rows.map(({ name, now, done }, i) => {
                const at = phase(i)
                return (
                  <li key={name} data-at={at}>
                    <Icon name={icons[at]} />
                    <span>
                      <strong>{name}</strong>
                      <small>
                        <bdi>{at === 'done' ? done : at === 'now' ? now : t('cvDoLater')}</bdi>
                      </small>
                    </span>
                  </li>
                )
              })}
            </ol>
          </div>
          {command.problem}
          <footer>
            <p className="sub">{t(unclear ? 'cvReceipt' : 'cvLeave')}</p>
            {site.canStart && (
              <Button
                icon={command.pending ? 'loading' : 'close'}
                title={t('cvStopHint')}
                disabled={command.pending}
                onClick={() =>
                  command.run(
                    () => route.stop(view.id),
                    () => {
                      route.refresh().catch(() => undefined)
                    },
                  )
                }
              >
                {t('cvStop')}
              </Button>
            )}
          </footer>
        </>,
      ]}
    />
  )
}

// Ended before anything could be compared.
function Without({ view, again }: { view: ComparisonView; again: (() => void) | undefined }) {
  const { t, locale } = usePage()
  const endText = useEndText()
  const stopped = view.state === 'stopped'
  const reason = view.reason ?? (stopped ? 'stopped' : 'operator')
  const cents = view.chargedCents
  return (
    <EmptyState
      state={stopped ? 'start' : 'failed'}
      backdrop={<GhostBook />}
      title={t(stopped ? 'cvStopped' : 'cvFailed')}
      note={endText(reason)}
      action={
        again && (
          <Button variant="primary" icon="refresh" onClick={again}>
            {t('cvTryAgain')}
          </Button>
        )
      }
      fine={
        cents === null
          ? undefined
          : cents === 0
            ? t('cvNothingCharged')
            : t('cvCharged', { amount: euro(cents, locale) })
      }
      reference={{
        text: t('fvReference', { id: shortReference(view.id) }),
        value: view.id,
        copyLabel: t('fvCopyReference'),
      }}
    />
  )
}

// ---------- The finished comparison ----------
function useSentences(result: Result) {
  const { t, site } = usePage()
  const { domain } = site
  const { topics, own } = result
  const answers = result.answers.filter(delivered)
  const named = answers.filter((answer) => names(answer, result, domain)).length
  const { open, mentioned, answered, unread } = standing(result)
  const page = 'url' in own
  const total = topics.length
  const sites = sourceRows(result, domain, 99).filter((row) => row.answered && !row.own).length
  const write = page ? open.length : total
  const fine = page && !open.length && !mentioned.length && answered.length > 0
  const blind = page && total > 0 && unread.length === total
  const least = Math.min(...ranked(result, domain).map((row) => row.answered))
  const wanted = least > 1 ? 'cvWant' : least > 0 ? 'cvWantAnswered' : 'cvWantAsked'
  const second = answers.length
    ? {
        short: t('cvShort2', { named, count: answers.length }),
        title:
          named === answers.length
            ? t('cvNamedAll', { count: answers.length })
            : named
              ? t('cvNamedSome', { named, count: answers.length })
              : t('cvNamedNone', { count: answers.length }),
      }
    : total
      ? {
          short: t('cvShort2Pages', { count: sites }),
          title: t('cvPagesAnswer', { count: sites }),
        }
      : { short: '–', title: t('cvMissEmpty') }
  function third() {
    if ('reason' in own)
      return { name: t('cvStep3None'), short: t('cvShort3None'), title: t(`cvOwn_${own.reason}`) }
    const name = t(fine ? 'cvStep3Fine' : 'cvStep3')
    if (!total) return { name, short: '–', title: t('cvMissEmpty') }
    if (blind) return { name, short: t('cvShort3Unread'), title: t('cvMissUnread') }
    if (open.length)
      return {
        name,
        short: t('cvShort3', { open: open.length, count: total }),
        title: t('cvMiss', { count: open.length }),
      }
    return mentioned.length
      ? { name, short: t('cvShort3Little', { count: mentioned.length }), title: t('cvMissLittle') }
      : { name, short: t('cvShort3Fine'), title: t(unread.length ? 'cvMissUnread' : 'cvMissNone') }
  }
  function fourth() {
    if (!page)
      return {
        name: t('cvStep4New'),
        short: total ? t('cvShort4New', { count: total }) : '–',
        title: total ? t('cvWriteNew', { count: total }) : t('cvMissEmpty'),
      }
    if (!total) return { name: t('cvStep4Fine'), short: '–', title: t('cvMissEmpty') }
    if (blind) return { name: t('cvStep4Fine'), short: '–', title: t('cvWriteUnread') }
    if (write)
      return {
        name: t('cvStep4'),
        short: t('cvShort4', { count: write }),
        title: t('cvWrite', { count: write }),
      }
    return mentioned.length
      ? {
          name: t('cvStep4'),
          short: t('cvShort3Little', { count: mentioned.length }),
          title: t('cvWriteLittle'),
        }
      : { name: t('cvStep4Fine'), short: t('cvShort4Fine'), title: t('cvWriteNone') }
  }
  return [
    {
      name: t('cvStep1'),
      short: t('cvShort1', { count: total }),
      title: total ? t(wanted, { count: total }) : t('cvWantNone'),
    },
    { name: t('cvStep2'), ...second },
    third(),
    fourth(),
  ]
}

const typing =
  'input, textarea, select, dialog, [contenteditable], [role=combobox], [role=listbox], [role=tablist], [role=region], [role=menu]'

function Book({ view, result }: { view: ComparisonView; result: Result }) {
  const { t, path, search, go } = usePage()
  const items = useSentences(result)
  const entries = useEntries(view)
  // The address follows the step. The step itself never waits for it.
  const [step, set] = useState<Step>(() => steps.find((one) => one === search.cvStep) ?? 1)
  const turn = useRef<(next: Step) => void>(() => undefined)
  turn.current = (next) => {
    if (next === step) return
    set(next)
    go(path, { ...search, cvStep: next === 1 ? undefined : next }, true)
  }
  const show = (next: Step) => turn.current(next)
  const now = useRef(step)
  now.current = step
  useEffect(() => {
    const wanted = steps.find((one) => one === (search.cvStep ?? 1))
    if (wanted && wanted !== now.current) set(wanted)
  }, [search.cvStep])
  // The arrows turn the pages from anywhere but a field.
  useEffect(() => {
    const press = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return
      if (document.querySelector('dialog[open]')) return
      if (event.target instanceof Element && event.target.closest(typing)) return
      const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      const next = steps.find((one) => one === now.current + by)
      if (by && next) turn.current(next)
    }
    addEventListener('keydown', press)
    return () => removeEventListener('keydown', press)
  }, [])
  const missing = result.drafts.reduce((n, draft) => n + gapsOf(draft, entries.values).length, 0)
  const scenes = [
    <Wants key="wants" view={view} result={result} />,
    <Answers key="answers" view={view} result={result} />,
    <Gaps key="gaps" view={view} result={result} />,
    <Write key="write" view={view} result={result} entries={entries} />,
  ]
  return (
    <Frame
      items={items}
      step={step}
      go={show}
      scenes={scenes.map((scene, i) => {
        const at = steps[i] ?? 1
        const next = steps[i + 1]
        const before = steps[i - 1]
        return (
          <>
            <small>
              <bdi>{view.phrase}</bdi>
            </small>
            <h2>{items[i]?.title}</h2>
            <div className="cv-body">{scene}</div>
            <footer>
              {before && (
                <Button icon="left" onClick={() => show(before)}>
                  {t('cvBack')}
                </Button>
              )}
              {next ? (
                <Button variant={at === step ? 'primary' : 'plain'} onClick={() => show(next)}>
                  {items[i + 1]?.name}
                  <Icon name="right" />
                </Button>
              ) : (
                <Finish
                  view={view}
                  result={result}
                  entries={entries}
                  missing={missing}
                  primary={at === step}
                />
              )}
            </footer>
          </>
        )
      })}
    />
  )
}
