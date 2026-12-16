import { useCallback, useDeferredValue, useState } from 'react'
import { Badge, Button, Check, Dialog, Field, Notice, Panel } from '@crawlfoundry/ui'
import { sameMarket } from '@crawlfoundry/contracts/documents'
import { type KeywordRow, Phrase } from '@crawlfoundry/contracts/keywords'
import type { KeywordQuote, QuoteRequest } from '@crawlfoundry/contracts/keyword-orders'
import type { RankCampaign, RankHistory } from '@crawlfoundry/contracts/rank-campaigns'
import { usePage } from './context.ts'
import { errorLabel, RequestError } from './api.ts'
import { useCommand, useDeadlines } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useOrderUpdates } from './keyword-orders.tsx'
import { activeOrder, OrderSummary, State } from './keyword-orders-history.tsx'
import { matches } from './keyword-orders-review.tsx'
import { euro, usd } from './order-money.tsx'
import { CampaignPositions } from './rank-campaign-positions.tsx'
import { editCommand, editTotals, resumeCommand, sameCampaignOrder } from './rank-campaign-data.ts'
import {
  CampaignCosts,
  CampaignMarket,
  CampaignTarget,
  intervals,
  useCampaignAction,
  utc,
} from './rank-campaign-form.tsx'

const states = {
  active: ['rcActive', 'teal'],
  paused: ['rcPaused', 'neutral'],
  blocked: ['koBlocked', 'amber'],
  complete: ['rcSubmitted', 'blue'],
  ended: ['rcEnded', 'neutral'],
} as const
const reasons = {
  permission: 'rcPermission',
  selection: 'rcTargets',
  rates: 'rcRateChanged',
  budget: 'rcFunds',
  overlap: 'rcOverlap',
} as const

export function RankCampaigns({ enabled }: { enabled: boolean }) {
  const { t, client, site } = usePage()
  const [page, turn] = useState(1)
  const query = useSiteQuery(['rank-campaigns', page], async (signal) => {
    const data = await client.rankCampaigns(page, signal)
    if (
      data.workspaceId !== site.workspaceId ||
      data.items.some(
        (item) =>
          item.workspaceId !== site.workspaceId ||
          (item.latest && !sameCampaignOrder(item, item.latest, site.organizationId)),
      )
    )
      throw new RequestError('forbidden')
    return data
  })
  const { refetch } = query
  const check = useCallback(() => {
    refetch({ cancelRefetch: false }).catch(() => undefined)
  }, [refetch])
  const items = query.data?.items ?? []
  const due = useDeadlines(
    items.flatMap((item) => (item.state === 'active' && item.nextAt ? [item.nextAt] : [])),
  )
  useOrderUpdates(
    !query.isError && (!!due || items.some((item) => item.latest && activeOrder(item.latest))),
    check,
  )
  if (!query.isError && page === 1 && !items.length) return null
  return (
    <Panel
      title={t('rcPlans')}
      className="rc-panel"
      tools={
        <Button icon="refresh" variant="link" disabled={query.isFetching} onClick={check}>
          {t('koCheck')}
        </Button>
      }
    >
      <ResultPanel query={query}>
        {({ items, total }) => (
          <>
            {items.map((campaign) => (
              <Campaign
                key={campaign.id}
                campaign={campaign}
                enabled={enabled}
                refresh={check}
                checking={query.isFetching}
              />
            ))}
            {(total > 30 || page > 1) && (
              <div className="actions end feature-pad">
                <span className="sub">{t('kwPageNumber', { page, pages: Math.ceil(total / 30) })}</span>
                <Button
                  icon="left"
                  aria-label={t('kwEarlier')}
                  disabled={page === 1}
                  onClick={() => turn(page - 1)}
                />
                <Button
                  icon="right"
                  aria-label={t('kwMore')}
                  disabled={page * 30 >= total}
                  onClick={() => turn(page + 1)}
                />
              </div>
            )}
          </>
        )}
      </ResultPanel>
    </Panel>
  )
}

