import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Field, Icon, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { explorationAnswers } from '@crawlfoundry/contracts/ai-exploration'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import type { Exploration, VisibilityState } from '@crawlfoundry/contracts/visibility'
import { workspaceApi } from './api.ts'
import type { Draft } from './checks-data.ts'
import { displayDate, usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { DomainCheck, type FillQuestion } from './domain-check.tsx'
import type { WebsiteChoice } from './domain-check-form.tsx'
import { ResultPanel } from './feature-state.tsx'
import { useWatchCommand } from './question-watch.tsx'
import { euro } from './order-money.tsx'
import { useOwnModels, type OwnModels } from './own-models.tsx'
import { PromptResult } from './prompt-result.tsx'
import { useSiteOptions } from './site-options.ts'
import { AddPrompt } from './visibility-editor.tsx'
import { shortNames } from './model-names.ts'
import { modelName, useExplorations } from './visibility-explorations.ts'
import { useQuestionIdeas } from './visibility-ideas.ts'
import { directPayer } from './visibility-payer.ts'
import { refusalHints } from './visibility-run-hint.ts'

const refusals = {
  ...refusalHints,
  limit: 'vsGapBusy',
  request: 'vsGapRequest',
  searchFailure: undefined,
} as const

// The strongest saved keywords of the website as ready questions.
function QuestionIdeas({ choose }: { choose: FillQuestion }) {
  const { t } = usePage()
  const ideas = useQuestionIdeas(3)
  if (!ideas.length) return null
  return (
    <Panel title={t('visWebsiteIdeas')}>
      <div className="feature-list">
        {ideas.map(({ id, question, market, language }) => (
          <Button
            key={id}
            variant="row"
            onClick={() => choose({ question, brand: null, market, language })}
          >
            <span>
              <bdi>{question}</bdi>
            </span>
            <Icon name="next" />
          </Button>
        ))}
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
      {adding && <AddPrompt preset={place} close={() => setAdding(false)} />}
    </Panel>
  )
}

// Questions to single models: the own ones and those from before the shared explorer. The panel
// leaves while a website has none.
function EarlierQuestions({ open }: { open: (row: Exploration) => void }) {
  const { t, locale } = usePage()
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState('')
  const search = filter.trim()
  const query = useExplorations(page, search)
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

// Who did not answer, why that may be and the way to ask only them again.
function Silent({ row, models }: { row: Exploration; models: OwnModels }) {
  const { t } = usePage()
  const failed = row.results.filter(
    ({ state, provider }) =>
      state !== 'completed' &&
      state !== 'unresolved' &&
      models.offers?.some((offer) => offer.provider === provider),
  )
  const [first] = failed
  const names = shortNames(row.results.map(modelName))
  if (!first) return null
  const answered = row.results.filter(({ state }) => state === 'completed').length
  const reason = failed.map(({ refusal }) => refusal && refusals[refusal]).find(Boolean)
  return (
    <Panel>
      <Notice
        alert
        tone="red"
        title={
          failed.length === 1
            ? t('omSilent', { model: names[row.results.indexOf(first)]! })
            : t('omSilentMany', { count: failed.length })
        }
        description={[
          reason ? t(reason) : failed.some(({ provider }) => provider === 'local') && t('omServerDown'),
          answered > 0 && t('omOthersHere', { count: answered }),
        ]
          .filter(Boolean)
          .join(' ')}
        action={
          models.mayAsk && (
            <Button
              icon="refresh"
              onClick={() =>
                models.ask(
                  { text: row.text, brand: row.brand, market: row.market, language: row.language },
                  failed.map(({ provider }) => provider),
                )
              }
            >
              {t('omAgain')}
            </Button>
          )
        }
      />
    </Panel>
  )
}

function EarlierQuestion({
  row: shown,
  models,
  change,
  close,
}: {
  row: Exploration
  models: OwnModels
  change: (row: Exploration) => void
  close: () => void
}) {
  const { t, locale, site, data, openSite } = usePage()
  const queryClient = useQueryClient()
  const command = useWatchCommand('explorer-save')
  const [full, setFull] = useState(false)
  const api = workspaceApi(data.identity.session, site)
  const busy = command.pending || command.retryable
  if (shown.state === 'running')
    return (
      <Panel
        title={<bdi>{shown.text}</bdi>}
        tools={
          <Button icon="left" onClick={close}>
            {t('tpBack')}
          </Button>
        }
      >
        <ResultPanel query={models.status}>
          {() => <Loading label={t('omAnswering', { count: shown.results.length })} />}
        </ResultPanel>
      </Panel>
    )
  const update = (reply: VisibilityState) => {
    if (reply.workspaceId !== site.workspaceId) return
    setFull(reply.issue === 'quota')
    const next =
      reply.exploration?.id === shown.id
        ? reply.exploration
        : reply.explorations?.find(({ id }) => id === shown.id)
    if (next?.workspaceId === site.workspaceId) change(next)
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
                onClick={() => openSite(site, '/ki/prompts', { entry: savedPromptId })}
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
          {unsettled && models.mayAsk && (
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
      {full && <Notice alert tone="amber" title={t('visRunQuota')} description={t('tcMakeRoom')} />}
      <Silent row={shown} models={models} />
      <PromptResult
        answers={explorationAnswers({
          ...shown,
          results: shown.results.map((result) => ({ ...result, label: modelName(result) })),
        })}
        failures={shown.results.map(({ refusal }) => refusal && refusals[refusal])}
        brand={shown.brand}
        domain={site.domain}
        {...(savedPromptId ? { track: 'done' as const } : trackable && !busy && { track })}
      />
    </>
  )
}

// The questions of one website: its name and market are filled in, ideas come from its own
// keywords and what was asked for it stands below.
export function SitePrompts({
  begin,
  websites,
  own,
  ask,
}: {
  begin: Partial<Draft>
  websites: WebsiteChoice
  // The models of the website answer instead of the assistants.
  own: boolean
  ask: (own: boolean) => void
}) {
  const { t, site } = usePage()
  const options = useSiteOptions()
  const [opened, open] = useState<Exploration | null>(null)
  const selected = opened?.workspaceId === site.workspaceId ? opened : null
  const waiting = selected?.state === 'running' ? selected.id : undefined
  const models = useOwnModels(open, waiting)
  const latest = models.status.data?.exploration
  const row = waiting && latest?.id === waiting ? latest : selected
  // Whether something was asked before decides where the form stands. After a failure the list below
  // asks again on its own, so only the first answer is waited for.
  if (!models.status.isFetched && !models.status.data) return <Loading label={t('loading')} />
  return (
    <ResultPanel query={options}>
      {(settings) => (
        <DomainCheck
          kind="prompt"
          tied
          begin={begin}
          websites={websites}
          place={settings}
          asking={{ own, show: ask, models }}
          result={
            models.below ??
            (row && (
              <EarlierQuestion
                key={row.id}
                row={row}
                models={models}
                change={open}
                close={() => open(null)}
              />
            ))
          }
          below={(fill) => (
            <>
              {fill ? <QuestionIdeas choose={fill} /> : !own && <AskInTracking place={settings} />}
              <EarlierQuestions open={open} />
            </>
          )}
        />
      )}
    </ResultPanel>
  )
}
