import { useEffect, useState, type ReactNode } from 'react'
import type {
  BriefRequest,
  ContentBrief,
  ContentBriefs,
  Opportunities,
  Opportunity,
} from '@crawlfoundry/contracts/agent/content'
import type { WritingPlan } from '@crawlfoundry/contracts/agent/content-api'
import { normalize, Phrase, type KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  Icon,
  Loading,
  Panel,
  Segments,
  Share,
  Tap,
  urlPath,
} from '@crawlfoundry/ui'
import type { z } from 'zod'
import { announce } from './closure-api.ts'
import { copyTask, useContentRights } from './content-actions.ts'
import { contentKey, useContentApi, useContentChanged, useMissingTopics } from './content-api.ts'
import { CompareAction, CompareTerms, useComparison } from './content-compare.tsx'
import {
  BackToList,
  type Fact,
  Facts,
  GhostFacts,
  GhostPages,
  Missing,
  missingText,
  useFigures,
  useReveal,
} from './content-parts.tsx'
import { AgentStart, useAgentStart } from './content-start.tsx'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import type { Translate } from './messages.ts'
import { useBinned } from './trash-api.ts'

type Plan = z.infer<typeof WritingPlan>
type Saved = ContentBriefs['items'][number]
type Topic = { phrase: string; row?: Opportunity | undefined; brief?: Saved | undefined }
type Order = 'volume' | 'easy'

function topicsOf(items: Opportunity[], briefs: Saved[]): Topic[] {
  const topics = new Map<string, Topic>()
  for (const row of items)
    if (row.keyword) topics.set(normalize(row.keyword), { phrase: row.keyword, row })
  // The newest brief of a phrase counts. Later ones in the list are older.
  for (const brief of briefs) {
    const key = normalize(brief.keyword)
    const known = topics.get(key)
    if (!known?.brief) topics.set(key, { phrase: brief.keyword, ...known, brief })
  }
  return [...topics.values()]
}
const ease = (difficulty: number) => (difficulty < 30 ? 'good' : difficulty < 60 ? 'warn' : 'bad')

function emptyHint({ countReasons, auditAt }: Opportunities) {
  const why = countReasons.missing
  if (why === 'no_right') return 'coAskKeywords'
  if (why === 'expired') return 'coAuditExpired'
  if (why === null) return 'coNothingMissing'
  return auditAt ? 'coNeedKeywords' : 'coNeedAudit'
}

// Keywords nobody finds a page for on the left, the finished brief of one on the right.
export function Planning() {
  const { t, search, go, path, site, openSite } = usePage()
  const api = useContentApi()
  const { writes } = useContentRights()
  const [order, setOrder] = useState<Order>('volume')
  const [adding, add] = useState(false)
  const missing = useMissingTopics(order === 'easy' ? 'difficulty' : 'volume')
  // A failed page shows its reason in place of the button.
  const more = () => {
    missing.fetchNextPage().catch(() => undefined)
  }
  const briefs = useSiteQuery([contentKey, 'briefs'], (signal) => api.briefs(signal))
  const { ask } = useLocked(!writes)
  const frame = useReveal<HTMLDivElement>(search.term)
  const open = (phrase: string | undefined) =>
    go(path, { site: site.workspaceId, coView: 'planning', term: phrase })
  if (missing.isError && !missing.isFetchNextPageError) return <LoadProblem query={missing} />
  if (briefs.isError) return <LoadProblem query={briefs} />
  const first = missing.data?.pages[0]
  if (!missing.data || !first || !briefs.data) return <Loading label={t('loading')} />
  const rows = missing.data.pages.flatMap(({ items }) => items)
  const topics = topicsOf(rows, briefs.data)
  const named = search.term
  const known = named && topics.find(({ phrase }) => normalize(phrase) === normalize(named))
  const shown: Topic | undefined = known || (named ? { phrase: named } : topics[0])
  const why = first.countReasons.missing
  return (
    <>
      {!topics.length && !named ? (
        <EmptyState
          state={writes ? 'start' : 'locked'}
          backdrop={<GhostPages />}
          title={t('coWhichMissing')}
          note={t(emptyHint(first))}
          action={
            writes && (
              <Button variant="primary" icon="plus" onClick={() => add(true)}>
                {t('coAddTopic')}
              </Button>
            )
          }
          fine={
            why !== 'no_right' &&
            why !== 'expired' &&
            site.modules?.includes('keywords') && (
              <Button variant="link" onClick={() => openSite(site, '/keywords')}>
                {t('coFindKeywords')}
              </Button>
            )
          }
          ask={ask}
        />
      ) : (
        <div ref={frame} className={'cx-plan' + (named ? ' open' : '')}>
          <Panel
            title={t('coMissingPages')}
            tools={
              <>
                <Segments<Order>
                  label={t('coOrder')}
                  value={order}
                  change={setOrder}
                  options={[
                    { value: 'volume', label: t('coByVolume') },
                    { value: 'easy', label: t('coByEase') },
                  ]}
                />
                {writes && (
                  <Button
                    variant="ghost"
                    className="icon-only"
                    icon="plus"
                    title={t('coAddTopic')}
                    aria-label={t('coAddTopic')}
                    onClick={() => add(true)}
                  />
                )}
              </>
            }
          >
            <ul className={'cx-list' + (topics.length > 5 && topics.length < 10 ? ' even' : '')}>
              {topics.map((topic) => (
                <li key={topic.phrase}>
                  <TopicRow topic={topic} chosen={topic === shown} open={() => open(topic.phrase)} />
                </li>
              ))}
              {first.total > 500 && (
                <li className="actions">
                  {t('coOfTotal', { value: rows.length, total: first.total })}
                  {missing.isFetchNextPageError ? (
                    <LoadProblem error={missing.error} retry={more} />
                  ) : missing.hasNextPage ? (
                    <Button disabled={missing.isFetching} onClick={more}>
                      {t(missing.isFetchingNextPage ? 'loading' : 'coMore')}
                    </Button>
                  ) : null}
                </li>
              )}
            </ul>
          </Panel>
          {shown && (
            <Briefing key={normalize(shown.phrase)} topic={shown} back={() => open(undefined)} />
          )}
        </div>
      )}
      {adding && <AddTopic close={() => add(false)} done={open} />}
    </>
  )
}

