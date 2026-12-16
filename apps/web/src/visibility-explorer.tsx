import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Badge, Button, Dialog, Field, Heading, Icon, Notice, Panel, Select } from '@crawlfoundry/ui'
import { Prompt } from '@crawlfoundry/contracts/documents'
import type {
  Exploration,
  ExplorationQuote,
  VisibilityOffer,
  VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import { usePage, useSessionPage } from './context.ts'
import { translator } from './messages.ts'
import { marketNames } from './keyword-dialogs.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { decimal, euro, usd } from './order-money.tsx'
import { RequestError, workspaceApi } from './api.ts'
import { summary } from './visibility-data.ts'
import { AddPrompt } from './visibility-editor.tsx'
import { useVisibility } from './visibility-query.ts'

type LocaleChoice = Pick<Prompt, 'market' | 'language'>
type Choose = (value: string, locale?: LocaleChoice) => void

function LocaleSelect({
  value,
  change,
}: {
  value: LocaleChoice
  change: (value: LocaleChoice) => void
}) {
  const { t, locale } = usePage()
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const options = marketNames(locale).flatMap(({ value: market, label }) =>
    Prompt.shape.language.options.map((language) => ({
      market,
      language,
      value: market + '-' + language,
      label: label + ' · ' + (languages.of(language) ?? language),
    })),
  )
  return (
    <Select
      label={t('visMarketAndLanguage')}
      value={value.market + '-' + value.language}
      options={options}
      change={(key) => {
        const match = options.find((o) => o.value === key)
        if (match) change({ market: match.market, language: match.language })
      }}
    />
  )
}

function Idea({
  text,
  choose,
  children,
  example = false,
}: {
  text: string
  choose: () => void
  children: ReactNode
  example?: boolean
}) {
  return (
    <Button variant="row" icon={example ? 'search' : undefined} onClick={choose}>
      <span>
        <bdi>{text}</bdi>
        <span className="sub">{children}</span>
      </span>
      <Icon name="next" />
    </Button>
  )
}
function Examples({ choose }: { choose: Choose }) {
  const { t } = useSessionPage()
  return (
    <Panel title={t('visTry')} tools={<span className="sub">{t('visExample')}</span>}>
      <div className="feature-list">
        <Idea example text={t('visBike')} choose={() => choose(t('visBike'))}>
          {t('visAdvice')}
        </Idea>
        <Idea example text={t('visShop')} choose={() => choose(t('visShop'))}>
          {t('visLocal')}
        </Idea>
        <Idea example text={t('visLease')} choose={() => choose(t('visLease'))}>
          {t('visTopic')}
        </Idea>
      </div>
    </Panel>
  )
}

function SampleSuggestions({ choose }: { choose: Choose }) {
  const { t } = useSessionPage()
  return (
    <Panel
      title={t('visWebsiteIdeas')}
      tools={
        <Badge icon="eye" tone="blue">
          {t('msExampleSite')}
        </Badge>
      }
    >
      <div className="feature-list">
        <Idea text={t('visTestBike')} choose={() => choose(t('visTestBike'))}>
          <Badge tone="teal">{t('visTop', { rank: 1 })}</Badge>
          {t('visRankings')}
        </Idea>
        <Idea text={t('visDealer')} choose={() => choose(t('visDealer'))}>
          <Badge tone="amber">{t('visCompetitor')}</Badge>
          {t('visDatabase')}
        </Idea>
        <Idea text={t('visGravel')} choose={() => choose(t('visGravel'))}>
          <Badge tone="teal">{t('visTestSource')}</Badge>
          {t('visMagazine')}
        </Idea>
      </div>
    </Panel>
  )
}

const ideas = { order: 'volume', desc: true, page: 1 } as const
function Suggestions({ choose }: { choose: Choose }) {
  const { t, client, site } = usePage()
  const prompts = useVisibility({ page: 1 })
  const terms = useSiteQuery(['library', ideas], async (signal) => {
    const report = await client.library(ideas, signal)
    if (report.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return report
  })
  return (
    <ResultPanel query={terms}>
      {(data) =>
        data.items.length ? (
          <Panel title={t('visWebsiteIdeas')}>
            <div className="feature-list">
              {data.items.slice(0, 3).map((row) => {
                const text = row.phrase.endsWith('?')
                  ? row.phrase
                  : translator(row.language)('visExampleFrom', { topic: row.phrase })
                const rank = row.position?.organic
                return (
                  <Idea
                    key={row.id}
                    text={text}
                    choose={() => choose(text, { market: row.market, language: row.language })}
                  >
                    {rank !== undefined && rank !== null && (
                      <Badge tone="teal">{t('visTop', { rank })}</Badge>
                    )}
                    {t(rank ? 'visRankings' : 'visDatabase')} · {row.market} ·{' '}
                    {row.language.toUpperCase()}
                  </Idea>
                )
              })}
            </div>
          </Panel>
        ) : (
          <ResultPanel query={prompts}>
            {(report) =>
              report.total || data.total ? (
                <Panel title={t('visWebsiteIdeas')}>
                  <Notice title={t('visEmptyIdeas')} icon="search" />
                </Panel>
              ) : (
                <SampleSuggestions choose={choose} />
              )
            }
          </ResultPanel>
        )
      }
    </ResultPanel>
  )
}

function MatchingPrompts({ text }: { text: string }) {
  const { t, site, openSite } = usePage()
  const query = useVisibility({ page: 1, text })
  return (
    <ResultPanel query={query}>
      {(report) =>
        report.questions.length ? (
          <Panel title={t('visStoredMatches')}>
            <div className="feature-list">
              {report.questions.slice(0, 5).map((q) => {
                const stats = summary(report.observations.filter((o) => o.prompt === q.id))
                return (
                  <Idea
                    key={q.id}
                    text={q.body.text}
                    choose={() => openSite(site, '/ki/prompts', { entry: q.id, origin: 'research' })}
                  >
                    {q.body.brand} · {q.body.market} · {q.body.language.toUpperCase()} ·{' '}
                    {stats.total
                      ? t('visHits', { shown: stats.mentions, total: stats.total })
                      : t('visEmptyAnswers')}
                  </Idea>
                )
              })}
            </div>
          </Panel>
        ) : null
      }
    </ResultPanel>
  )
}

function ExplorationResultPanel({
  exploration,
  busy,
  onSave,
  onOpenSaved,
}: {
  exploration: Exploration
  busy: boolean
  onSave: (exploration: Exploration) => void
  onOpenSaved: (promptId: string) => void
}) {
  const { t, locale } = usePage()
  return (
    <Panel
      title={t('visExploreResults')}
      tools={
        <div className="feature-row">
          <Badge tone={exploration.state === 'completed' ? 'teal' : 'amber'}>
            {exploration.chargedCents !== null
              ? `${t('visChargedAmount')}: ${euro(exploration.chargedCents, locale)}`
              : t('visPendingAmount', { amount: euro(exploration.maximumCents, locale) })}
          </Badge>
          {exploration.savedPromptId ? (
            <Button onClick={() => onOpenSaved(exploration.savedPromptId!)}>
              {t('visSavedToPrompt')}
            </Button>
          ) : (
            <Button
              disabled={busy || !exploration.results.some((r) => r.state === 'completed')}
              onClick={() => onSave(exploration)}
            >
              {t('visSaveToPrompt')}
            </Button>
          )}
        </div>
      }
    >
      <div className="feature-pad stack">
        <div>
          <strong>
            <bdi>{exploration.text}</bdi>
          </strong>
          <div className="sub">
            {exploration.brand} · {exploration.market} · {exploration.language.toUpperCase()}
          </div>
        </div>
        <div className="data-columns">
          {exploration.results.map((item) => (
            <Panel
              key={item.provider}
              title={`${item.label} · ${item.model}`}
              tools={
                <Badge tone={item.mentioned ? 'teal' : item.state === 'completed' ? 'blue' : 'amber'}>
                  {item.state === 'completed'
                    ? t(item.mentioned ? 'visYes' : 'visNo')
                    : t(item.state === 'unresolved' ? 'visRunUnresolved' : 'visRunUnavailable')}
                </Badge>
              }
            >
              <div className="feature-pad stack compact">
                <div className="feature-row">
                  <Badge tone={item.cited ? 'teal' : 'amber'}>
                    {t(item.cited ? 'visCited' : 'visNotCited')}
                  </Badge>
                  <span className="sub">
                    {item.chargedCents !== null
                      ? euro(item.chargedCents, locale)
                      : t('visPendingAmount', { amount: euro(item.maximumCents, locale) })}
                  </span>
                </div>
                {item.response && (
                  <p>
                    <bdi>{item.response}</bdi>
                  </p>
                )}
                {item.brands.length > 0 && (
                  <div className="stack compact">
                    <strong className="sub">{t('visBrandsDetected')}</strong>
                    <div className="actions">
                      {item.brands.map((b) => (
                        <Badge
                          key={b}
                          tone={b.toLowerCase() === exploration.brand.toLowerCase() ? 'teal' : 'blue'}
                        >
                          {b}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}
                {item.citations.length > 0 && (
                  <div className="stack compact">
                    <strong className="sub">{t('visCitations')}</strong>
                    {item.citations.map((u) => (
                      <span className="sub" key={u}>
                        {u}
                      </span>
                    ))}
                  </div>
                )}
                {item.sources.length > 0 && (
                  <div className="stack compact">
                    <strong className="sub">{t('visSources')}</strong>
                    {item.sources.map((u) => (
                      <span className="sub" key={u}>
                        {u}
                      </span>
                    ))}
                  </div>
                )}
                {item.followUps.length > 0 && (
                  <div className="stack compact">
                    <strong className="sub">{t('visFollow')}</strong>
                    {item.followUps.map((f) => (
                      <span className="sub" key={f}>
                        {f}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </Panel>
          ))}
        </div>
      </div>
    </Panel>
  )
}

function defaultProviders(offers: readonly VisibilityOffer[]): VisibilityProvider[] {
  const real = offers.filter((o) => o.paid).map((o) => o.provider)
  if (real.length) return real
  return offers.slice(0, 1).map((o) => o.provider)
}

function Explorer({ initial }: { initial?: LocaleChoice }) {
  const { site, t, data, locale, generation, openSite } = useSessionPage()
  const queryClient = useQueryClient()
  const [choice, change] = useState<LocaleChoice | undefined>(initial)
  const [value, setValue] = useState('')
  const [adding, setAdding] = useState(false)
  const global = !initial
  const writableSites = data.sites.filter(
    (target) => target.canStart && target.modules?.includes('visibility'),
  )
  const [destId, setDestId] = useState('')
  const targetSite = global
    ? (writableSites.find((s) => s.workspaceId === destId) ?? writableSites[0])
    : site?.canStart
      ? site
      : undefined
  const writable = global ? writableSites.length > 0 : Boolean(site?.canStart)

  const defaultBrand = targetSite ? (targetSite.domain.split('.')[0] ?? targetSite.domain) : ''
  const [brandInput, setBrandInput] = useState(defaultBrand)
  const brand = (brandInput || defaultBrand).trim()

  const statusQuery = useQuery({
    queryKey: ['visibility-explorer', generation, targetSite?.workspaceId, targetSite?.revision],
    enabled: Boolean(targetSite),
    queryFn: async ({ signal }) => {
      if (!targetSite) throw new RequestError('proxy')
      return workspaceApi(data.identity.session, targetSite).visibilityRuns(
        { action: 'explorer-status' },
        signal,
      )
    },
  })

  const offers = statusQuery.data?.offers ?? []
  const explorations = statusQuery.data?.explorations ?? []
  const [selectedProviders, setSelectedProviders] = useState<VisibilityProvider[] | null>(null)
  const activeProviders = (selectedProviders ?? defaultProviders(offers)).filter((p) =>
    offers.some((o) => o.provider === p),
  )

  const [quote, setQuote] = useState<ExplorationQuote | null>(null)
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const [activeExploration, setActiveExploration] = useState<Exploration | null>(null)
  const command = useCommand()

  const phrasing = choice ? translator(choice.language) : t
  const choose: Choose = (text, settings) => {
    setValue(text)
    if (settings && !global) change(settings)
  }
  const text = value.trim()
  const suggestions = !global && site?.modules?.includes('keywords')
  const shownExploration = activeExploration ?? explorations[0] ?? null
  const busy = command.pending || command.retryable

  function toggleProvider(provider: VisibilityProvider) {
    const base = activeProviders
    const exists = base.includes(provider)
    const next = exists ? base.filter((p) => p !== provider) : [...base, provider]
    if (next.length) setSelectedProviders(next)
  }

  function requestQuote() {
    if (!targetSite || !text || !brand || !activeProviders.length) return
    const effectiveLocale = choice ?? { market: 'DE' as const, language: locale }
    const api = workspaceApi(data.identity.session, targetSite)
    command.run(
      () =>
        api.visibilityRuns({
          action: 'explorer-quote',
          text,
          brand,
          market: effectiveLocale.market,
          language: effectiveLocale.language,
          providers: activeProviders,
        }),
      (reply) => {
        if (reply.explorationQuote) {
          setRequestId(crypto.randomUUID())
          setQuote(reply.explorationQuote)
        }
      },
    )
  }

  function confirmExploration() {
    if (!targetSite || !quote || !quote.affordable) return
    const api = workspaceApi(data.identity.session, targetSite)
    command.run(
      () =>
        api.visibilityRuns({
          action: 'explorer-run',
          request: requestId,
          text: quote.text,
          brand: quote.brand,
          market: quote.market,
          language: quote.language,
          providers: quote.lines.map((l) => l.provider),
          profiles: quote.lines.map((l) => l.profile),
          maximumCents: quote.totalMaximumCents,
          priceVersion: quote.priceVersion,
          confirmed: true,
        }),
      (reply) => {
        setQuote(null)
        setRequestId(crypto.randomUUID())
        if (reply.exploration) setActiveExploration(reply.exploration)
        queryClient.invalidateQueries({ queryKey: ['visibility-explorer'] }).catch(() => undefined)
      },
    )
  }

  function saveExplorationPrompt(exp: Exploration) {
    if (!targetSite) return
    const api = workspaceApi(data.identity.session, targetSite)
    const title = Array.from(exp.text.replace(/\s+/gu, ' ')).slice(0, 95).join('')
    command.run(
      () =>
        api.visibilityRuns({
          action: 'explorer-save',
          explorationId: exp.id,
          title,
          tracked: true,
        }),
      (reply) => {
        if (reply.exploration) setActiveExploration(reply.exploration)
        queryClient.invalidateQueries({ queryKey: ['visibility-explorer'] }).catch(() => undefined)
        queryClient.invalidateQueries({ queryKey: ['visibility'] }).catch(() => undefined)
      },
    )
  }

  return (
    <div className="stack visibility-report">
      {!global && <Heading title={t('aiExplorer')} subtitle={t('visResearchIntro')} />}
      <div>
        <Panel className="vis-explorer">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (writable) setAdding(true)
            }}
          >
            <Field
              label={t('visInput')}
              placeholder={t('visInputHint')}
              maxLength={1200}
              value={value}
              change={setValue}
            />
            {offers.length > 0 && writable && (
              <div className="feature-row">
                {global && writableSites.length > 1 && targetSite && (
                  <Select
                    label={t('visExploreChooseSite')}
                    value={targetSite.workspaceId}
                    change={(id) => {
                      setDestId(id)
                      setQuote(null)
                    }}
                    options={writableSites.map((s) => ({ value: s.workspaceId, label: s.domain }))}
                  />
                )}
                <Field label={t('visBrand')} maxLength={120} value={brandInput} change={setBrandInput} />
              </div>
            )}
            {offers.length > 0 && writable && (
              <div className="actions">
                {offers.map((item) => {
                  const selected = activeProviders.includes(item.provider)
                  return (
                    <Button
                      key={item.provider}
                      type="button"
                      variant={selected ? 'primary' : 'plain'}
                      aria-pressed={selected}
                      onClick={() => toggleProvider(item.provider)}
                    >
                      {item.label} · {item.model}
                    </Button>
                  )
                })}
              </div>
            )}
            <div className="actions end">
              {choice && <LocaleSelect value={choice} change={change} />}
              {offers.length > 0 && writable && text && brand && (
                <Button
                  type="button"
                  variant="primary"
                  disabled={busy || !activeProviders.length}
                  onClick={requestQuote}
                >
                  {offers.some((o) => activeProviders.includes(o.provider) && o.paid)
                    ? t('visPreviewCost')
                    : t('visAskAssistants')}
                </Button>
              )}
              {writable && (
                <Button
                  variant={adding ? 'plain' : offers.length > 0 && text ? 'plain' : 'primary'}
                  type="submit"
                >
                  {t('visAdd')}
                </Button>
              )}
            </div>
          </form>
        </Panel>
        <p className="sub vis-hint">{t(global ? 'visPrivacy' : 'visNoCalls')}</p>
      </div>
      {command.problem}
      {shownExploration && (
        <ExplorationResultPanel
          exploration={shownExploration}
          busy={busy}
          onSave={saveExplorationPrompt}
          onOpenSaved={(promptId) =>
            targetSite && openSite(targetSite, '/ki/prompts', { entry: promptId, origin: 'research' })
          }
        />
      )}
      {explorations.length > 1 && (
        <Panel title={t('visRecentExplorations')}>
          <div className="feature-list">
            {explorations.slice(0, 5).map((item) => (
              <Button key={item.id} variant="row" onClick={() => setActiveExploration(item)}>
                <span>
                  <bdi>{item.text}</bdi>
                  <span className="sub">
                    {item.brand} · {item.results.length} {t('visModels')} ·{' '}
                    {item.chargedCents !== null
                      ? euro(item.chargedCents, locale)
                      : euro(item.maximumCents, locale)}
                  </span>
                </span>
                <Icon name="next" />
              </Button>
            ))}
          </div>
        </Panel>
      )}
      <div className={'vis-ideas' + (suggestions ? ' data-columns' : '')}>
        <Examples choose={choose} />
        {suggestions && <Suggestions choose={choose} />}
      </div>
      {text && !global && text.length <= 200 && <MatchingPrompts text={text} />}
      {text && text.length < 250 && !text.includes('?') && (
        <Panel title={t('visQuestionIdeas')} tools={<Badge>{t('visTemplate')}</Badge>}>
          <div className="feature-list">
            {(['visQuestionAdvice', 'visQuestionPrice', 'visQuestionCompare'] as const).map((key) => {
              const question = phrasing(key, { topic: text })
              return (
                <Button key={key} variant="row" icon="plus" onClick={() => setValue(question)}>
                  {question}
                </Button>
              )
            })}
          </div>
        </Panel>
      )}
      {quote && targetSite && (
        <Dialog
          title={t('visAskAssistants')}
          closeLabel={t('close')}
          close={() => {
            if (!command.pending) {
              command.clear()
              setQuote(null)
            }
          }}
        >
          <div className="stack">
            <strong className="data-heading">{quote.text}</strong>
            <span>
              {quote.brand} · {quote.market} · {quote.language.toUpperCase()} · {targetSite.domain}
            </span>
            <dl className="details">
              {quote.lines.map((line) => (
                <div key={line.provider} className="feature-row split">
                  <dt>
                    {line.label} ({line.model}){' '}
                    <Badge tone={line.webSearch ? 'teal' : 'amber'}>
                      {t(line.webSearch ? 'visWebSearchOn' : 'visWebSearchOff')}
                    </Badge>
                  </dt>
                  <dd>{line.paid ? `max. ${euro(line.maximumCents, locale)}` : euro(0, locale)}</dd>
                </div>
              ))}
              {quote.totalEstimatedUsd && (
                <>
                  <dt>{t('visEstimateUsd')}</dt>
                  <dd>{usd(quote.totalEstimatedUsd, locale)}</dd>
                </>
              )}
              {quote.eurPerUsd && (
                <>
                  <dt>{t('visFxRate')}</dt>
                  <dd>1 USD = {decimal(quote.eurPerUsd, locale)} EUR</dd>
                </>
              )}
              <dt>{t('visMaxTotal')}</dt>
              <dd>
                <strong>{euro(quote.totalMaximumCents, locale)}</strong>
              </dd>
              <dt>{t('visAvailableBalance')}</dt>
              <dd>{euro(quote.availableCents, locale)}</dd>
              {quote.dailyRemainingCents !== null && (
                <>
                  <dt>{t('visDailyCapRemaining')}</dt>
                  <dd>{euro(quote.dailyRemainingCents, locale)}</dd>
                </>
              )}
            </dl>
            <span className="sub">{t('visRunLimits')}</span>
            {!quote.affordable && (
              <Notice
                tone="amber"
                title={t(
                  quote.availableCents < quote.totalMaximumCents ? 'visRunBalance' : 'visRunBudgetLimit',
                )}
              />
            )}
            {command.problem}
            <div className="actions end">
              <Button
                variant="primary"
                icon={command.pending ? 'loading' : 'check'}
                disabled={busy || !quote.affordable}
                onClick={confirmExploration}
              >
                {quote.totalMaximumCents > 0
                  ? t('visRunConfirmPaid', { amount: euro(quote.totalMaximumCents, locale) })
                  : t('visRunConfirm')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {adding && writable && (
        <AddPrompt global={global} text={text} preset={choice} close={() => setAdding(false)} />
      )}
    </div>
  )
}

function SiteExplorer() {
  const { site, t } = usePage()
  const query = useSiteOptions()
  return (
    <ResultPanel query={query}>
      {(settings) =>
        settings.workspaceId === site.workspaceId ? (
          <Explorer initial={{ market: settings.market, language: settings.language }} />
        ) : (
          <Notice title={t('notAvailable')} />
        )
      }
    </ResultPanel>
  )
}
export function PromptExplorer({ global = false }: { global?: boolean }) {
  return global ? <Explorer /> : <SiteExplorer />
}
