import { useEffect, useState, type ReactNode } from 'react'
import {
  Button,
  EmptyState,
  Loading,
  Notice,
  Segments,
  Select,
  State,
  SuggestField,
} from '@crawlfoundry/ui'
import type { RunSummary } from '@crawlfoundry/contracts/keyword-discovery'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { usePurchases, type Purchases } from './keyword-discovery-buy.tsx'
import { isCollecting, useDiscovery, useRun, type Discovery } from './keyword-discovery-data.ts'
import { active, chargeOf } from './keyword-discovery-result.ts'
import { useSeedSearch, type SeedSearch } from './keyword-discovery-search.ts'
import { EarlierRuns } from './keyword-discovery-start.tsx'
import { sourceLabels } from './keyword-discovery-table.tsx'
import { Backdrop } from './visibility-backdrop.tsx'
import { FindBar, useWatchedQuestions, useWatchFound } from './visibility-find-actions.tsx'
import { useFound } from './visibility-find-data.ts'
import { FindDetail } from './visibility-find-detail.tsx'
import { FindList, folded } from './visibility-find-list.tsx'
import { broaderTerm, groupOrder, wordings } from './visibility-find-rows.ts'
import { FindSources } from './visibility-find-sources.tsx'
import { QuestionModes } from './visibility-modes.tsx'
import { Split } from './visibility-split.tsx'
import './visibility-find.css'

type Props = {
  page: VisibilitySchedulePage
  // Names what just happened, below the page.
  say: (text: string) => void
}

// Finds questions people ask about a topic. Every search is a keyword research of the website, so it
// keeps its number, costs nothing to open again and stands in the keyword research as well.
export function Find(props: Props) {
  const { site, search } = usePage()
  const discovery = useDiscovery()
  if (!site.modules?.includes('keywords'))
    return (
      <Frame count={props.page.questions.length}>
        <ModuleOff />
      </Frame>
    )
  if (search.kwRun === undefined) return <FindStart {...props} discovery={discovery} />
  return <Opened key={search.kwRun} {...props} discovery={discovery} number={search.kwRun} />
}

function Frame({ count, tools, children }: { count: number; tools?: ReactNode; children: ReactNode }) {
  const { t } = usePage()
  return (
    <section className="panel kv-split kf-panel" aria-label={t('kfFindMode')}>
      <div className="kv-tools">
        <QuestionModes mode="find" count={count} />
        {tools}
      </div>
      {children}
    </section>
  )
}
function ModuleOff() {
  const { t } = usePage()
  return <State icon="shield" title={t('kdModuleOff')} description={t('kdModuleOffHint')} />
}

// The field with its suggestions, on the empty page and above the list.
function TopicField({ line }: { line: SeedSearch }) {
  const { t, site } = usePage()
  return (
    <SuggestField
      label={t('kfTopic')}
      maxLength={null}
      placeholder={t('kfTopicHint')}
      value={line.text}
      disabled={!site.canStart}
      change={line.type}
      suggestions={line.suggestions}
      note={line.suggestions.length ? t('kdSuggestNote') : undefined}
      pick={line.pick}
    />
  )
}
function SearchTrouble({ line }: { line: SeedSearch }) {
  const { t } = usePage()
  return (
    <>
      {line.error !== undefined && <Notice alert tone="red" title={t(errorLabel(line.error))} />}
      {line.warning && <Notice tone="amber" title={line.warning} />}
    </>
  )
}
// Opens a search by its number.
function useOpenRun() {
  const { site, openSite } = usePage()
  return (number: number) => openSite(site, '/ki/prompts', { kfView: 'find', kwRun: number })
}

function FindStart({ page, discovery }: Props & { discovery: Discovery }) {
  const { t, site } = usePage()
  const line = useSeedSearch(discovery, undefined, useOpenRun())
  const lock = useLocked(!site.canStart)
  return (
    <>
      <Frame
        count={page.questions.length}
        tools={site.canStart && <Select label={t('kdRegion')} {...line.region} />}
      >
        <EmptyState
          state={site.canStart ? 'start' : 'locked'}
          backdrop={<Backdrop tab="find" />}
          title={t('kfStart')}
          ask={lock.ask}
          action={
            site.canStart ? (
              <>
                <form
                  className="kf-query"
                  onSubmit={(event) => {
                    event.preventDefault()
                    line.search()
                  }}
                >
                  <TopicField line={line} />
                  <Button
                    type="submit"
                    variant="primary"
                    icon={line.busy ? 'loading' : 'search'}
                    disabled={!line.ready}
                  >
                    {t('kfSearch')}
                  </Button>
                </form>
                <SearchTrouble line={line} />
              </>
            ) : undefined
          }
          fine={
            site.canStart && (
              <>
                {t('kfStartFine')}
                {line.own.length > 0 && (
                  <span className="kv-suggest">
                    {line.own.slice(0, 3).map((phrase) => (
                      <Button
                        key={phrase}
                        variant="link"
                        disabled={line.busy}
                        onClick={() => line.search(phrase)}
                      >
                        <bdi>{phrase}</bdi>
                      </Button>
                    ))}
                  </span>
                )}
              </>
            )
          }
        />
      </Frame>
      <EarlierRuns
        discovery={discovery}
        title={t('kfEarlier')}
        place={(number) => ['/ki/prompts', { kfView: 'find', kwRun: number }]}
        hideEmpty
      />
    </>
  )
}