function TopicRow({ topic, chosen, open }: { topic: Topic; chosen: boolean; open: () => void }) {
  const { t } = usePage()
  const { number } = useFigures()
  const { phrase, row, brief } = topic
  const difficulty = row?.difficulty
  return (
    <Tap on={chosen} onClick={open}>
      <b>{phrase}</b>
      <span className="r">{row?.volume == null ? '–' : number(row.volume)}</span>
      <small>
        {[
          brief && t(brief.url ? 'coBriefForPage' : 'coBriefSaved'),
          row?.intent && t(`coIntent_${row.intent}`),
        ]
          .filter(Boolean)
          .join(', ') || t('coNoPageYet')}
      </small>
      {difficulty != null && (
        <small className={'r c-' + ease(difficulty)} title={t('coDifficultyText')}>
          {number(difficulty)}
        </small>
      )}
    </Tap>
  )
}

function AddTopic({ close, done }: { close: () => void; done: (phrase: string) => void }) {
  const { t } = usePage()
  const api = useContentApi()
  const changed = useContentChanged()
  const command = useCommand('content-topic')
  const [text, setText] = useState('')
  const phrase = Phrase.safeParse(text.trim()).data
  return (
    <Dialog
      title={t('coAddTopic')}
      close={close}
      closeLabel={t('close')}
      settled={!text.trim()}
      dismissible={!command.pending}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (!phrase) return
          command.run(
            () => api.saveBrief({ keyword: phrase }),
            () => {
              changed()
              close()
              done(phrase)
            },
          )
        }}
      >
        <Field
          type="text"
          label={t('coTopicLabel')}
          value={text}
          change={setText}
          maxLength={80}
          disabled={command.pending}
        />
        {command.problemIn(close)}
        <div className="actions end">
          <span className="sub">{t('coFree')}</span>
          <Button
            type="submit"
            variant="primary"
            icon={command.pending ? 'loading' : 'pages'}
            disabled={!phrase || command.pending}
          >
            {t('coCreateBrief')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

type Tab = 'goal' | 'outline' | 'facts' | 'links'
function requestOf({ phrase, row }: Topic, saved?: ContentBrief): BriefRequest {
  if (!saved) return { keyword: phrase, ...(row?.market && { market: row.market }) }
  const { keyword, market, notes, outline, url } = saved.body
  return { keyword, market, outline, ...(url && { url }), ...(notes && { notes }) }
}

function Briefing({ topic, back }: { topic: Topic; back: () => void }) {
  const { t, site } = usePage()
  const { day } = useFigures()
  const api = useContentApi()
  const changed = useContentChanged()
  const binned = useBinned()
  const agent = useAgentStart()
  const command = useCommand('content-brief')
  const { writes } = useContentRights()
  const [tab, setTab] = useState<Tab>('goal')
  const { phrase, brief } = topic
  const stored = useSiteQuery(
    [contentKey, 'brief', brief?.briefId],
    (signal) => api.brief(brief!.briefId, signal),
    !!brief,
  )
  const input = requestOf(topic, stored.data)
  const results = useComparison(brief && !stored.data ? undefined : phrase, null, input.market)
  // Questions and headings come from the stored result page, so a new one reads the plan again.
  const query = useSiteQuery(
    [
      contentKey,
      'plan',
      { part: phrase, id: brief?.briefId, market: input.market, at: results.measuredAt },
    ],
    (signal) => api.plan(input, signal, brief?.briefId),
    !brief || !!stored.data,
  )
  const plan = stored.isError || query.isError || query.isPlaceholderData ? undefined : query.data
  const start = () => {
    if (!plan) return
    // Purchased questions keep their sharing rules. Only a writer supplies an outline.
    agent.brief(input, t('coQuoted', { phrase }), plan.sameBrief, JSON.stringify(plan))
  }
  const remove = () => {
    if (!brief) return
    command.run(
      () => api.removeBrief(brief.briefId),
      ({ items }) => {
        changed()
        back()
        binned({
          ...{ kind: 'content.brief', entries: items.map(({ id }) => id), name: phrase },
          at: { site: site.workspaceId },
        })
      },
    )
  }
  const icon = (name: 'copy' | 'trash', label: string, run: () => void) => (
    <Button
      variant="ghost"
      className="icon-only"
      icon={name}
      title={label}
      aria-label={label}
      disabled={command.pending || !plan}
      onClick={run}
    />
  )
  return (
    <Panel
      className="cx-brief"
      title={
        <>
          <BackToList back={back} />
          <bdi>{t('coQuoted', { phrase })}</bdi>
        </>
      }
      tools={
        <Segments<Tab>
          label={t('coBrief')}
          value={tab}
          change={setTab}
          options={[
            { value: 'goal', label: t('coGoal') },
            { value: 'outline', label: t('coOutline') },
            { value: 'facts', label: t('coFacts') },
            { value: 'links', label: t('coLinks') },
          ]}
        />
      }
    >
      {stored.isError ? (
        <LoadProblem query={stored} />
      ) : (
        <ResultPanel query={query}>
          {(data) => (
            <>
              <div className="body">
                {tab === 'goal' && <Goal topic={topic} plan={data} input={input} />}
                {tab === 'outline' && <Outline plan={data} results={results} />}
                {tab === 'facts' && <Known phrase={phrase} plan={data} />}
                {tab === 'links' && <Targets plan={data} />}
              </div>
              <Question key={(data.missingFacts ?? []).join('|')} phrase={phrase} plan={data} />
            </>
          )}
        </ResultPanel>
      )}
      {agent.problem}
      {command.problem}
      <div className="cx-foot">
        {agent.allowed && (
          <Button
            variant="primary"
            icon={agent.pending ? 'loading' : 'bot'}
            disabled={!plan || agent.pending}
            onClick={start}
          >
            {t('coAgent')}
          </Button>
        )}
        <span className="grow sub">
          {agent.allowed ? t('coAgentPrice') : brief && t('coSavedOn', { date: day(brief.createdAt) })}
        </span>
        <span className="cx-ico">
          {icon(
            'copy',
            t('coOrderCopy'),
            () => plan && copyTask(t, planText(t, phrase, plan, input.notes)),
          )}
          {brief && writes && icon('trash', t('coRemoveBrief'), remove)}
        </span>
      </div>
      <AgentStart start={agent} />
    </Panel>
  )
}

function planText(t: Translate, phrase: string, plan: Plan, notes?: string) {
  const list = (title: string, lines: string[]) => (lines.length ? ['', title, ...lines] : [])
  return [
    t('coCopyBrief', { phrase }),
    plan.goal,
    ...list(t('coNotes'), notes ? [notes] : []),
    ...list(
      t('coOutline'),
      plan.outline.map(
        ({ heading, level, note }) =>
          (level === 3 ? '  - ' : '- ') + heading + (note ? ' – ' + note : ''),
      ),
    ),
    ...list(
      t('coFacts'),
      plan.facts.map(({ title, text }) => `- ${title}: ${text}`),
    ),
    ...list(
      t('coLinks'),
      plan.linkTargets.map(({ url, anchor }) => `- ${url} (${anchor})`),
    ),
    ...list(
      t('coStillOpen'),
      (plan.missingFacts ?? []).map((question) => '- ' + asked(t, phrase, question)),
    ),
    '',
    t('coCopyRules'),
  ].join('\n')
}

// How often people search for it in each month of the last year.
function useDemand(id: KeywordId | undefined) {
  const { client, site, locale } = usePage()
  const query = useSiteQuery(
    ['content-demand', id],
    (signal) => client.keyword(id!, signal),
    !!id && !!site.modules?.includes('keywords'),
  )
  const row = query.isError ? undefined : query.data?.entry
  const months = (row?.metrics?.value.trend ?? []).slice(-12)
  const most = Math.max(1, ...months.map(({ volume }) => volume))
  const name = (month: string, style: 'long' | 'narrow', back = 0) => {
    const day = new Date(month)
    day.setUTCMonth(day.getUTCMonth() - back)
    return day.toLocaleDateString(locale, { month: style, timeZone: 'UTC' })
  }
  const average = months.reduce((sum, { volume }) => sum + volume, 0) / Math.max(1, months.length)
  // Only a whole year with one clearly stronger month says when a page should be ready.
  const peak =
    months.length === 12 && most >= 1.3 * average
      ? months.find(({ volume }) => volume === most)
      : undefined
  return { months, most, name, peak, query, waiting: query.isPending && query.isFetching }
}

function Demand({ demand }: { demand: ReturnType<typeof useDemand> }) {
  const { t } = usePage()
  const { number } = useFigures()
  const { months, most, name } = demand
  if (demand.query.isError)
    return (
      <div className="cx-demand">
        <LoadProblem query={demand.query} />
      </div>
    )
  if (!months.length)
    return (
      <div className="cx-demand">
        <span className="sub">{t('coDemand')}</span>
        <div className="cx-calm">
          <p>{demand.waiting ? t('loading') : t('coNoDemand')}</p>
        </div>
      </div>
    )
  return (
    <div className="cx-demand">
      <span className="sub">{t('coDemand')}</span>
      <ol>
        {months.map(({ month, volume }) => (
          <li
            key={month}
            className={volume === most ? 'peak' : undefined}
            title={t('coMonthSearches', { month: name(month, 'long'), count: number(volume) })}
          >
            <Share size="height" value={(100 * volume) / most} className="bar" />
            <span aria-hidden="true">{name(month, 'narrow')}</span>
            <span className="sr">
              {t('coMonthSearches', { month: name(month, 'long'), count: number(volume) })}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function Goal({ topic, plan, input }: { topic: Topic; plan: Plan; input: BriefRequest }) {
  const { brief } = topic
  const market = topic.row?.market
  const row =
    market &&
    input.market &&
    market.market === input.market.market &&
    market.language === input.market.language &&
    market.location === input.market.location &&
    market.device === input.market.device
      ? topic.row
      : undefined
  const { t } = usePage()
  const { number, day } = useFigures()
  const demand = useDemand(row?.keywordId)
  const volume = row?.volume ?? plan.volume?.value
  const intent = row?.intent ?? plan.intent?.value
  const origin = (figure: Plan['volume'] | Plan['intent']) => {
    if (!figure) return undefined
    const source =
      figure.source === 'domain_list'
        ? t('klOriginDomains')
        : figure.source === 'research'
          ? t('coFromResearch')
          : t('coFromKeyword')
    return source + ' · ' + day(figure.at)
  }
  const { peak, name } = demand
  const { pageOne } = plan
  const lengths = pageOne?.words
  const cell = (label: string, value: ReactNode, tip?: string) => (
    <div>
      <span title={tip}>{label}</span>
      <b>{value}</b>
    </div>
  )
  const none = <Missing why={missingText(t, 'not_measured')} />
  const facts: Fact[] = [
    {
      ...{ id: 'goal', icon: 'target', tone: 'none' },
      title: brief?.url ? <bdi>{urlPath(brief.url)}</bdi> : t('coNewPage'),
      note: plan.goal,
    },
    ...(input.notes
      ? [
          {
            id: 'notes',
            icon: 'list' as const,
            tone: 'none' as const,
            title: t('coNotes'),
            note: input.notes,
          },
        ]
      : []),
    pageOne
      ? {
          ...{ id: 'first', icon: 'search', tone: 'good' },
          title: t('coComparedPages', { count: pageOne.compared }),
          note: t('coComparedAt', { date: day(pageOne.at) }),
        }
      : {
          ...{ id: 'first', icon: 'search', tone: 'none' },
          title: t('coNotCompared'),
          note: t('coNotComparedText'),
        },
    ...(peak
      ? [
          {
            ...{ id: 'ready', icon: 'clock' as const, tone: 'none' as const },
            title: t('coReadyBy', { month: name(peak.month, 'long', 2) }),
            note: t('coPeak', { month: name(peak.month, 'long') }),
          },
        ]
      : []),
    ...(plan.missingFacts
      ? [
          {
            id: 'open',
            icon: 'list' as const,
            tone: plan.missingFacts.length ? ('warn' as const) : ('good' as const),
            title: plan.missingFacts.length
              ? t('coQuestionsOpen', { count: plan.missingFacts.length })
              : t('coQuestionsDone'),
            note: t('coQuestionsText'),
          },
        ]
      : []),
  ]
  return (
    <>
      <div className="cx-goal">
        {cell(t('coVolume'), volume == null ? none : number(volume), origin(plan.volume))}
        {cell(
          t('coDifficulty'),
          row?.difficulty == null ? (
            none
          ) : (
            <span className={'c-' + ease(row.difficulty)}>{number(row.difficulty)}</span>
          ),
          t('coDifficultyText'),
        )}
        {cell(t('coIntent'), intent ? t(`coIntent_${intent}`) : none, origin(plan.intent))}
        {cell(
          t('coUsualLength'),
          lengths ? (
            <>
              {number(lengths.lowest)}–{number(lengths.highest)} <small>{t('coWordUnit')}</small>
            </>
          ) : (
            <Missing why={t('coNotCompared')} />
          ),
          t('coUsualLengthText'),
        )}
      </div>
      <Demand demand={demand} />
      <Facts items={facts} />
    </>
  )
}

function Outline({ plan, results }: { plan: Plan; results: ReturnType<typeof useComparison> }) {
  const { t } = usePage()
  const { number, day } = useFigures()
  const { outline, pageOne } = plan
  const locked = useLocked(results.state === 'locked')
  if (!outline.length && results.failed) return <LoadProblem query={results.failed} />
  if (!outline.length && results.state === 'loading') return <Loading label={t('loading')} />
  if (!outline.length && results.empty && results.measuredAt)
    return (
      <EmptyState
        state="empty"
        backdrop={<GhostFacts />}
        title={t('coWhatBelongs')}
        note={t('coEmptyResults', { date: day(results.measuredAt) })}
      />
    )
  if (!outline.length)
    return (
      <EmptyState
        state={
          results.state === 'running'
            ? 'running'
            : results.state === 'locked'
              ? 'locked'
              : results.state === 'offer'
                ? 'start'
                : 'empty'
        }
        backdrop={<GhostFacts />}
        title={t(results.state === 'running' ? 'coReadingResults' : 'coWhatBelongs')}
        note={t(
          results.state === 'running'
            ? 'coKeepWorking'
            : results.state === 'stored' || results.state === 'done'
              ? 'coNoQuestions'
              : 'coOutlineText',
        )}
        action={<CompareAction compare={results} />}
        fine={<CompareTerms compare={results} />}
        ask={locked.ask}
      />
    )
  return (
    <>
      <ol className="cx-out">
        {outline.map(({ heading, level, note, covered }, i) => (
          <li key={i} className={level === 3 ? 'sub-level' : undefined}>
            <span>
              {heading}
              {note && <small className="sub"> – {note}</small>}
            </span>
            {/* Only what the stored comparison really counted. */}
            {covered !== null && pageOne && (
              <span
                className="from"
                title={t('coCoveredText', { count: covered, total: pageOne.compared })}
              >
                <Icon name="search" />
                {t('coOfTotal', { value: covered, total: pageOne.compared })}
              </span>
            )}
          </li>
        ))}
      </ol>
      <p className="cx-say cx-below">
        {plan.outlineFrom === 'questions' && t('coFromQuestions') + ' '}
        {pageOne?.words &&
          t('coLengthHint', {
            from: number(pageOne.words.lowest),
            to: number(pageOne.words.highest),
          })}
      </p>
    </>
  )
}

// Without questions from the search results the only one is about the topic itself.
const asked = (t: Translate, phrase: string, question: string) =>
  normalize(question) === normalize(phrase) ? t('coAskGeneral', { phrase }) : question

function Known({ phrase, plan }: { phrase: string; plan: Plan }) {
  const { t, site, openSite } = usePage()
  const { day } = useFigures()
  const { facts, missingFacts } = plan
  // Nothing known and nothing asked but the topic itself: the field below is the way in.
  const bare = missingFacts?.every((question) => normalize(question) === normalize(phrase))
  if (!facts.length && bare !== false)
    return (
      <EmptyState
        state="empty"
        backdrop={<GhostFacts />}
        title={t(missingFacts === null ? 'coFactsHidden' : 'coFactsNone')}
        note={t(missingFacts === null ? 'coNoRight' : 'coFactsNoneText')}
      />
    )
  const items: Fact[] = [
    ...facts.slice(0, 8).map((fact) => ({
      ...{ id: fact.documentId, icon: 'done' as const, tone: 'good' as const },
      title: fact.title,
      note: fact.text.length > 160 ? fact.text.slice(0, 159) + '…' : fact.text,
      value: <span className="sub">{day(fact.updatedAt)}</span>,
    })),
    ...(missingFacts ?? []).slice(0, Math.max(3, 8 - facts.length)).map((question) => ({
      ...{ id: 'open ' + question, icon: 'edit' as const, tone: 'warn' as const },
      title: asked(t, phrase, question),
      note: t('coStillMissing'),
    })),
  ]
  return (
    <div className="cx-stack">
      <Facts items={items} />
      {facts.length > 8 && site.modules?.includes('knowledge') && (
        <div className="cx-hint">
          <span className="grow">{t('coMoreFacts', { count: facts.length - 8 })}</span>
          <Button icon="book" onClick={() => openSite(site, '/wissen')}>
            {t('coOpenKnowledge')}
          </Button>
        </div>
      )}
    </div>
  )
}

function Targets({ plan: { linkTargets } }: { plan: Plan }) {
  const { t } = usePage()
  if (!linkTargets.length)
    return (
      <EmptyState
        state="empty"
        backdrop={<GhostFacts />}
        title={t('coNoTargets')}
        note={t('coNoTargetsText')}
      />
    )
  return (
    <Facts
      items={linkTargets.slice(0, 8).map(({ url, title, anchor }) => ({
        ...{ id: url, icon: 'right', tone: 'none' },
        title: <bdi>{urlPath(url)}</bdi>,
        note: title,
        value: <span className="sub">{t('coQuoted', { phrase: anchor })}</span>,
      }))}
    />
  )
}

// A missing fact is entered right here, one question at a time.
function Question({ phrase, plan }: { phrase: string; plan: Plan }) {
  const { t, site } = usePage()
  const api = useContentApi()
  const changed = useContentChanged()
  const command = useCommand('content-fact')
  const [at, setAt] = useState(0)
  const [text, setText] = useState('')
  const questions = plan.missingFacts ?? []
  const question = questions[at % Math.max(1, questions.length)]
  useEffect(() => setText(''), [question])
  if (!question || !site.canStart || !site.modules?.includes('knowledge')) return null
  const general = normalize(question) === normalize(phrase)
  const save = () =>
    command.run(
      () => api.fact({ keyword: phrase, ...(!general && { question }), text: text.trim() }),
      ({ confirmed }) => {
        changed()
        announce({ text: t(confirmed ? 'coRemembered' : 'coProposed') })
      },
    )
  return (
    <form
      className="cx-ask"
      onSubmit={(event) => {
        event.preventDefault()
        if (text.trim()) save()
      }}
    >
      <Icon name="edit" />
      <Field
        type="text"
        label={asked(t, phrase, question)}
        value={text}
        change={setText}
        maxLength={3000}
        placeholder={t('coAnswerHint')}
        disabled={command.pending}
        optional
      />
      <Button type="submit" disabled={!text.trim() || command.pending}>
        {t('coRemember')}
      </Button>
      {questions.length > 1 && (
        <Button
          type="button"
          variant="ghost"
          className="icon-only"
          icon="right"
          title={
            t('coNextQuestion') +
            ' · ' +
            t('coQuestionOf', { value: (at % questions.length) + 1, total: questions.length })
          }
          aria-label={t('coNextQuestion')}
          onClick={() => setAt(at + 1)}
        />
      )}
      {command.problem}
    </form>
  )
}
