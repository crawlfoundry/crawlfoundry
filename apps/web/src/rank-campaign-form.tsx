import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Badge, Button, Check, Dialog, Field, Notice, Select } from '@crawlfoundry/ui'
import type { KeywordRow, Market } from '@crawlfoundry/contracts/keywords'
import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import {
  Cadence,
  campaignBudget,
  type CampaignCommand,
  type RankCampaign,
} from '@crawlfoundry/contracts/rank-campaigns'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand, useDeadlines } from './evidence.tsx'
import { euro, usd } from './order-money.tsx'
import { channels } from './keyword-orders-history.tsx'
import { Coverage, PriceDetails } from './keyword-orders-review.tsx'
import {
  campaignIssue,
  matchesSchedule,
  sameCampaignOrder,
  scheduleCommand,
  type Schedule,
} from './rank-campaign-data.ts'
import type { Locale } from './messages.ts'

export const intervals = { daily: 'rcDaily', weekly: 'rcWeekly', monthly: 'rcMonthly' } as const
export function utc(time: number, locale: Locale) {
  return (
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }).format(time) + ' UTC'
  )
}

export function useCampaignAction() {
  const { t, client, site, generation } = usePage()
  const queries = useQueryClient()
  const { run, busy, error, retryable, dismiss } = useCommand()
  const locked = useRef(false)
  function change(
    input: CampaignCommand,
    done: (value: RankCampaign) => void,
    verify?: (value: RankCampaign) => boolean,
  ) {
    if (busy || locked.current) return
    locked.current = true
    run(async () => {
      try {
        const result = await client.changeCampaign(input)
        const id = input.action === 'schedule' ? input.offer.id : input.id
        if (
          result.workspaceId !== site.workspaceId ||
          result.id !== id ||
          (result.latest && !sameCampaignOrder(result, result.latest, site.organizationId)) ||
          (verify && !verify(result))
        )
          throw new RequestError('forbidden')
        return result
      } finally {
        locked.current = false
        // A missing response may still mean the schedule was accepted. Re-read,
        // never resubmit a confirmation or turn it into a one-off order.
        const scope = ['feature', generation, site.workspaceId, site.accessRevision, site.revision]
        for (const key of ['rank-campaigns', 'keyword-orders']) {
          queries.invalidateQueries({ queryKey: [...scope, key] }).catch(() => undefined)
        }
      }
    }, done)
  }
  const label = retryable
    ? 'rcFailed'
    : error instanceof RequestError && error.code === 'conflict'
      ? 'rcChanged'
      : error instanceof RequestError && error.code === 'limit_reached'
        ? 'koLimit'
        : errorLabel(error)
  return {
    busy,
    change,
    dismiss,
    retryable,
    problem: error ? <Notice alert tone="amber" title={t(label)} /> : null,
  }
}

type Terms = Pick<KeywordQuote, 'maximumCents' | 'externalUsd' | 'channel' | 'depth' | 'simulated'>
export function CampaignMarket({ market }: { market: Market }) {
  const { t, locale } = usePage()
  return (
    <>
      {new Intl.DisplayNames(locale, { type: 'region' }).of(market.market)} ·{' '}
      {new Intl.DisplayNames(locale, { type: 'language' }).of(market.language)} ·{' '}
      {t(market.device === 'desktop' ? 'kwDesktop' : 'kwMobile')}
      {market.location && ' · ' + market.location}
    </>
  )
}

export function CampaignTarget({ terms }: { terms: Terms }) {
  const { t, site } = usePage()
  return (
    <div>
      <div className="feature-row split">
        <strong>
          {site.domain} · Google {terms.depth && '· ' + t('koDepth', { count: terms.depth })}
        </strong>
        {terms.simulated && <Badge tone="amber">{t('koSimulated')}</Badge>}
      </div>
      <div className="sub">{t(channels[terms.channel])}</div>
    </div>
  )
}

export function CampaignCosts({
  terms,
  runs,
  admitted = 0,
}: {
  terms: KeywordQuote | RankCampaign
  runs: number
  admitted?: number
}) {
  const { t, locale } = usePage()
  const external = terms.externalUsd !== null
  function amount(count: number) {
    const { totalCents, totalExternalUsd } = campaignBudget(terms, count)
    return totalExternalUsd === null ? euro(totalCents, locale) : usd(totalExternalUsd, locale)
  }
  return (
    <div className="ko-price">
      <PriceDetails
        terms={terms}
        units={'items' in terms ? terms.items.length : terms.keywords.length}
      />
      {external && (
        <div className="feature-row split">
          <span>{t('koPlatformPrice')}</span>
          <strong>{euro(terms.maximumCents, locale)}</strong>
        </div>
      )}
      <div className="feature-row split">
        <span>{t(external ? 'rcEstimate' : 'rcPerRun')}</span>
        <strong>{amount(1)}</strong>
      </div>
      <div className="feature-row split">
        <span>
          <strong>{t(external ? 'rcEstimateTotal' : 'rcBudget')}</strong> ·{' '}
          {t('rcChecks', { count: runs })}
        </span>
        <strong className="ko-amount">{amount(runs)}</strong>
      </div>
      {admitted > 0 && admitted < runs && (
        <div className="feature-row split">
          <span>
            {t(external ? 'rcEstimateRemaining' : 'rcRemaining')} ·{' '}
            {t('rcChecks', { count: runs - admitted })}
          </span>
          <strong>{amount(runs - admitted)}</strong>
        </div>
      )}
      {external && <span>{t('koOwnBilling')}</span>}
      <Coverage terms={terms} scheduled />
      {terms.simulated && <span>{t('koSimulation')}</span>}
    </div>
  )
}