function Opened({ page, say, discovery, number }: Props & { discovery: Discovery; number: number }) {
  const { t, site, href, openSite } = usePage()
  const run = useRun(discovery, number)
  const count = page.questions.length
  const refused = run.error instanceof RequestError ? run.error.code : undefined
  const back = () => openSite(site, '/ki/prompts', { kfView: 'find' })
  if (run.data) return <Found page={page} say={say} discovery={discovery} run={run.data} />
  return (
    <Frame count={count}>
      {refused === 'forbidden' ? (
        <ModuleOff />
      ) : refused === 'not_found' ? (
        <State
          title={t('kdRunMissing')}
          action={
            <Button
              href={href('/ki/prompts', { site: site.workspaceId, kfView: 'find' })}
              onClick={back}
            >
              {t('kdNewSearch')}
            </Button>
          }
        />
      ) : run.isError ? (
        <LoadProblem query={run} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </Frame>
  )
}

function Found({ page, say, discovery, run }: Props & { discovery: Discovery; run: RunSummary }) {
  const { t, locale, site, search, path, go, href, openSite } = usePage()
  const openRun = useOpenRun()
  const line = useSeedSearch(discovery, run, openRun)
  // The searches of the models are keywords, not questions. The research lists them.
  const searches = (order?: string) =>
    openSite(site, '/keywords', { kwRun: run.number, kwShow: 'ai', ...(order && { kwOrder: order }) })
  const purchases = usePurchases(discovery, run, (order) =>
    order.kind === 'fanout' ? () => searches(order.id) : undefined,
  )
  const [unfolded, unfold] = useState(folded)
  // An open question can stand in any group.
  const { found, current, failed } = useFound(
    discovery,
    run,
    search.kfItem ? everyGroup : unfolded.groups,
  )
  const watchedAs = useWatchedQuestions(run)
  const watching = useWatchFound(run, say)
  const [chosen, choose] = useState<ReadonlySet<string>>(new Set())
  const all = wordings(found?.rows ?? [])
  // A question that moved out of the loaded groups leaves the selection.
  const picked = all.filter((row) => chosen.has(row.key))
  const lead = found?.rows.find(
    (row) => row.key === search.kfItem || row.variants?.some((one) => one.key === search.kfItem),
  )
  const row = lead && [lead, ...(lead.variants ?? [])].find((one) => one.key === search.kfItem)
  const change = (patch: Partial<typeof search>, replace = true) =>
    go(path, { ...search, ...patch }, replace)
  const open = (key: string | undefined) => change({ kfItem: key }, false)
  const groups = found?.groups
  const rest = groups ? groups.unknown + groups.low + groups.unrelated : 0
  const only = search.kfOnly === 'demand'
  const plans =
    site.canStart && site.modules?.includes('content')
      ? (phrase: string) => openSite(site, '/content', { coView: 'planning', term: phrase })
      : undefined
  // A question from an address that nobody finds any more leaves the address.
  const gone = !!search.kfItem && current && !row && !isCollecting(run)
  useEffect(() => {
    if (gone) change({ kfItem: undefined })
  }, [gone])
  const known = row && watchedAs(row)
  // Both share one source. Only a research can have bought related keywords as well.
  const mixed = purchases.orders.some((one) => one.kind === 'related' && !one.googleQuestions)
  const labels = mixed ? sourceLabels : { ...sourceLabels, related: 'kdGoogleQuestions' as const }
  return (
    <>
      <Split
        label={t('kfFindMode')}
        head={
          <>
            <QuestionModes mode="find" count={page.questions.length} />
            <form
              className="kf-query"
              onSubmit={(event) => {
                event.preventDefault()
                line.search()
              }}
            >
              <TopicField line={line} />
              <Select label={t('kdRegion')} {...line.region} />
              {site.canStart && (
                <Button
                  type="submit"
                  className="icon-only"
                  icon={line.busy ? 'loading' : 'search'}
                  aria-label={t('kfSearch')}
                  title={t('kfSearch')}
                  disabled={!line.ready}
                />
              )}
              <Button
                variant="ghost"
                className="icon-only"
                icon="history"
                aria-label={t('kfEarlier')}
                title={t('kfEarlier')}
                href={href('/ki/prompts', { site: site.workspaceId, kfView: 'find' })}
                onClick={() => openSite(site, '/ki/prompts', { kfView: 'find' })}
              />
            </form>
            {groups && ((groups.demand > 0 && rest > 0) || only) && (
              <Segments<'all' | 'demand'>
                label={t('kvShow')}
                value={only ? 'demand' : 'all'}
                options={[
                  { value: 'all', label: t('kvAll') + ' ' + n(groups.demand + rest, locale) },
                  { value: 'demand', label: t('kfDemand') + ' ' + n(groups.demand, locale) },
                ]}
                change={(value) => change({ kfOnly: value === 'demand' ? value : undefined })}
              />
            )}
          </>
        }
        under={
          <>
            <SearchTrouble line={line} />
            <FindSources
              discovery={discovery}
              run={run}
              purchases={purchases}
              found={found}
              picked={picked.map((one) => one.key)}
              searches={() => searches()}
            />
          </>
        }
        list={
          failed && !found ? (
            <LoadProblem query={failed} />
          ) : !found ? (
            <Loading label={t('loading')} />
          ) : !found.rows.length && (isCollecting(run) || purchases.running) ? (
            <Loading label={t('kfCollecting')} />
          ) : (
            <FindList
              found={found}
              by={search.kfBy}
              sort={(kfBy) => change({ kfBy })}
              only={only}
              unfolded={unfolded}
              unfold={unfold}
              opened={row?.key}
              open={open}
              picked={new Set(picked.map((one) => one.key))}
              pick={choose}
              watched={(one) => !!watchedAs(one)}
              labels={labels}
              empty={<NothingFound run={run} rows={all.length} purchases={purchases} line={line} />}
            />
          )
        }
        detail={
          lead &&
          row && (
            <FindDetail
              key={row.key}
              discovery={discovery}
              run={run}
              purchases={purchases}
              lead={lead}
              row={row}
              watched={known}
              watch={
                site.canStart &&
                !known && (
                  <Button
                    variant="ghost"
                    icon={watching.pending ? 'loading' : 'eye'}
                    className="icon-only"
                    aria-label={t('kfWatch')}
                    title={t(watching.unsupported ? 'kfWatchLanguage' : 'kfWatch')}
                    disabled={!watching.ready || watching.pending}
                    onClick={() => watching.watch([row], () => undefined)}
                  />
                )
              }
              plan={plans && (() => plans(row.phrase))}
              labels={labels}
              open={open}
            />
          )
        }
      />
      {picked.length > 0 && (
        <FindBar
          discovery={discovery}
          run={run}
          rows={picked}
          watched={watchedAs}
          watching={watching}
          plan={plans}
          clear={() => choose(new Set())}
          say={say}
        />
      )}
      {watching.elements}
      {purchases.elements}
    </>
  )
}
const n = (value: number, locale: string) => value.toLocaleString(locale)
const everyGroup = new Set(groupOrder)

// A source brought nothing: what was searched, what it cost and a broader word as the way on.
function NothingFound({
  run,
  rows,
  purchases,
  line,
}: {
  run: RunSummary
  rows: number
  purchases: Purchases
  line: SeedSearch
}) {
  const { t, locale, site } = usePage()
  const order = purchases.orders.find((one) => one.googleQuestions)
  const settled = order && !active(order)
  const bought = settled && order.state === 'completed' && !order.found
  if (rows ? !bought : order && !settled) return null
  const topic = run.seeds.join(', ')
  const broader = purchases.broaderSeed ?? broaderTerm(run)
  const failed = run.sources.filter((source) => source.state === 'failed')
  const searched = run.sources.filter((source) => source.state === 'done')
  const names = new Intl.ListFormat(locale)
  const where = names.format([
    ...new Set([
      ...searched.map((source) => t(sourceLabels[source.source])),
      ...(settled ? [t('kdGoogleQuestions')] : []),
    ]),
  ])
  const charge = order
    ? chargeOf(order, { t, locale }).join(' · ')
    : purchases.known && !purchases.orders.length
      ? t('koNothingCharged')
      : undefined
  return (
    <div className="kv-none kf-nothing" role="status">
      <strong>
        {t(bought ? 'kfNothingBought' : failed.length ? 'kfFailed' : 'kfNothing', { topic })}
      </strong>
      <p className="sub">
        {t(failed.length ? 'kfFailedHint' : broader ? 'kfBroaderHint' : 'kfOtherHint')}
      </p>
      {site.canStart &&
        (failed.length && !rows ? (
          <Button icon="refresh" disabled={line.busy} onClick={() => line.search(topic)}>
            {t('kfAgain')}
          </Button>
        ) : broader ? (
          <Button icon="search" disabled={line.busy} onClick={() => line.search(broader)}>
            <bdi>{broader}</bdi>
          </Button>
        ) : null)}
      <small className="sub">
        {[where && t('kfSearched', { where }), charge].filter(Boolean).join(' · ')}
      </small>
    </div>
  )
}
