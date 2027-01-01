import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Dialog, Icon, Layers, Loading, Segments, UrlLink } from '@crawlfoundry/ui'
import {
  metricAge,
  type CandidateDetail,
  type RunSummary,
  type Topics,
} from '@crawlfoundry/contracts/keyword-discovery'
import { aiPrompts, difficultyBand, relatedTo, trendChange } from '@crawlfoundry/contracts/research'
import { LoadProblem } from './evidence.tsx'
import { useComparisonEntry } from './content-comparison-entry.ts'
import { useIdeaSource } from './keyword-discovery-source.tsx'
import { usePage } from './context.ts'
import type { Purchases } from './keyword-discovery-buy.tsx'
import { useDetail, usePrice, type Discovery } from './keyword-discovery-data.ts'
import {
  bandLabels,
  cpcText,
  Difficulty,
  intentLabels,
  SourceMarks,
  trendPeriod,
} from './keyword-discovery-table.tsx'
import type { Row } from './keyword-discovery-view.ts'
import { euro } from './order-money.tsx'
import { useNarrow } from './window-frame.tsx'

// Large trend line of the last months with the highest month marked.
// Positions draw upside down: position 1 is the top.
function Curve({
  values,
  label,
  invert = false,
}: {
  values: number[]
  label: string
  invert?: boolean
}) {
  if (values.length < 2) return null
  const max = Math.max(...values)
  const min = Math.min(...values)
  const point = (v: number, i: number) => {
    const x = 2 + (196 * i) / (values.length - 1)
    const share = max === min ? 0.5 : (v - min) / (max - min)
    const y = 4 + 40 * (invert ? share : 1 - share)
    return [x, y] as const
  }
  const line = values.map((v, i) => point(v, i).join(',')).join(' ')
  const last = point(values.at(-1) ?? 0, values.length - 1)
  return (
    <svg
      className={'kd-curve' + (invert ? ' position' : '')}
      viewBox="0 0 200 48"
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
      <polygon points={`2,48 ${line} 198,48`} />
      <polyline points={line} />
      <circle cx={last[0]} cy={last[1]} r="2.6" />
    </svg>
  )
}

// One keyword as two calm columns (demand, own website), a line of small facts,
// up to three related phrases and the actions. Arrow keys move through the table.
export function KeywordDetail({
  discovery,
  run,
  candidate,
  row: known,
  topics,
  move,
  close,
  purchases,
  save,
  track,
  show,
}: {
  discovery: Discovery
  run: RunSummary
  // The key opens any candidate, the row from the table shows at once.
  candidate: string
  row: Row | undefined
  topics: Topics | undefined
  // -1 or 1: the previous or next row of the current page, if there is one.
  move: ((step: -1 | 1) => void) | undefined
  close: () => void
  purchases: Purchases
  save: (key: string) => void
  track: (key: string) => void
  show: (key: string) => void
}) {
  const { t } = usePage()
  const detail = useDetail(discovery, run.number, candidate)
  const row = detail.data?.candidate ?? known
  useEffect(() => {
    if (!move) return
    const keys = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select')) return
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        move(event.key === 'ArrowLeft' ? -1 : 1)
      }
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [move])
  if (!row)
    return (
      <Dialog title={t('kdDetailTitle')} close={close} closeLabel={t('close')}>
        {detail.isError ? <LoadProblem query={detail} /> : <Loading label={t('loading')} />}
      </Dialog>
    )
  return (
    <Details
      discovery={discovery}
      run={run}
      row={row}
      query={detail}
      topics={topics}
      move={move}
      close={close}
      purchases={purchases}
      save={save}
      track={track}
      show={show}
    />
  )
}