export function ScheduleDialog({
  rows,
  quote,
  validUntil,
  back,
  close,
}: {
  rows: KeywordRow[]
  quote: KeywordQuote
  validUntil: number
  back: () => void
  close: () => void
}) {
  const { t, locale } = usePage()
  const { busy, change, problem, retryable } = useCampaignAction()
  const [saved, record] = useState<RankCampaign>()
  const [fields, set] = useState<Schedule>({
    title: '',
    cadence: 'weekly',
    runs: '4',
    start: null,
  })
  const review = () => scheduleCommand(quote, validUntil, fields, Date.now())
  const command = review()
  const blockedNow = fields.start === null && !!quote.availability?.reason
  useDeadlines([
    quote.expiresAt,
    validUntil,
    ...(typeof command !== 'string' && command.firstAt ? [command.firstAt] : []),
  ])
  function submit() {
    const current = review()
    if (blockedNow || problem || saved || typeof current === 'string' || campaignIssue(rows, quote))
      return
    change(current, record, (value) => matchesSchedule(value, current, rows, quote))
  }
  return (
    <Dialog title={t('rcSchedule')} closeLabel={t('close')} close={close}>
      <div className="ko-sheet stack compact rc-form">
        {saved ? (
          <Notice
            tone="teal"
            icon="done"
            title={t('rcSaved')}
            description={
              saved.title + ' · ' + t(intervals[saved.cadence]) + ' · ' + utc(saved.firstAt, locale)
            }
          />
        ) : (
          <>
            <CampaignTarget terms={quote} />
            {rows[0] && (
              <details className="sub">
                <summary>
                  {t('koCount', { count: rows.length })} · <CampaignMarket market={rows[0]} />
                </summary>
                <ul>
                  {rows.map((row) => (
                    <li key={row.id}>{row.phrase}</li>
                  ))}
                </ul>
              </details>
            )}
            <fieldset className="ko-options" disabled={busy || !!problem}>
              <legend className="sr">{t('rcSchedule')}</legend>
              <Field
                type="text"
                label={t('rcName')}
                maxLength={64}
                value={fields.title}
                change={(title) => set({ ...fields, title })}
              />
              <div className="rc-inputs">
                <div className="field">
                  <span>{t('rcCadence')}</span>
                  <Select<Cadence>
                    label={t('rcCadence')}
                    value={fields.cadence}
                    options={Cadence.options.map((value) => ({ value, label: t(intervals[value]) }))}
                    change={(cadence) => set({ ...fields, cadence })}
                  />
                </div>
                <Field
                  type="text"
                  label={t('rcRuns')}
                  value={fields.runs}
                  change={(runs) => set({ ...fields, runs })}
                />
              </div>
              <Check
                label={t('rcLater')}
                checked={fields.start !== null}
                change={(later) => set({ ...fields, start: later ? '' : null })}
              />
              {fields.start !== null && (
                <Field
                  type="datetime-local"
                  label={t('rcStart')}
                  value={fields.start}
                  change={(start) => set({ ...fields, start })}
                />
              )}
            </fieldset>
            <div className="stack compact">
              {typeof command !== 'string' && (
                <strong>
                  {t('rcFirst')} · {command.firstAt === null ? t('rcNow') : utc(command.firstAt, locale)}{' '}
                  · {t(intervals[fields.cadence])}
                </strong>
              )}
              <span className="sub">{t('rcRate', { date: utc(validUntil, locale) })}</span>
              <span className="sub">{t('rcTerms')}</span>
            </div>
            {typeof command === 'string' ? (
              <Notice alert tone="amber" title={t(command)} />
            ) : (
              <CampaignCosts terms={quote} runs={command.maximumRuns} />
            )}
            <div className="sub">
              {t('koValid')} · {utc(quote.expiresAt, locale)}
            </div>
            {problem}
          </>
        )}
        <div className="actions end">
          {saved || retryable ? (
            <Button onClick={close}>{t('close')}</Button>
          ) : (
            <>
              <Button disabled={busy} onClick={back}>
                {t('back')}
              </Button>
              <Button
                variant="primary"
                disabled={busy || blockedNow || !!problem || typeof command === 'string'}
                onClick={submit}
              >
                {t(busy ? 'loading' : quote.simulated ? 'rcTest' : 'rcActivate')}
              </Button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}
