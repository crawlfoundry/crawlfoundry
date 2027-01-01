import { useState, type ReactNode } from 'react'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import { ScorePart, type Opportunity, type StepAction } from '@crawlfoundry/contracts/agent/content'
import {
  ActionMenu,
  Button,
  Icon,
  Loading,
  Notice,
  PageHeader,
  Panel,
  urlPath,
  type Crumb,
} from '@crawlfoundry/ui'
import { plannable, useContentActions, useContentRights } from './content-actions.ts'
import { useComparisonEntry } from './content-comparison-entry.ts'
import { gone, useOpportunities, usePageScore } from './content-api.ts'
import { useComparison } from './content-compare.tsx'
import { Course, type Insight } from './content-course.tsx'
import { Evidence } from './content-evidence.tsx'
import { Hero } from './content-hero.tsx'
import { nextText, useFigures } from './content-parts.tsx'
import { PageQueries } from './content-queries.tsx'
import { SearchProblem, useSearchSource } from './content-search-source.tsx'
import { CurrentGoogleAiPage } from './search-ai.tsx'
import { useSearchData } from './content-source.tsx'
import { AgentStart, useAgentStart } from './content-start.tsx'
import { StepsPanel } from './content-steps.tsx'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { AuditStart } from './first-audit-crawl.tsx'
import { useStartState } from './start.tsx'

type View = 'score' | 'leistung' | 'history'
// The list knows the title already, so the head never changes while the page loads.
const titles = new Map<string, string>()
export const rememberTitle = (row: Opportunity) => {
  if (row.pageId && row.title) titles.set(row.pageId, row.title)
}

export function ContentPage({ pageId, area }: { pageId: UrlId; area: Crumb }) {
  const { t, site, search, path, href, go, openSite } = usePage()
  const compareQuestion = useComparisonEntry()
  const { day } = useFigures()
  const { tasks, writes } = useContentRights()
  const start = useStartState()
  const actions = useContentActions()
  const scoreQuery = usePageScore(pageId)
  const list = useOpportunities({ scope: 'all', pageId, limit: 1 })
  const insight = usePageInsight(pageId, scoreQuery.data?.auditId)
  const source = useSearchSource()
  const score = scoreQuery.data
  const row = list.data?.items[0]
  const view: View =
    search.ansicht === 'leistung' || search.ansicht === 'history' ? search.ansicht : 'score'
  const at = (id: View): Search => ({
    site: site.workspaceId,
    url: pageId,
    ...(id !== 'score' && { ansicht: id }),
  })
  const known = row?.title ?? titles.get(pageId)
  const title = known ?? (score ? urlPath(score.url) : t('coPage'))
  const answer = insight?.page.status
  // An imported page has no answer to judge, but it was read.
  const dead = insight && (answer == null ? !insight.page.facts : answer >= 400)
  function careStep() {
    if (!row?.careAction || row.next || row.left) return null
    return (
      <Panel title={t('coSteps')}>
        <div className="cx-fill cx-calm">
          <b>{nextText(t, row)}</b>
          {tasks && (
            <Button
              disabled={!plannable(row) || actions.command.pending}
              onClick={() => actions.plan(pageId, row.careAction)}
            >
              {t('coPlan')}
            </Button>
          )}
        </div>
      </Panel>
    )
  }
  const stand = [
    score && t('coPagesAt', { date: day(score.at) }),
    list.data?.period && t('coClicksTo', { date: day(list.data.period.to) }),
  ].filter(Boolean)
  return (
    <>
      <PageHeader<View>
        title={title}
        trail={[area]}
        tabs={{
          label: t('coViews'),
          selected: view,
          items: [
            { id: 'score', label: t('coScore') },
            { id: 'leistung', label: t('coQueries') },
            { id: 'history', label: t('coCourse') },
          ],
          change: (id) => go(path, at(id)),
          href: (id) => href(path, at(id)),
        }}
        actions={
          <>
            {score && (
              <a
                className="btn icon-only"
                href={score.url}
                target="_blank"
                rel="noreferrer"
                title={t('coOpenAddress', { page: urlPath(score.url) })}
                aria-label={t('coOpenAddress', { page: urlPath(score.url) })}
              >
                <Icon name="external" />
              </a>
            )}
            {writes && <AuditStart state={start} icon={t('coCheckPage')} />}
            {score && (
              <ActionMenu
                label={t('coMore')}
                items={[
                  ...(writes
                    ? [
                        {
                          id: 'compare',
                          label: t('cmOpen'),
                          icon: 'checked' as const,
                          act: () =>
                            go(path, { site: site.workspaceId, coView: 'compare', url: pageId }),
                        },
                        ...(compareQuestion
                          ? [
                              {
                                id: 'comparison',
                                label: t('cvOpen'),
                                icon: 'compare' as const,
                                act: () =>
                                  compareQuestion({ phrase: row?.keyword ?? '', own: score.url }),
                              },
                            ]
                          : []),
                      ]
                    : []),
                  ...(tasks && row && plannable(row)
                    ? [
                        {
                          id: 'plan',
                          label: t('coPlan'),
                          icon: 'plus' as const,
                          act: () => actions.plan(pageId, row.careAction),
                        },
                      ]
                    : []),
                  ...(writes && row
                    ? [
                        {
                          id: 'leave',
                          label: t(row.left ? 'coTakeUp' : 'coLeave'),
                          icon: 'done' as const,
                          act: () => actions.decide([pageId], row.left ? 'open' : 'leave'),
                        },
                      ]
                    : []),
                  {
                    id: 'audit',
                    label: t('coOpenAudit'),
                    icon: 'audit',
                    act: () =>
                      openSite(site, '/audit', {
                        ...{ ansicht: 'urls', report: score.auditId, url: pageId },
                        auditDetail: 'findings',
                      }),
                  },
                ]}
              />
            )}
          </>
        }
      />
      {actions.command.problem}
      {gone(scoreQuery.error) ? (
        <Notice
          title={t('notAvailable')}
          description={t('coPageGone')}
          tone="amber"
          action={<Button onClick={area.open}>{t('coBack')}</Button>}
        />
      ) : scoreQuery.isError ? (
        <LoadProblem query={scoreQuery} />
      ) : !score ? (
        <Loading label={t('loading')} />
      ) : (
        <>
          <SearchProblem search={source} />
          <CurrentGoogleAiPage state={source.state} address={score.url} />
          {dead && (
            <section className="panel cx-err" role="status">
              <Icon name="error" />
              <span className="grow">
                <b>{t('coDead')}</b>{' '}
                {t(answer ? 'coDeadStatus' : 'coDeadSilent', { status: answer ?? '' })}
              </span>
            </section>
          )}
          {view === 'score' ? (
            <Assessment
              key={pageId + ' ' + score.at}
              {...{ score, row, title }}
              waiting={list.isPending}
              care={careStep()}
              page={insight?.page ?? null}
            />
          ) : view === 'leistung' ? (
            <Queries key={pageId} {...{ score, row }} />
          ) : (
            <Course key={pageId} {...{ score, row, insight }} />
          )}
          {view !== 'leistung' && stand.length > 0 && <p className="cx-stand">{stand.join(', ')}</p>}
        </>
      )}
    </>
  )
}

