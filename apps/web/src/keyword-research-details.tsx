import type { ReactNode } from 'react'
import { Badge, Button, Icon, Panel, type Tone } from '@crawlfoundry/ui'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import { usePage, displayDate } from './context.ts'
import type { Label, Locale, Translate } from './messages.ts'
import { useSiteQuery, ResultPanel } from './feature-state.tsx'
import { positionText, MarketInfo } from './keyword-library.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { regionParams } from './keyword-research-opportunities.ts'
import { Recent } from './keyword-detail.tsx'
import { calculatorResults, sampleTrend } from './keyword-research-examples.ts'
import { matchesPosition, reason, type Idea } from './keyword-research-data.ts'

export const origins = {
  library: 'krDb',
  search: 'krConsole',
  landing: 'krPageOrigin',
  related: 'krSharedOrigin',
  autocomplete: 'krAutocomplete',
  questions: 'krAutocomplete',
  audit: 'krAudit',
  sample: 'krExample',
  sampleAuto: 'krAutocomplete',
  sampleAI: 'krAI',
} as const satisfies Record<Idea['source'], Label>

export function intentLabel(intent: Idea['intent'], t: Translate) {
  const keys = {
    informational: 'kwIntentInformational',
    commercial: 'kwIntentCommercial',
    transactional: 'kwIntentTransactional',
    navigational: 'kwIntentNavigational',
  } as const
  return intent ? t(keys[intent]) : '–'
}

export function KeywordReason({ row }: { row: Idea }) {
  const { t } = usePage()
  const key = reason(row)
  if (!key) return null
  const tone =
    key === 'krClicksDrop' || key === 'krSampleDrop' || key === 'krRankLost' || key === 'krRankDown'
      ? 'red'
      : key === 'krGap' || key === 'krCompetitorAhead' || key === 'krSeenNoClicks'
        ? 'amber'
        : key === 'krOutside' || key === 'krSamplePage' || key === 'krPagesGroup'
          ? 'neutral'
          : 'teal'
  return (
    <Badge tone={tone}>
      {key === 'krRankLost' ? t(key, { depth: row.keyword?.position?.depth ?? '' }) : t(key)}
    </Badge>
  )
}

function facts(items: [string, ReactNode][]) {
  return (
    <dl className="kwr-facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? '–'}</dd>
        </div>
      ))}
    </dl>
  )
}
function price(cpc: Idea['cpc'], locale: Locale) {
  return cpc
    ? new Intl.NumberFormat(locale, { style: 'currency', currency: cpc.currency }).format(
        cpc.minor / 100,
      )
    : '–'
}
export function difficulty(score: number, t: Translate) {
  return t(
    score < 30
      ? 'krEasyScore'
      : score < 50
        ? 'krMediumScore'
        : score < 70
          ? 'krHardScore'
          : 'krVeryHardScore',
  )
}

function HistoryChart({ values, label }: { values: number[]; label: string }) {
  const { t, locale } = usePage()
  const peak = Math.max(1, ...values)
  return (
    <div className="kwr-chart">
      <strong className="sub">{label}</strong>
      <svg
        viewBox={'0 0 ' + values.length * 20 + ' 54'}
        role="img"
        aria-label={t('kwTrend') + ' ' + values.map((v) => v.toLocaleString(locale)).join(', ')}
        preserveAspectRatio="none"
      >
        {values.map((value, i) => {
          const h = (50 * value) / peak
          return (
            <rect
              key={i}
              x={i * 20 + 2}
              y={52 - h}
              width={16}
              height={h}
              rx={2}
              fill="currentColor"
              opacity={i === values.length - 1 ? 1 : 0.32}
            />
          )
        })}
      </svg>
    </div>
  )
}

export function SampleSummary({ show }: { show: () => void }) {
  const { t, locale } = usePage()
  return (
    <Panel className="kwr-overview">
      <div className="feature-toolbar feature-row split">
        <span className="grow">{t('krExampleSummary')}</span>
        <Button variant="link" onClick={show}>
          {t('krGoTopic')}
          <Icon name="next" />
        </Button>
      </div>
      <div className="kwr-summary">
        {facts([
          [t('kwVolume'), (60500).toLocaleString(locale)],
          [
            t('kwDifficulty'),
            <>
              47 <span className="sub">{difficulty(47, t)}</span>
            </>,
          ],
          [t('kwCpc'), price({ minor: 284, currency: 'EUR' }, locale)],
          [t('kwTrend'), '+18 %'],
        ])}
        <HistoryChart values={sampleTrend} label={t('kwTrend') + ' · 2026'} />
      </div>
    </Panel>
  )
}