function Campaign({
  campaign,
  enabled,
  refresh,
  checking,
}: {
  campaign: RankCampaign
  enabled: boolean
  refresh: () => void
  checking: boolean
}) {
  const { t, locale } = usePage()
  const { id, title, version, cadence, state, latest, admitted, maximumRuns, nextAt, reason, market } =
    campaign
  const [name, tone] = states[state]
  const { busy, change, dismiss, problem } = useCampaignAction()
  const [details, expand] = useState(false)
  const [review, ask] = useState<{ action: 'end' | 'resume' | 'edit'; version: number }>()
  const modal = review?.version === version ? review.action : undefined
  const close = () => {
    dismiss()
    ask(undefined)
  }
  useDeadlines(campaign.resumeAt ? [campaign.resumeAt] : [])
  const resume = enabled && resumeCommand(campaign, Date.now())
  const canEnd = state !== 'ended' && (state !== 'complete' || (latest && activeOrder(latest)))
  const context = <CampaignMarket market={market} />
  const cost = <CampaignCosts terms={campaign} runs={maximumRuns} admitted={admitted} />
  const confirmation =
    modal === 'end' ? (
      <Button
        disabled={busy || !canEnd || !!problem}
        onClick={() => change({ action: 'end', id, version }, close)}
      >
        {t(busy ? 'loading' : 'rcEndConfirm')}
      </Button>
    ) : null
  return (
    <article aria-label={title} className="feature-pad stack compact rc-entry">
      <div className="feature-row split">
        <div className="feature-row">
          <strong>{title}</strong>
          <Badge tone={tone}>{t(name)}</Badge>
          {campaign.simulated && <Badge tone="amber">{t('koSimulated')}</Badge>}
        </div>
        <div className="actions">
          <Button icon="history" variant="link" aria-expanded={details} onClick={() => expand(!details)}>
            {t(details ? 'rcHide' : 'rcInspect')}
          </Button>
          {state === 'active' && (
            <Button disabled={busy} onClick={() => change({ action: 'pause', id, version }, close)}>
              {t(busy && !modal ? 'loading' : 'rcPause')}
            </Button>
          )}
          {resume && (
            <Button
              icon="play"
              disabled={busy}
              onClick={() => {
                refresh()
                ask({ action: 'resume', version })
              }}
            >
              {t('rcResume')}
            </Button>
          )}
          {enabled && campaign.canEdit && (
            <Button disabled={busy} onClick={() => ask({ action: 'edit', version })}>
              {t('rcEdit')}
            </Button>
          )}
          {canEnd && (
            <Button disabled={busy} onClick={() => ask({ action: 'end', version })}>
              {t('rcEnd')}
            </Button>
          )}
        </div>
      </div>
      <div className="sub">
        {t('koCount', { count: campaign.keywords.length })} · Google · {context} ·{' '}
        {t('koDepth', { count: campaign.depth })} · {t(intervals[cadence])}
      </div>
      <div className="feature-row split">
        <span>{t('rcProgress', { sent: admitted, total: maximumRuns })}</span>
        {nextAt && state === 'active' && (
          <span>
            {t('rcNext')} · {utc(nextAt, locale)}
          </span>
        )}
        {latest && (
          <span>
            {t('rcLatest')} · <State order={latest} />
          </span>
        )}
      </div>
      {reason && <div className="sub">{t(reasons[reason])}</div>}
      {state === 'paused' && !resume && <div className="sub">{t('rcResumeUnavailable')}</div>}
      {!modal && problem}
      {details && (
        <div className="stack compact rc-history">
          <CampaignTarget terms={campaign} />
          <div className="sub">
            {t('rcFirst')} · {utc(campaign.firstAt, locale)} ·{' '}
            {t('rcRate', { date: utc(campaign.validUntil, locale) })}
          </div>
          {cost}
          <History campaign={campaign}>
            {(history) =>
              history.runs.length ? (
                <>
                  <CampaignPositions
                    campaign={{ ...campaign, keywords: history.keywords }}
                    history={history}
                  />
                  <strong>{t('rcAllRuns')}</strong>
                  {history.runs.map(({ scheduledAt, order }) => (
                    <details key={order.id}>
                      <summary>
                        {t('rcPlanned', { date: utc(scheduledAt, locale) })} · <State order={order} />
                      </summary>
                      <OrderSummary order={order} />
                    </details>
                  ))}
                </>
              ) : (
                <span className="sub">{t('rcNoRuns')}</span>
              )
            }
          </History>
        </div>
      )}
      {modal === 'edit' && (
        <Dialog closeLabel={t('close')} close={close} title={t('rcEdit')}>
          <EditHistory campaign={campaign} close={close} />
        </Dialog>
      )}
      {modal && modal !== 'edit' && (
        <Dialog closeLabel={t('close')} close={close} title={t(modal === 'end' ? 'rcEnd' : 'rcResume')}>
          <div className="ko-sheet stack compact">
            <strong>
              {title} · {t(intervals[cadence])}
            </strong>
            <CampaignTarget terms={campaign} />
            {modal === 'end' ? (
              <p>{t('rcEndHint')}</p>
            ) : resume && campaign.resumeAt ? (
              <>
                <span>
                  {context} · {t('rcProgress', { sent: admitted, total: maximumRuns })}
                </span>
                <strong>
                  {t('rcNext')} · {utc(campaign.resumeAt, locale)}
                </strong>
                <div className="sub">
                  {t('rcRate', { date: utc(campaign.validUntil, locale) })} · {t('rcTerms')}
                </div>
                {cost}
                <History campaign={campaign}>
                  {({ phrases }) =>
                    phrases.includes(null) ? (
                      <p>{t('rcTargets')}</p>
                    ) : (
                      <div className="actions end">
                        <Button
                          disabled={busy || checking || !!problem}
                          onClick={() => {
                            const command = resumeCommand(campaign, Date.now())
                            if (command) change(command, close)
                          }}
                        >
                          {t(busy ? 'loading' : 'rcResumeConfirm')}
                        </Button>
                      </div>
                    )
                  }
                </History>
              </>
            ) : (
              <p>{t('rcChanged')}</p>
            )}
            {problem}
            <div className="actions end">
              <Button disabled={busy} onClick={close}>
                {t('cancel')}
              </Button>
              {confirmation}
            </div>
          </div>
        </Dialog>
      )}
    </article>
  )
}