function Demand({ metrics, origins }: Pick<Row, 'metrics' | 'origins'>) {
  const { t, locale } = usePage()
  const source = useIdeaSource(origins)
  if (!metrics)
    return (
      <>
        <p className="kd-big muted">–</p>
        <span className="sub">{t('kdNotLoaded')}</span>
      </>
    )
  const change = trendChange(metrics.trend)
  return (
    <>
      <p className={metrics.volume === null ? 'kd-big muted' : 'kd-big'}>
        {metrics.volume === null
          ? '–'
          : source.figure(metrics, 'volume', metrics.volume.toLocaleString(locale))}
        {change !== null && (
          <small title={trendPeriod(metrics.trend, locale)} className={change >= 0 ? 'up' : 'down'}>
            {change.toLocaleString(locale, { signDisplay: 'exceptZero' })} %
          </small>
        )}
      </p>
      <span className="sub">{t(metrics.volume === null ? 'kdNoVolume' : 'kdPerMonth')}</span>
      <Curve values={metrics.trend.map((p) => p.volume)} label={t('kdTrendLabel')} />
      {metrics.difficulty !== null && (
        <span className="kd-detail-line">
          {source.figure(metrics, 'difficulty', <Difficulty value={metrics.difficulty} />)}
          {t('kdDifficultyBand', { band: t(bandLabels[difficultyBand(metrics.difficulty)]) })}
        </span>
      )}
    </>
  )
}