function SavedResults({ entry }: { entry: KeywordRow }) {
  const { client, t, site } = usePage()
  const query = useSiteQuery(['keyword', entry.id], (signal) => client.keyword(entry.id, signal))
  return (
    <ResultPanel query={query}>
      {({ results, workspaceId, entry: current }) =>
        results &&
        workspaceId === site.workspaceId &&
        current.id === entry.id &&
        current.version === entry.version &&
        matchesPosition(results, entry.position) ? (
          <div>
            <div className="feature-toolbar">
              <strong>{t('kwSerp')}</strong>
              <span className="sub">{t(readingLabel(results.source))}</span>
              <Recent at={results.observedAt} days={1} />
            </div>
            <ol className="kwr-results">
              {results.value.results.slice(0, 10).map((item) => {
                const host = new URL(item.url).hostname
                return (
                  <li key={item.absolute} className={host === site.domain ? 'kwr-own' : undefined}>
                    <span>{item.absolute}</span>
                    <div>
                      <strong>{host}</strong>
                      <div className="sub">{item.title ?? item.url}</div>
                    </div>
                  </li>
                )
              })}
            </ol>
          </div>
        ) : null
      }
    </ResultPanel>
  )
}
function CalculatorResults() {
  const { t } = usePage()
  return (
    <>
      <div className="feature-toolbar feature-row split">
        <strong>{t('kwSerp')}</strong>
        <span className="sub">{t('krStrength')}</span>
      </div>
      <ol className="kwr-results">
        {calculatorResults.map(([host, title, power], i) => (
          <li className={host === 'alpenrad.de' ? 'kwr-own' : undefined} key={host}>
            <span>{i + 1}</span>
            <div>
              <strong>{host}</strong>
              <div className="sub truncate" title={title}>
                {title}
              </div>
            </div>
            <span>{power}</span>
          </li>
        ))}
      </ol>
    </>
  )
}