function useRankHistory(campaign: RankCampaign) {
  const { site, client } = usePage()
  const { id, keywords, version, latest } = campaign
  return useSiteQuery(['rank-campaigns', id, version, latest?.state], async (signal) => {
    const result = await client.rankHistory(id, signal)
    if (
      result.workspaceId !== site.workspaceId ||
      result.id !== id ||
      keywords.some((key, index) => result.keywords[index] !== key) ||
      result.runs.some(({ order }) => !sameCampaignOrder(campaign, order, site.organizationId))
    )
      throw new RequestError('forbidden')
    return result
  })
}

function History({
  campaign,
  children,
}: {
  campaign: RankCampaign
  children: (value: RankHistory) => React.ReactNode
}) {
  const { t, site, openSite, search } = usePage()
  const { keywords } = campaign
  const history = useRankHistory(campaign)
  return (
    <ResultPanel query={history}>
      {(value) => (
        <>
          <div className="actions rc-terms">
            {keywords.map((term, index) =>
              value.phrases[index] ? (
                <Button
                  key={term}
                  variant="link"
                  onClick={() =>
                    openSite(site, '/keyword', { term, origin: 'tracking', zeit: search.zeit })
                  }
                >
                  {value.phrases[index]}
                </Button>
              ) : (
                <span key={term} className="sub">
                  {t('rcRemoved')}
                </span>
              ),
            )}
          </div>
          {children(value)}
        </>
      )}
    </ResultPanel>
  )
}

function EditHistory({ campaign, close }: { campaign: RankCampaign; close: () => void }) {
  return (
    <ResultPanel query={useRankHistory(campaign)}>
      {(history) => <EditKeywords campaign={campaign} history={history} close={close} />}
    </ResultPanel>
  )
}