// What the last audits kept about this page. Without them only the proofs of the score are left.
function usePageInsight(pageId: UrlId, auditId: AuditId | undefined): Insight | undefined {
  const { client } = usePage()
  const query = useSiteQuery(
    ['content-insight', auditId, pageId],
    async (signal) => {
      if (!auditId) return undefined
      const found = await client.insights(auditId, { part: 'page', focus: pageId }, signal)
      return found.part === 'page' && found.page.urlId === pageId ? found : undefined
    },
    !!auditId,
  )
  return query.data
}

function useStoredSearch() {
  const { site } = usePage()
  return useSearchData(site.latest)
}

type Shown = Pick<Parameters<typeof PageQueries>[0], 'score' | 'row'>
function Queries({ score, row }: Shown) {
  return <PageQueries {...{ score, row }} data={useStoredSearch()} />
}

function Assessment({
  score,
  row,
  title,
  waiting,
  page,
  care,
}: Shown & { title: string; waiting: boolean; page: Insight['page'] | null; care: ReactNode }) {
  const { search, go, path } = usePage()
  const agent = useAgentStart()
  const data = useStoredSearch()
  const [chosen, choose] = useState<ReadonlySet<StepAction>>(
    () => new Set(score.steps.map(({ action }) => action)),
  )
  const [asked, ask] = useState<string>()
  const compare = useComparison(asked ?? (waiting ? undefined : (row?.keyword ?? null)), score.url)
  const part = ScorePart.safeParse(search.coPart).data ?? 'topics'
  const proof = score.parts.find((entry) => entry.part === part)
  return (
    <>
      <Hero
        {...{ score, row, chosen, part }}
        choose={(coPart) => go(path, { ...search, coPart }, true)}
      />
      <div className="cx-cols wide">
        {proof && <Evidence {...{ score, page, row, data, compare, ask }} part={proof} />}
        {care || <StepsPanel {...{ score, row, title, chosen, choose, agent }} />}
      </div>
      <AgentStart start={agent} />
    </>
  )
}
