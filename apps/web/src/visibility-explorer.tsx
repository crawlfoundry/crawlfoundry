import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Field, Icon, PageHeader, Panel } from '@crawlfoundry/ui'
import { explorationAnswers } from '@crawlfoundry/contracts/ai-exploration'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import type { Exploration, VisibilityState } from '@crawlfoundry/contracts/visibility'
import { RequestError, workspaceApi } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { DomainCheck, type FillQuestion } from './domain-check.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { available, language, loadLanguage } from './language.ts'
import { euro } from './order-money.tsx'
import { PromptResult } from './prompt-result.tsx'
import { useSiteOptions } from './site-options.ts'
import { AddPrompt } from './visibility-editor.tsx'
import { directPayer } from './visibility-payer.ts'

const library = { order: 'volume', desc: true, page: 1 } as const
// The strongest saved keywords of the website as ready questions.
function QuestionIdeas({ choose }: { choose: FillQuestion }) {
  const { t, client, site } = usePage()
  const saved = useSiteQuery(
    ['library', library],
    async (signal) => {
      const report = await client.library(library, signal)
      if (report.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      // Without its file an idea is phrased in a language that is here.
      await Promise.allSettled(report.items.slice(0, 3).map((row) => loadLanguage(row.language)))
      return report
    },
    Boolean(site.modules?.includes('keywords')),
  )
  const rows = saved.data?.items.slice(0, 3) ?? []
  if (!rows.length) return null
  return (
    <Panel title={t('visWebsiteIdeas')}>
      <div className="feature-list">
        {rows.map(({ id, phrase, market, language: spoken }) => {
          const question = phrase.endsWith('?')
            ? phrase
            : language(available(spoken))('visExampleFrom', { topic: phrase })
          return (
            <Button
              key={id}
              variant="row"
              onClick={() => choose({ question, brand: null, market, language: spoken })}
            >
              <span>
                <bdi>{question}</bdi>
              </span>
              <Icon name="next" />
            </Button>
          )
        })}
      </div>
    </Panel>
  )
}

// A connected model still answers the questions in the tracking one by one.
function AskInTracking({ place }: { place: Pick<Prompt, 'market' | 'language'> }) {
  const { t, site } = usePage()
  const [adding, setAdding] = useState(false)
  if (!site.canStart) return null
  return (
    <Panel>
      <div className="feature-pad feature-row split">
        <span>{t('tpInstead')}</span>
        <Button icon="plus" onClick={() => setAdding(true)}>
          {t('visAdd')}
        </Button>
      </div>
      {adding && <AddPrompt text="" preset={place} close={() => setAdding(false)} />}
    </Panel>
  )
}

// Questions from before the shared explorer. They stay readable, new ones never
// get here, so the panel leaves once a website has none.
function EarlierQuestions({ open }: { open: (row: Exploration) => void }) {
  const { t, locale, site, data, generation } = usePage()
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState('')
  const search = filter.trim()
  const query = useQuery<VisibilityState>({
    queryKey: ['visibility-explorer', generation, site.workspaceId, site.revision, page, search],
    placeholderData: (previous) => previous,
    refetchInterval: ({ state }) =>
      state.data?.explorations?.some((row) => row.state === 'running') ? 5000 : false,
    queryFn: async ({ signal }) => {
      const found = await workspaceApi(data.identity.session, site).visibilityRuns(
        { action: 'explorer-status', page, ...(search && { search }) },
        signal,
      )
      if (
        found.workspaceId !== site.workspaceId ||
        found.explorations?.some((row) => row.workspaceId !== site.workspaceId)
      )
        throw new RequestError('proxy')
      return found
    },
  })
  if (query.isPending) return null
  const regions = new Intl.DisplayNames(locale, { type: 'region' })
  return (
    <ResultPanel query={query}>
      {({ explorations = [], explorationTotal: total = explorations.length }) =>
        total > 0 || search ? (
          <Panel
            title={t('tpEarlier')}
            tools={
              (total > 20 || filter) && (
                <Field
                  label={t('tpFind')}
                  placeholder={t('tpFind')}
                  maxLength={200}
                  value={filter}
                  change={(value) => {
                    setFilter(value)
                    setPage(1)
                  }}
                />
              )
            }
          >
            <div className="feature-list">
              {explorations.map((row) => {
                const answered = row.results.filter((result) => result.state === 'completed')
                return (
                  <Button key={row.id} variant="row" onClick={() => open(row)}>
                    <span>
                      <bdi>{row.text}</bdi>
                      <span className="sub">
                        {displayDate(row.createdAt, locale)}, {regions.of(row.market)}
                        {answered.length > 0 &&
                          ', ' +
                            t('tpNamedIn', {
                              brand: row.brand,
                              named: answered.filter((result) => result.mentioned).length,
                              count: answered.length,
                            })}
                      </span>
                    </span>
                    <Icon name="next" />
                  </Button>
                )
              })}
              {!explorations.length && <p className="feature-pad sub">{t('tpNoneFound')}</p>}
              <Pages page={page} total={total} limit={20} change={setPage} />
            </div>
          </Panel>
        ) : null
      }
    </ResultPanel>
  )
}

function EarlierQuestion({
  row,
  canBuy,
  close,
}: {
  row: Exploration
  canBuy: boolean
  close: () => void
}) {
  const { t, locale, site, data, openSite } = usePage()
  const queryClient = useQueryClient()
  const command = useCommand()
  const [shown, setShown] = useState(row)
  const api = workspaceApi(data.identity.session, site)
  const busy = command.pending || command.retryable
  const update = (reply: VisibilityState) => {
    const next = reply.exploration ?? reply.explorations?.find(({ id }) => id === shown.id)
    if (next?.workspaceId === site.workspaceId) setShown(next)
    for (const key of ['visibility-explorer', 'feature'])
      queryClient.invalidateQueries({ queryKey: [key] }).catch(() => undefined)
  }
  const track = () =>
    command.run(
      () =>
        api.visibilityRuns({
          action: 'explorer-save',
          explorationId: shown.id,
          title: Array.from(shown.text.replace(/\s+/gu, ' ')).slice(0, 95).join(''),
          tracked: true,
        }),
      update,
    )
  // Only these answers can be looked up again without buying them twice.
  const unsettled = shown.results.some(
    ({ state, provider, via }) =>
      state === 'unresolved' &&
      (via === 'connect' || provider === 'google_ai_overview' || provider === 'google_ai_mode'),
  )
  const direct = shown.maximumCents === 0 && shown.results.some(({ provider }) => provider !== 'local')
  const cost = direct
    ? t(directPayer(shown.results)) + '.'
    : shown.chargedCents === null
      ? t('visPendingAmount', { amount: euro(shown.maximumCents, locale) }) + '.'
      : t('tpPaid', { amount: euro(shown.chargedCents, locale) })
  const { savedPromptId } = shown
  const trackable = site.canStart && shown.results.some(({ state }) => state === 'completed')
  return (
    <>
      <Panel
        title={<bdi>{shown.text}</bdi>}
        tools={
          <>
            {savedPromptId && (
              <Button
                variant="link"
                onClick={() =>
                  openSite(site, '/ki/prompts', { entry: savedPromptId, origin: 'research' })
                }
              >
                {t('tpOpenTracked')}
              </Button>
            )}
            <Button icon="left" onClick={close}>
              {t('tpBack')}
            </Button>
          </>
        }
      >
        <div className="feature-pad feature-row split sub">
          <span>
            {t('tpAsked', {
              date: displayDate(shown.createdAt, locale),
              region: new Intl.DisplayNames(locale, { type: 'region' }).of(shown.market) ?? shown.market,
            })}{' '}
            {cost}
            {unsettled && ' ' + t('tpUnsettled')}
          </span>
          {unsettled && canBuy && (
            <Button
              disabled={busy}
              onClick={() =>
                command.run(
                  () => api.visibilityRuns({ action: 'reconcile', explorationId: shown.id }),
                  update,
                )
              }
            >
              {t('visReconcile')}
            </Button>
          )}
        </div>
      </Panel>
      {command.problem}
      <PromptResult
        answers={explorationAnswers(shown)}
        brand={shown.brand}
        domain={site.domain}
        {...(savedPromptId ? { track: 'done' as const } : trackable && !busy && { track })}
      />
    </>
  )
}

// The shared explorer with the opened website and its market already filled in.
export function PromptExplorer() {
  const { t, site } = usePage()
  const options = useSiteOptions()
  const [earlier, setEarlier] = useState<Exploration | null>(null)
  const row = earlier?.workspaceId === site.workspaceId ? earlier : null
  return (
    <div className="stack">
      <PageHeader title={t('aiExplorer')} />
      {row ? (
        <EarlierQuestion
          key={row.id}
          row={row}
          canBuy={options.data?.canBuy ?? false}
          close={() => setEarlier(null)}
        />
      ) : (
        <ResultPanel query={options}>
          {(settings) => (
            <DomainCheck
              key={site.workspaceId}
              kind="prompt"
              tied
              place={settings}
              below={(fill) => (
                <>
                  {fill ? <QuestionIdeas choose={fill} /> : <AskInTracking place={settings} />}
                  <EarlierQuestions open={setEarlier} />
                </>
              )}
            />
          )}
        </ResultPanel>
      )}
    </div>
  )
}