function Details({
  discovery,
  run,
  row,
  query,
  topics,
  move,
  close,
  purchases,
  save,
  track,
  show,
}: {
  discovery: Discovery
  run: RunSummary
  row: Row
  query: ReturnType<typeof useDetail>
  topics: Topics | undefined
  move: ((step: -1 | 1) => void) | undefined
  close: () => void
  purchases: Purchases
  save: (key: string) => void
  track: (key: string) => void
  show: (key: string) => void
}) {
  const { t, locale, site } = usePage()
  const compareQuestion = useComparisonEntry()
  const metrics = row.metrics
  const source = useIdeaSource(row.origins)
  const load =
    site.canStart && (!metrics || (metrics.fetchedAt ?? metrics.measuredAt) < Date.now() - metricAge)
  const price = usePrice(discovery, run, load ? { kind: 'metrics', keys: [row.key] } : undefined)
  const topic = topics?.topics.find((item) => item.id === row.topic)
  const detail = query.isError ? undefined : query.data
  const history = detail?.history ?? []
  // A phone shows the figures and the related searches one after the other.
  const box = useRef<HTMLDivElement>(null)
  const narrow = useNarrow(box, 460)
  const [part, turn] = useState<'figures' | 'related'>('figures')
  const { related, questions } = relatedTo(detail, 3)
  const prompts = aiPrompts(row.provenance)
  const facts: { label: string; value: ReactNode }[] = [
    ...(metrics
      ? [
          {
            label: t('kdCpc'),
            value: source.figure(metrics, 'cpc', cpcText(metrics.cpc, locale, site.eurPerUsd)),
          },
          {
            label: t('kdIntent'),
            value: metrics.intent
              ? source.named(
                  metrics,
                  'kdIntent',
                  t(intentLabels[metrics.intent]),
                  t(intentLabels[metrics.intent]),
                )
              : '–',
          },
        ]
      : []),
    { label: t('kdWords'), value: row.words.toLocaleString(locale) },
    ...(topic ? [{ label: t('kdTopic'), value: topic.name }] : []),
    ...(row.question ? [{ label: t('kdQuestionWord'), value: row.question }] : []),
    ...(row.opportunity !== null ? [{ label: t('kdChance'), value: String(row.opportunity) }] : []),
    { label: t('kdSource'), value: <SourceMarks sources={row.sources} origins={row.origins} /> },
  ]
  const figures = (
    <>
      <div className="kd-detail-columns">
        <section aria-label={t('kdDemand')}>
          <span className="kd-label">{t('kdDemand')}</span>
          <Demand metrics={metrics} origins={row.origins} />
          {load && price.data?.blocked === 'pending' && <p>{t('kdMetricsPending')}</p>}
          {load && price.data?.purchased !== 0 && (
            <Button
              review={price.data?.maximumCents}
              icon="chart"
              disabled={purchases.busy || purchases.failedPrice(price.data)}
              onClick={() => {
                close()
                purchases.start({ kind: 'metrics', keys: [row.key] }, price.data)
              }}
            >
              {price.data
                ? t(metrics ? 'kdRenewOne' : 'kdLoadOne', {
                    price: euro(price.data.maximumCents, locale),
                  })
                : t(metrics ? 'kdRenewMetrics' : 'kdLoadMetrics')}
            </Button>
          )}
        </section>
        <section aria-label={t('kdYourSite')}>
          <span className="kd-label">{t('kdYourSite')}</span>
          {row.position ? (
            <>
              <span className="kd-big-line">
                <p className="kd-big">{Math.round(row.position.position)}</p>
                <Curve
                  values={history.map((point) => point.position)}
                  label={t('kdPositionHistory', { count: history.length })}
                  invert
                />
              </span>
              <span className="sub">
                {t(row.position.source === 'ranking' ? 'kdPositionRanking' : 'kdPositionConsole')}
              </span>
              {row.position.url ? (
                <span className="kd-detail-line">
                  <UrlLink url={row.position.url} />
                </span>
              ) : (
                <span className="kd-detail-line sub">{t('kdNoTarget')}</span>
              )}
            </>
          ) : (
            <>
              <p className="kd-big muted">–</p>
              <span className="sub">{t('kdNoPosition')}</span>
              <span className="kd-detail-line sub">
                {t('kdNoPositionHint', { domain: site.domain })}
              </span>
            </>
          )}
        </section>
      </div>
      <dl className="kd-facts">
        {facts.map((fact) => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>
    </>
  )
  const none = !!detail && !prompts.length && !related.length && !questions.length
  const renderKin = () =>
    query.isError ? (
      <LoadProblem query={query} />
    ) : !detail ? (
      <Loading label={t('loading')} />
    ) : (
      (prompts.length > 0 || related.length > 0 || questions.length > 0) && (
        <div className="kd-related-groups">
          {(prompts.length > 0 || related.length > 0) && (
            <ul className="kd-related" aria-label={t('kdRelated')}>
              {prompts.slice(0, 2).map((p) => (
                <li key={(p.model ?? '') + p.prompt}>
                  <Icon name="bot" />
                  <span>
                    {t('kdAskedBy', {
                      model: [p.provider, p.model].filter(Boolean).join(' · ') || '–',
                    })}{' '}
                    <q>{p.prompt}</q>
                  </span>
                </li>
              ))}
              {related.map((item) => (
                <RelatedLine key={item.key} item={item} show={show} />
              ))}
            </ul>
          )}
          {questions.length > 0 && (
            <ul className="kd-related" aria-label={t('kdDetailQuestions')}>
              {questions.map((item) => (
                <RelatedLine key={item.key} item={item} show={show} />
              ))}
            </ul>
          )}
        </div>
      )
    )
  return (
    <Dialog title={row.phrase} close={close} closeLabel={t('close')}>
      <div className="kd-detail" ref={box}>
        {narrow && !none ? (
          <>
            <Segments
              label={row.phrase}
              value={part}
              change={turn}
              options={[
                { value: 'figures', label: t('kdFigures') },
                { value: 'related', label: t('kdRelated') },
              ]}
            />
            <Layers
              at={part}
              of={[
                { key: 'figures', node: <div className="kd-detail">{figures}</div> },
                { key: 'related', node: renderKin() },
              ]}
            />
          </>
        ) : (
          <>
            {figures}
            {renderKin()}
          </>
        )}
        <div className="actions end">
          {move && (
            <span className="kd-move">
              <Button
                variant="ghost"
                icon="left"
                aria-label={t('kdPreviousKeyword')}
                onClick={() => move(-1)}
              />
              <Button
                variant="ghost"
                icon="right"
                aria-label={t('kdNextKeyword')}
                onClick={() => move(1)}
              />
            </span>
          )}
          {site.canStart && (
            <>
              {compareQuestion && (
                <Button
                  variant="ghost"
                  icon="compare"
                  className="icon-only"
                  aria-label={t('cvOpen')}
                  title={t('cvOpen')}
                  onClick={() => compareQuestion({ phrase: row.phrase })}
                />
              )}
              <Button icon="trend" onClick={() => track(row.key)}>
                {t('kdTrack')}
              </Button>
              <Button variant="primary" icon="bookmark" onClick={() => save(row.key)}>
                {t('kdSaveToList')}
              </Button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}

function RelatedLine({
  item,
  show,
}: {
  item: CandidateDetail['related'][number]
  show: (key: string) => void
}) {
  const { t, locale } = usePage()
  return (
    <li>
      <Icon name={item.question ? 'help' : 'search'} />
      <Button variant="link" onClick={() => show(item.key)}>
        <bdi>{item.phrase}</bdi>
      </Button>
      <span className="sub" title={t(viaLabels[item.via])}>
        {item.volume === null ? '–' : item.volume.toLocaleString(locale)}
      </span>
    </li>
  )
}
const viaLabels = { seed: 'kdViaSeed', origin: 'kdViaOrigin', topic: 'kdViaTopic' } as const