// Only the next check that is not yet admitted uses the new selection.
function EditKeywords({
  campaign,
  history,
  close,
}: {
  campaign: RankCampaign
  history: RankHistory
  close: () => void
}) {
  const { t, client, site, locale } = usePage()
  const { busy, change, problem } = useCampaignAction()
  const pricing = useCommand('rank-campaign-edit')
  const { id, keywords, market, depth } = campaign
  const current = keywords.map((key, index) => ({
    id: key,
    phrase: history.phrases[index] ?? null,
    version: history.versions[index] ?? null,
  }))
  const [kept, keep] = useState(
    () => new Set(current.flatMap((term) => (term.version === null ? [] : [term.id]))),
  )
  const [added, add] = useState<KeywordRow[]>([])
  const [text, type] = useState('')
  const [quote, price] = useState<KeywordQuote>()
  const search = useDeferredValue(text.trim())
  const phrase = Phrase.safeParse(search)
  const candidates = useSiteQuery(['rank-campaigns', id, 'candidates', search], async (signal) => {
    const data = await client.library(
      {
        ...(search && phrase.success ? { text: phrase.data } : {}),
        tracked: true,
        market: market.market,
        language: market.language,
        device: market.device,
        order: 'phrase',
        desc: false,
        page: 1,
      },
      signal,
    )
    if (data.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
    return data.items.filter(
      (row) =>
        row.tracked && row.location === null && sameMarket(market, row) && !keywords.includes(row.id),
    )
  })
  useDeadlines(quote ? [quote.expiresAt] : [])
  const targets = [
    ...current.flatMap((term) =>
      term.version !== null && kept.has(term.id) ? [{ id: term.id, version: term.version }] : [],
    ),
    ...added.map((row) => ({ id: row.id, version: row.version })),
  ]
  const unchanged = !added.length && targets.length === keywords.length
  const invalid = targets.length < 1 || targets.length > 100
  const adds = !!quote && quote.items.some((item) => !keywords.includes(item.id))
  const command = quote && editCommand(campaign, quote, true, Date.now())
  const totals = quote && editTotals(campaign, quote, history.runs)
  const amount = (value: string) => (totals?.external ? usd(value, locale) : euro(Number(value), locale))
  function select(update: () => void) {
    pricing.dismiss()
    price(undefined)
    update()
  }
  function review() {
    if (invalid || unchanged) return
    const request: QuoteRequest = { kind: 'tracking', depth, fresh: true, targets }
    pricing.run(async () => {
      const result = await client.keywordQuote(request)
      if (result.workspaceId !== site.workspaceId || result.organizationId !== site.organizationId)
        throw new RequestError('forbidden')
      if (!matches(result, request)) throw new RequestError('conflict')
      return result
    }, price)
  }
  function save() {
    if (!command || !quote) return
    change(
      command,
      close,
      (value) =>
        value.maximumCents === quote.maximumCents &&
        value.keywords.length === command.targets.length &&
        command.targets.every((target, index) => value.keywords[index] === target.id),
    )
  }
  const issue = !quote
    ? null
    : quote.items.some((item) => item.pending || item.unit !== item.id)
      ? 'rcPending'
      : !command
        ? 'koExpired'
        : null
  return (
    <div className="ko-sheet stack compact rc-form">
      <strong>
        {campaign.title} · {t('koCount', { count: targets.length })} · <CampaignMarket market={market} />
      </strong>
      <fieldset className="stack compact" disabled={busy || pricing.busy}>
        <legend className="sr">{t('rcEdit')}</legend>
        {current.map((term) => (
          <Check
            key={term.id}
            label={term.phrase ?? t('rcRemoved')}
            checked={term.version !== null && kept.has(term.id)}
            disabled={term.version === null}
            change={(value) =>
              select(() => {
                const next = new Set(kept)
                if (value) next.add(term.id)
                else next.delete(term.id)
                keep(next)
              })
            }
          />
        ))}
        {added.map((row) => (
          <Check
            key={row.id}
            label={row.phrase}
            checked
            change={() => select(() => add(added.filter((other) => other.id !== row.id)))}
          />
        ))}
        <Field label={t('rcEditSearch')} value={text} change={type} />
        <ResultPanel query={candidates}>
          {(rows) => (
            <>
              {rows
                .filter((row) => !added.some((other) => other.id === row.id))
                .map((row) => (
                  <Check
                    key={row.id}
                    label={row.phrase}
                    checked={false}
                    change={() => select(() => add([...added, row]))}
                  />
                ))}
            </>
          )}
        </ResultPanel>
      </fieldset>
      {invalid && <Notice alert tone="amber" title={t('rcEditLimit')} />}
      {quote && totals && !issue && (
        <>
          <div className="feature-row split">
            <span>{t('rcEditExtra')}</span>
            <strong>
              {totals.extra.negative ? '−' : '+'}
              {amount(totals.extra.value)}
            </strong>
          </div>
          <CampaignCosts terms={quote} runs={campaign.maximumRuns - campaign.admitted} />
          {campaign.admitted > 0 && (
            <div className="feature-row split">
              <strong>{t('rcEditOverall')}</strong>
              <strong className="ko-amount">{amount(totals.overall)}</strong>
            </div>
          )}
        </>
      )}
      {issue && <Notice alert tone="amber" title={t(issue)} />}
      {pricing.error ? <Notice alert tone="amber" title={t(errorLabel(pricing.error))} /> : null}
      {problem}
      <div className="actions end">
        <Button disabled={busy} onClick={close}>
          {t('cancel')}
        </Button>
        {quote && !issue ? (
          <Button variant="primary" disabled={busy || !command || !!problem} onClick={save}>
            {t(busy ? 'loading' : adds ? 'rcEditConfirm' : 'rcEditSave')}
          </Button>
        ) : (
          <Button variant="primary" disabled={pricing.busy || invalid || unchanged} onClick={review}>
            {t(pricing.busy ? 'loading' : 'rcEditReview')}
          </Button>
        )}
      </div>
    </div>
  )
}
