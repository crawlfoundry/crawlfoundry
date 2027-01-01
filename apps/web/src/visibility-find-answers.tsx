import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Icon, Select } from '@crawlfoundry/ui'
import {
  CheckRequest,
  partCents,
  questionRowLimit,
  roundUp,
} from '@crawlfoundry/contracts/domain-checks'
import type { RunSummary } from '@crawlfoundry/contracts/keyword-discovery'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { answerEngines } from './ai-requests.tsx'
import { RequestError } from './api.ts'
import { reasonLabel } from './checks-data.ts'
import { OfferDialog } from './checks-dialogs.tsx'
import { useCheckList, useCheckTerms } from './checks-query.ts'
import { usePage } from './context.ts'
import { useQuestionSources, useRefresh, type Discovery } from './keyword-discovery-data.ts'
import { euro } from './order-money.tsx'
import { Delivered, OnItsWay, SourceTile, type Tile } from './source-tile.tsx'

const platforms = { google: answerEngines.google, chat_gpt: answerEngines.chatgpt } as const

// Questions Google and ChatGPT have answered already. They are bought as a check of the organization
// for this search. The finished check puts them into the list by itself.
export function AnswersTile({
  discovery,
  run,
  team,
  disabled,
}: {
  discovery: Discovery
  run: RunSummary
  team: Organization
  disabled: boolean
}) {
  const { t, locale, site, data, go, linked } = usePage()
  const queries = useQueryClient()
  const refresh = useRefresh(discovery)
  const [open, setOpen] = useState(false)
  const [topic, choose] = useState(run.seeds[0] ?? '')
  // Only who may buy needs to know what runs and what it would cost.
  const { canStart } = site
  const checks = useCheckList(team, 'mentions', 1, site.workspaceId, canStart)
  const last = checks.data?.items.find((check) => check.asked.research === run.number)
  const running = last?.state === 'running'
  const source = run.sources.find((one) => one.source === 'ai_answers' && one.state === 'done')
  const terms = useCheckTerms(team, 'mentions', canStart)
  const sources = useQuestionSources(discovery, canStart && !source && !running)

  const waited = useRef(running)
  useEffect(() => {
    if (waited.current && !running) {
      refresh()
      queries.invalidateQueries({ queryKey: ['available'] }).catch(() => undefined)
    }
    waited.current = running
  }, [running])

  const tile = { id: 'answers', icon: 'report', title: t('kfAnswers') } as const
  const about = (names: string[]) =>
    t('kfAnswersText', { engines: new Intl.ListFormat(locale).format(names) })
  // Why nobody can buy here right now, and what helps.
  const off = (reason: string, way?: { label: string; run: () => void }): Tile => ({
    ...{ ...tile, text: reason },
    ...{ figure: way?.label ?? t('kfOff'), run: way?.run },
  })
  const away = (query: { refetch: () => Promise<unknown>; isFetching: boolean }): Tile =>
    query.isFetching
      ? { ...tile, text: t('kfAnswersAway'), figure: <Icon name="loading" /> }
      : off(t('kfAnswersAway'), {
          label: t('retry'),
          run: () => {
            query.refetch().catch(() => undefined)
          },
        })

  function delivered(found: number, omitted: number): Tile {
    const skipped = Number(last?.figures.find((row) => row.skipped)?.skipped ?? 0)
    const lost = [
      ...(omitted ? [t('kfAnswersOmitted', { count: omitted })] : []),
      ...(skipped ? [t('kfAnswersSkipped', { count: skipped })] : []),
    ].join(' ')
    const text = found ? about(Object.values(platforms)) : t('kfAnswersNone')
    return { ...tile, text: lost || text, figure: <Delivered count={found} />, look: 'here' }
  }
  const market = sources.data?.aiMarkets.find(
    (one) => one.market === run.market && one.language === run.language,
  )
  function closed(): Tile | undefined {
    const refused = terms.error instanceof RequestError && terms.error.code === 'forbidden'
    if (refused || terms.data?.mayBuy === false) return off(t('kfAnswersRight'))
    if (terms.isError) return away(terms)
    if (sources.isError) return away(sources)
    if (!terms.data || !sources.data) return undefined
    const { blocked } = terms.data
    const { aiMarkets, aiUnavailable } = sources.data
    if (blocked && blocked !== 'offline') return off(t('kfAnswersClosed'))
    if (blocked || (aiUnavailable ? aiUnavailable === 'not_configured' : !aiMarkets.length))
      return data.directory?.operator
        ? off(t('kfAnswersOff'), {
            label: t('kfAnswersSetUp'),
            run: () =>
              go('/betreiber', linked ? { s: 'connect' } : { s: 'providers', setup: 'dataforseo' }),
          })
        : off(t('kfAnswersOffAsk'))
    if (aiUnavailable) return away(sources)
    if (market) return undefined
    const place = [
      new Intl.DisplayNames(locale, { type: 'region' }).of(run.market),
      new Intl.DisplayNames(locale, { type: 'language' }).of(run.language),
    ]
    return off(t('kfAnswersMarket', { place: place.join(', ') }))
  }
  function offered(): Tile {
    const names = market?.platforms.map((platform) => platforms[platform])
    const text = about(names ?? Object.values(platforms))
    if (source) return delivered(source.found, source.omitted ?? 0)
    if (running) return { ...tile, text, figure: <OnItsWay />, look: 'busy' }
    const reason = closed()
    if (reason) return reason
    if (!terms.data || !market) return { ...tile, text, figure: t('kdPriceLater') }
    const price = roundUp(partCents(terms.data.prices, 'storedAnswers', questionRowLimit))
    const failed =
      last?.state === 'failed' &&
      t(reasonLabel(last.reason)) +
        (last.cost?.spentCents === 0 ? ' ' + t('esNothingCharged') + '.' : '')
    return {
      ...{ ...tile, text: failed || text },
      figure: t('ppAtMostPrice', { price: euro(price, locale) }),
      run: () => setOpen(true),
    }
  }

  const request = CheckRequest.safeParse({
    check: {
      ...{ kind: 'mentions', domain: marketDomain(site.domain), topic },
      ...{ rows: questionRowLimit, research: run.number },
    },
    place: { market: run.market, language: run.language },
    site: site.workspaceId,
  }).data
  const { run: start, ...shown } = offered()
  return (
    <>
      <SourceTile
        tile={{ ...shown, run: canStart && run.state === 'ready' ? start : undefined }}
        disabled={disabled}
      />
      {open && terms.data && request && (
        <OfferDialog
          title={t('kfAnswersBuy')}
          team={team}
          terms={terms.data}
          request={request}
          open={refresh}
          close={() => {
            setOpen(false)
            // Questions that were bought before are in the list without a purchase.
            refresh()
          }}
        >
          {run.seeds.length > 1 && (
            <Select
              label={t('kfTopic')}
              value={topic}
              options={run.seeds.map((seed) => ({ value: seed, label: seed }))}
              change={choose}
            />
          )}
        </OfferDialog>
      )}
    </>
  )
}