export function Details({
  row,
  example,
  choose,
  back,
}: {
  row: Idea
  example: boolean
  choose: (phrase: string) => void
  back: () => void
}) {
  const { t, locale, site, openSite, search } = usePage()
  const { keyword, query, difficulty: score } = row
  const metrics = keyword?.metrics
  const trend = metrics?.value.trend ?? []
  const style: Tone = score != null && score < 30 ? 'teal' : 'neutral'
  return (
    <section
      tabIndex={0}
      aria-label={t('krDetails', { term: row.phrase })}
      className="kwr-detail stack compact"
    >
      <Button className="kwr-back" icon="left" onClick={back}>
        {t('krOpenResults')}
      </Button>
      <Panel title={row.phrase}>
        <div className="feature-toolbar">
          <Badge>{t(origins[row.source])}</Badge>
          <KeywordReason row={row} />
          {row.rival && <span className="sub">{t('krSampleRival', row.rival)}</span>}
          {row.pages && (
            <span className="sub">{row.pages > 1 ? t('krPages', { count: row.pages }) : row.topic}</span>
          )}
          {(row.alsoSaved || row.savedId) && <Badge>{t('krRepeated')}</Badge>}
          {keyword && <MarketInfo row={keyword} />}
        </div>
        {row.shared && (
          <div className="feature-footer stack compact kwr-shared">
            <span className="sub">{t('krSharedWith')}</span>
            <strong>
              <bdi>{row.shared.via}</bdi>
            </strong>
            <bdi>{row.shared.page}</bdi>
            {row.shared.count > 1 && (
              <span className="sub">{t('krSharedMore', { count: row.shared.count })}</span>
            )}
          </div>
        )}
        {row.audit ? (
          <div className="stack compact kwr-shared">
            {row.audit.map((item) => (
              <div key={item.kind + item.path} className="feature-footer stack compact">
                <strong>{t(item.kind)}</strong>
                <bdi>{item.text}</bdi>
                <span className="sub">
                  {item.from && (
                    <>
                      <bdi>{item.from}</bdi> →{' '}
                    </>
                  )}
                  <bdi>{item.path}</bdi>
                </span>
              </div>
            ))}
          </div>
        ) : query ? (
          <>
            {facts([
              [t('msClicks'), query.clicks.toLocaleString(locale)],
              [t('msImpressions'), query.impressions.toLocaleString(locale)],
              [t('msPosition'), query.position?.toLocaleString(locale, { maximumFractionDigits: 1 })],
              [
                t('msCtr'),
                query.impressions
                  ? (query.clicks / query.impressions).toLocaleString(locale, {
                      style: 'percent',
                      maximumFractionDigits: 2,
                    })
                  : '–',
              ],
            ])}
            {query.previous && (
              <div className="feature-footer">
                <strong>{t('krPrevious')}</strong>
                {facts([
                  [t('msClicks'), query.previous.clicks.toLocaleString(locale)],
                  [t('msImpressions'), query.previous.impressions.toLocaleString(locale)],
                  [
                    t('msPosition'),
                    query.previous.position?.toLocaleString(locale, { maximumFractionDigits: 1 }),
                  ],
                ])}
              </div>
            )}
            <div className="feature-footer">
              <Button variant="link" onClick={() => openSite(site, '/uebersicht', { tab: 'google' })}>
                {t('krGscOpen')}
                <Icon name="next" />
              </Button>
            </div>
          </>
        ) : row.id === 'seed' && example ? (
          <p className="feature-pad sub">{t('krSampleNoMetrics')}</p>
        ) : row.source === 'autocomplete' ? (
          <p className="feature-pad sub">{t('krUnmeasured')}</p>
        ) : (
          <>
            {facts([
              [t('kwVolume'), row.volume?.toLocaleString(locale)],
              [t('kwCpc'), price(row.cpc, locale)],
              [t('kwPosition'), keyword ? positionText(keyword.position, t) : row.position],
            ])}
            {metrics && (
              <div className="feature-footer sub">
                {t(readingLabel(metrics.source))} · {displayDate(metrics.observedAt, locale)}
              </div>
            )}
            {score != null && (
              <div className="feature-footer stack compact">
                <div className="feature-row split">
                  <span>{t('kwDifficulty')}</span>
                  <Badge tone={style}>
                    {score} / 100 · {difficulty(score, t)}
                  </Badge>
                </div>
                <meter
                  value={score}
                  min={0}
                  max={100}
                  low={30}
                  high={50}
                  optimum={0}
                  aria-label={t('kwDifficulty')}
                />
                <p className="sub">{t(score < 30 ? 'krLow' : score < 50 ? 'krInspect' : 'krHard')}</p>
              </div>
            )}
            {trend.length > 1 && (
              <HistoryChart
                values={trend.map((p) => p.volume)}
                label={
                  t('krDemand') +
                  ' · ' +
                  trend[0]?.month.slice(0, 7) +
                  ' – ' +
                  trend.at(-1)?.month.slice(0, 7)
                }
              />
            )}
            {example && row.id === 'k6' && <CalculatorResults />}
            {keyword?.position && <SavedResults entry={keyword} />}
          </>
        )}
        {keyword && (
          <div className="feature-footer">
            <Button
              variant="link"
              onClick={() =>
                openSite(site, '/keyword', {
                  term: keyword.id,
                  origin: 'research',
                  ...regionParams(keyword),
                })
              }
            >
              {t('kwDetails')}
              <Icon name="next" />
            </Button>
          </div>
        )}
        {row.savedId && (
          <div className="feature-footer">
            <Button
              variant="link"
              onClick={() =>
                openSite(site, '/keyword', {
                  term: row.savedId,
                  origin: 'research',
                  kwMarket: search.kwMarket,
                  kwLanguage: search.kwLanguage,
                  kwDevice: search.kwDevice,
                })
              }
            >
              {t('kwDetails')}
              <Icon name="next" />
            </Button>
          </div>
        )}
        {(example || row.shared || row.audit || row.source === 'autocomplete') && (
          <div className="feature-footer">
            <Button icon="search" onClick={() => choose(row.phrase)}>
              {t('krPick')}
            </Button>
          </div>
        )}
      </Panel>
    </section>
  )
}
