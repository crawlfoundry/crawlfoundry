import './visibility-explorer-layout.css'
import { Pages } from './documents.tsx'
import { Comparison, copy, modelTitle } from './visibility-explorer-comparison.tsx'
import { isLive, promptLimit } from '@crawlfoundry/contracts/visibility'
import { Fragment, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Badge, Button, Dialog, Field, PageHeader, Icon, Notice, Panel, Select } from '@crawlfoundry/ui'
import { Prompt } from '@crawlfoundry/contracts/documents'
import type {
  Exploration,
  ExplorationQuote,
  VisibilityState,
  VisibilityOffer,
  LiveVisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import { displayDate, usePage, useSessionPage } from './context.ts'
import { available, language, loadLanguage, useLanguage } from './language.ts'
import { marketNames } from './keyword-dialogs.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { useExpired } from './evidence.tsx'
import { useSiteOptions } from './site-options.ts'
import { decimal, euro, unitPrice, usd } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { RequestError, workspaceApi } from './api.ts'
import { summary } from './visibility-data.ts'
import { AddPrompt } from './visibility-editor.tsx'
import { useVisibility } from './visibility-query.ts'
import { directPayer } from './visibility-payer.ts'

type LocaleChoice = Pick<Prompt, 'market' | 'language'>
type Choose = (value: string, locale?: LocaleChoice) => void

function LocaleSelect({
  value,
  change,
}: {
  value: LocaleChoice
  change: (value: LocaleChoice) => void
}) {
  const { t, locale } = useSessionPage()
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

function Idea({ text, choose, children }: { text: string; choose: () => void; children: ReactNode }) {
  return (
    <Button variant="row" onClick={choose}>
      <span>
        <bdi>{text}</bdi>
        <span className="sub">{children}</span>
      </span>
      <Icon name="next" />
    </Button>
  )
}
const ideas = { order: 'volume', desc: true, page: 1 } as const
function Suggestions({ choose }: { choose: Choose }) {
  const { t, client, site } = usePage()
  const terms = useSiteQuery(['library', 'ideas', ideas], async (signal) => {
    const report = await client.library(ideas, signal)
    if (report.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    // Without its file an idea is phrased in a language that is here.
    await Promise.allSettled(report.items.map((row) => loadLanguage(row.language)))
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
                  : language(available(row.language))('visExampleFrom', { topic: row.phrase })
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
          // Without saved keywords there are no ideas from the website yet.
          <Panel title={t('visWebsiteIdeas')}>
            <Notice title={t('visEmptyIdeas')} icon="search" />
          </Panel>
        )
      }
    </ResultPanel>
  )
}

function Library({ text, choose }: { text: string; choose: (body: Prompt) => void }) {
  const { t, locale, site, openSite } = usePage()
  const [page, setPage] = useState(1)
  const query = useVisibility({ page, ...(text ? { text } : {}) })
  return (
    <ResultPanel query={query}>
      {(report) => (
        <Panel title={t('visStoredMatches')} tools={<Badge>{report.total}</Badge>}>
          <div className="feature-list">
            {report.questions.map((q) => {
              const stats = summary(report.observations.filter((o) => o.prompt === q.id))
              return (
                <div key={q.id} className="vx-saved">
                  <Idea text={q.body.text} choose={() => choose(q.body)}>
                    {q.body.brand} · {q.body.market} ·{' '}
                    {stats.total
                      ? t('visHits', { shown: stats.mentions, total: stats.total })
                      : t('visEmptyAnswers')}
                  </Idea>
                  <Button
                    variant="plain"
                    icon="next"
                    aria-label={q.title}
                    onClick={() => openSite(site, '/ki/prompts', { entry: q.id, origin: 'research' })}
                  />
                </div>
              )
            })}
            {!report.questions.length && <p className="feature-pad sub">{copy[locale].empty}</p>}
            <Pages page={page} total={report.total} limit={promptLimit} change={setPage} />
          </div>
        </Panel>
      )}
    </ResultPanel>
  )
}

type LiveOffer = VisibilityOffer & { provider: LiveVisibilityProvider }
function defaultProviders(offers: readonly LiveOffer[]): LiveVisibilityProvider[] {
  const real = offers.filter((o) => o.paid).map((o) => o.provider)
  if (real.length) return real
  return offers.slice(0, 1).map((o) => o.provider)
}

function selectedExploration(
  explorations: readonly Exploration[],
  activeExploration: Exploration | null,
  position: number,
) {
  return (
    explorations.find(
      (e) => e.id === activeExploration?.id && (!activeExploration.savedPromptId || e.savedPromptId),
    ) ??
    activeExploration ??
    explorations[position] ??
    explorations[0] ??
    null
  )
}

function useExplorerQuote() {
  const [quote, setQuote] = useState<ExplorationQuote | null>(null)
  const direct = quote?.approval.externalMaximumCents ?? 0
  const expired = useExpired(quote?.approval.expiresAt ?? 0)
  return { quote, setQuote, direct, expired }
}

function Explorer({
  initial,
  destId,
  setDestId,
}: {
  initial?: LocaleChoice
  destId: string
  setDestId: (id: string) => void
}) {
  const { site, t, data, locale, generation, openSite } = useSessionPage()
  const queryClient = useQueryClient()
  const [choice, change] = useState<LocaleChoice | undefined>(initial)
  const [value, setValue] = useState('')
  const [editing, setEditing] = useState(false)
  const [position, setPosition] = useState(0)
  const [adding, setAdding] = useState(false)
  const global = !initial
  const writableSites = data.sites.filter(
    (target) => target.canStart && target.modules?.includes('visibility'),
  )
  const [filter, setFilter] = useState('')
  const c = copy[locale]
  const targetSite = global
    ? (writableSites.find((s) => s.workspaceId === destId) ?? writableSites[0])
    : site?.canStart
      ? site
      : undefined
  const writable = global ? writableSites.length > 0 : Boolean(site?.canStart)

  const defaultBrand = targetSite ? (targetSite.domain.split('.')[0] ?? targetSite.domain) : ''
  const [brandInput, setBrandInput] = useState(defaultBrand)
  const brand = (brandInput || defaultBrand).trim()

  const [historyPage, setHistoryPage] = useState(1)
  const search = filter.trim()
  const statusQuery = useQuery<VisibilityState>({
    queryKey: [
      'visibility-explorer',
      generation,
      targetSite?.workspaceId,
      targetSite?.revision,
      historyPage,
      search,
    ],
    enabled: Boolean(targetSite),
    refetchInterval: (query) =>
      query.state.data?.explorations?.some((e) => e.state === 'running') ? 5000 : false,
    queryFn: async ({ signal }) => {
      if (!targetSite) throw new RequestError('proxy')
      const result = await workspaceApi(data.identity.session, targetSite).visibilityRuns(
        { action: 'explorer-status', page: historyPage, ...(search ? { search } : {}) },
        signal,
      )
      if (
        result.workspaceId !== targetSite.workspaceId ||
        result.explorations?.some((e) => e.workspaceId !== targetSite.workspaceId)
      )
        throw new RequestError('proxy')
      return result
    },
  })

  const offers = (statusQuery.data?.offers ?? []).filter(isLive)
  const explorations = statusQuery.data?.explorations ?? []
  const [selectedProviders, setSelectedProviders] = useState<LiveVisibilityProvider[] | null>(null)
  const activeProviders = (selectedProviders ?? defaultProviders(offers)).filter((p) =>
    offers.some((o) => o.provider === p),
  )

  const { quote, setQuote, direct, expired } = useExplorerQuote()
  const [activeExploration, setActiveExploration] = useState<Exploration | null>(null)
  const command = useCommand()

  const phrasing = useLanguage(choice?.language) ?? t
  const choose: Choose = (text, settings) => {
    setValue(text)
    if (settings && !global) change(settings)
  }
  const text = value.trim()
  const suggestions = !global && site?.modules?.includes('keywords')
  const shownExploration = selectedExploration(explorations, activeExploration, position)
  const total = statusQuery.data?.explorationTotal ?? explorations.length
  function edit(body: Pick<Prompt, 'text' | 'brand' | 'market' | 'language'>) {
    setEditing(true)
    choose(body.text, { market: body.market, language: body.language })
    setBrandInput(body.brand)
  }
  const busy = command.pending || command.retryable

  function toggleProvider(provider: LiveVisibilityProvider) {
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
        if (reply.workspaceId === targetSite.workspaceId && reply.explorationQuote)
          setQuote(reply.explorationQuote)
      },
    )
  }

  function confirmExploration() {
    if (!targetSite || !quote || !quote.affordable || expired) return
    const api = workspaceApi(data.identity.session, targetSite)
    command.run(
      () =>
        api.visibilityRuns({
          action: 'explorer-run',
          request: quote.approval.request,
          approval: quote.approval,
          text: quote.text,
          brand: quote.brand,
          market: quote.market,
          language: quote.language,
          providers: quote.lines.filter(isLive).map((l) => l.provider),
          profiles: quote.lines.map((l) => l.profile),
          maximumCents: quote.totalMaximumCents,
          priceVersion: quote.priceVersion,
          confirmed: true,
        }),
      (reply) => {
        setQuote(null)
        setEditing(false)
        setPosition(0)
        setFilter('')
        setHistoryPage(1)
        if (reply.exploration) setActiveExploration(reply.exploration)
        queryClient.invalidateQueries({ queryKey: ['visibility-explorer'] }).catch(() => undefined)
      },
    )
  }

  function reconcile(exp: Exploration) {
    if (!targetSite || exp.workspaceId !== targetSite.workspaceId) return
    const api = workspaceApi(data.identity.session, targetSite)
    command.run(
      () => api.visibilityRuns({ action: 'reconcile', explorationId: exp.id }),
      (reply) => {
        const result = reply.explorations?.find((row) => row.id === exp.id)
        if (result) setActiveExploration(result)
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

  const current = editing ? null : shownExploration
  function renderCost(row: Exploration) {
    const direct = row.maximumCents === 0 && row.results.some((line) => line.provider !== 'local')
    const checkable = row.results.some(
      (r) =>
        r.state === 'unresolved' &&
        (r.via === 'connect' || r.provider === 'google_ai_overview' || r.provider === 'google_ai_mode'),
    )
    return (
      <>
        {direct
          ? t(directPayer(row.results))
          : row.chargedCents === null
            ? t('visPendingAmount', { amount: euro(row.maximumCents, locale) })
            : euro(row.chargedCents, locale)}{' '}
        {statusQuery.data?.canBuy && checkable && (
          <Button variant="link" disabled={busy} onClick={() => reconcile(row)}>
            {t('visReconcile')}
          </Button>
        )}
      </>
    )
  }
  const regions = new Intl.DisplayNames(locale, { type: 'region' })
  const completed = current?.results.filter((item) => item.state === 'completed') ?? []
  const index = explorations.findIndex((e) => e.id === current?.id)
  const rank = (historyPage - 1) * 20 + index + 1
  function navigate(n: number) {
    setEditing(false)
    setActiveExploration(null)
    setPosition((n - 1) % 20)
    setHistoryPage(Math.ceil(n / 20))
  }
  function renderActions() {
    return current ? (
      <div className="actions">
        {current.savedPromptId ? (
          <Button
            onClick={() =>
              targetSite &&
              openSite(targetSite, '/ki/prompts', { entry: current.savedPromptId!, origin: 'research' })
            }
          >
            {t('visSavedToPrompt')}
          </Button>
        ) : (
          <Button
            icon="plus"
            disabled={busy || !current.results.some((r) => r.state === 'completed')}
            onClick={() => saveExplorationPrompt(current)}
          >
            {c.track}
          </Button>
        )}
        <Button
          variant="primary"
          icon="plus"
          onClick={() => {
            setValue('')
            setEditing(true)
          }}
        >
          {c.newQuestion}
        </Button>
      </div>
    ) : editing && shownExploration ? (
      <Button icon="left" onClick={() => setEditing(false)}>
        {c.back}
      </Button>
    ) : null
  }
  const actions = renderActions()
  function renderEditor() {
    return (
      <>
        <div>
          <Panel className="query-box vis-explorer">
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
                change={(value) => {
                  setEditing(true)
                  setValue(value)
                }}
              />
              {writable && (
                <div className="feature-row">
                  {global && writableSites.length > 1 && targetSite && (
                    <Select
                      label={t('visExploreChooseSite')}
                      value={targetSite.workspaceId}
                      change={(id) => {
                        setDestId(id)
                        setQuote(null)
                      }}
                      options={writableSites.map((s) => ({
                        value: s.workspaceId,
                        label: s.domain,
                      }))}
                    />
                  )}
                  <Field
                    type="text"
                    optional
                    label={t('visBrand')}
                    maxLength={120}
                    value={brandInput}
                    change={setBrandInput}
                  />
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
                        variant="plain"
                        aria-pressed={selected}
                        onClick={() => toggleProvider(item.provider)}
                      >
                        {modelTitle(item)} · {item.payer && t(directPayer([item]))} max.{' '}
                        {euro(item.externalMaximumCents ?? item.maximumCents, locale)}
                      </Button>
                    )
                  })}
                </div>
              )}
              <div className="actions end">
                <p className="sub vis-hint">
                  {offers.length
                    ? c.hint
                    : statusQuery.data
                      ? t('visLocalOff')
                      : writable
                        ? t('loading')
                        : t('visNoCalls')}
                </p>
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
        </div>
        {suggestions && (
          <div className="vis-ideas">
            <Suggestions choose={choose} />
          </div>
        )}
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
      </>
    )
  }

  function renderQuote() {
    return (
      quote &&
      targetSite && (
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
            {quote.totalMaximumCents > 0 && <span>{c.payer}</span>}
            <dl className="details">
              <dt>{t('validUntil')}</dt>
              <dd>{displayDate(quote.approval.expiresAt, locale)}</dd>
              {quote.lines.map((line) => (
                <Fragment key={line.provider}>
                  <dt>
                    1 × {modelTitle(line)}{' '}
                    {line.unitFeeUsd && (
                      <span>
                        {c.fee} {unitPrice(line.unitFeeUsd, locale)}
                      </span>
                    )}{' '}
                    <Badge tone={line.webSearch ? 'teal' : 'amber'}>
                      {t(line.webSearch ? 'visWebSearchOn' : 'visWebSearchOff')}
                    </Badge>
                  </dt>
                  <dd>
                    {line.externalMaximumCents
                      ? t(directPayer([line])) + ' · max. ' + euro(line.externalMaximumCents, locale)
                      : line.paid
                        ? `max. ${euro(line.maximumCents, locale)}`
                        : euro(0, locale)}
                    {line.eurPerUsd && !quote.eurPerUsd && (
                      <span className="sub"> · 1 USD = {decimal(line.eurPerUsd, locale)} EUR</span>
                    )}
                  </dd>
                </Fragment>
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
              {direct > 0 && (
                <>
                  <dt>{t(directPayer(quote.lines))}</dt>
                  <dd>max. {euro(direct, locale)}</dd>
                </>
              )}
              <dt>
                {t('visMaxTotal')}
                {direct > 0 && ' · ' + c.payer}
              </dt>
              <dd>
                <strong>{euro(quote.totalMaximumCents, locale)}</strong>
              </dd>
              <dt>{t('visAvailableBalance')}</dt>
              <dd>{euro(quote.availableCents, locale)}</dd>
              {quote.limitRemainingCents !== null && (
                <>
                  <dt>{t('visLimitRemaining')}</dt>
                  <dd>{euro(quote.limitRemainingCents, locale)}</dd>
                </>
              )}
            </dl>
            <span className="sub">{t('visRunLimits')}</span>
            {expired && <Notice tone="amber" title={t('visQuoteExpired')} />}
            {!quote.affordable && (
              <OwnLimit
                needed={quote.totalMaximumCents + direct}
                available={Math.min(quote.availableCents, quote.limitRemainingCents ?? Infinity)}
              >
                <Notice
                  tone="amber"
                  title={t(
                    quote.availableCents < quote.totalMaximumCents
                      ? 'visRunBalance'
                      : 'visRunBudgetLimit',
                  )}
                />
              </OwnLimit>
            )}
            {command.problemIn(() => setQuote(null))}
            {!command.saleClosed && (
              <div className="actions end">
                <Button
                  variant="primary"
                  icon={command.pending ? 'loading' : 'check'}
                  disabled={busy || !quote.affordable || expired}
                  onClick={confirmExploration}
                >
                  {quote.totalMaximumCents + direct > 0
                    ? t('visRunConfirmPaid', { amount: euro(quote.totalMaximumCents + direct, locale) })
                    : t('visRunConfirm')}
                </Button>
              </div>
            )}
          </div>
        </Dialog>
      )
    )
  }

  return (
    <div className="stack visibility-report">
      {global ? (
        <div className="actions end">{actions}</div>
      ) : (
        <PageHeader title={t('aiExplorer')} actions={actions} />
      )}
      <div className="vx-layout">
        <section aria-label={c.search} className="vx-side">
          <div className="vx-search">
            <div className="feature-row split">
              <strong>{c.history}</strong>
              <span className="sub">{total}</span>
            </div>
            <Field
              label={c.search}
              placeholder={c.search}
              maxLength={200}
              value={filter}
              change={(value) => {
                setActiveExploration(shownExploration)
                setPosition(0)
                setFilter(value)
                setHistoryPage(1)
              }}
            />
          </div>
          <div
            className="vx-scroll stack compact"
            tabIndex={0}
            role="region"
            aria-label={t('visRecentExplorations')}
          >
            {targetSite && (
              <ResultPanel query={statusQuery}>
                {() => (
                  <div className="feature-list">
                    <Pages
                      page={historyPage}
                      total={Math.min(total, 5000 * 20)}
                      limit={20}
                      change={(page) => navigate((page - 1) * 20 + 1)}
                    />
                    {explorations.map((item) => (
                      <Button
                        variant="row"
                        key={item.id}
                        aria-pressed={shownExploration?.id === item.id}
                        onClick={() => {
                          setActiveExploration(item)
                          setEditing(false)
                        }}
                      >
                        <span>
                          <bdi>{item.text}</bdi>
                          <span className="sub">
                            {displayDate(item.createdAt, locale)} · {regions.of(item.market)}
                          </span>
                        </span>
                      </Button>
                    ))}
                    {!explorations.length && <p className="feature-pad sub">{c.empty}</p>}
                  </div>
                )}
              </ResultPanel>
            )}
            {!global && <Library key={search} text={search} choose={edit} />}
          </div>
        </section>
        <div className="vx-main stack">
          {!quote && command.problem}
          {current ? (
            <>
              <div className="vx-question">
                <div>
                  <h2>
                    <bdi>{current.text}</bdi>
                  </h2>
                  <div className="sub">
                    {current.brand} · {regions.of(current.market)} ·{' '}
                    {new Intl.DisplayNames(locale, { type: 'language' }).of(current.language)} ·{' '}
                    {displayDate(current.createdAt, locale)} · {renderCost(current)}
                    <Button variant="link" onClick={() => edit(current)}>
                      {c.edit}
                    </Button>
                  </div>
                </div>
                {completed.length > 0 && (
                  <div className="vx-totals sub">
                    <span>
                      {completed.filter((r) => r.mentioned).length}/{completed.length}{' '}
                      {t('visYes').toLowerCase()}
                    </span>
                    <span>
                      {completed.filter((r) => r.cited).length}/{completed.length}{' '}
                      {t('visCited').toLowerCase()}
                    </span>
                  </div>
                )}
                {index >= 0 && (
                  <Pages page={rank} total={Math.min(total, 100000)} limit={1} change={navigate} />
                )}
              </div>
              <Comparison key={current.id} exploration={current} />
            </>
          ) : targetSite && statusQuery.isPending && !editing ? (
            <span className="sub">{t('loading')}</span>
          ) : (
            renderEditor()
          )}{' '}
        </div>
      </div>
      {renderQuote()}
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
    <ResultPanel query={query} head={<PageHeader title={t('aiExplorer')} />}>
      {(settings) =>
        settings.workspaceId === site.workspaceId ? (
          <Explorer
            key={site.workspaceId}
            destId=""
            setDestId={() => {}}
            initial={{ market: settings.market, language: settings.language }}
          />
        ) : (
          <Notice title={t('notAvailable')} />
        )
      }
    </ResultPanel>
  )
}
export function PromptExplorer({ global = false }: { global?: boolean }) {
  const [destId, setDestId] = useState('')
  const { generation, data } = useSessionPage()
  const id =
    destId || data.sites.find((s) => s.canStart && s.modules?.includes('visibility'))?.workspaceId
  return global ? (
    <Explorer key={generation + '-' + id} destId={destId} setDestId={setDestId} />
  ) : (
    <SiteExplorer />
  )
}
