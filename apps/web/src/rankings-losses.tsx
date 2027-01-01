import './rankings-losses.css'
import { useEffect, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  Button,
  CardEmpty,
  DataTable,
  EmptyState,
  Field,
  GhostChart,
  GhostGrid,
  GhostTable,
  Icon,
  Loading,
  Pager,
  Select,
  Trend,
  UrlLink,
  type Column,
  type SymbolName,
} from '@crawlfoundry/ui'
import {
  assessment,
  counterText,
  counterTexts,
  diagnosisTexts,
  evidenceText,
  type AheadMeasure,
  type DiagnosisCause,
  type DiagnosisSignal,
  type LossDetail,
  type RankingLoss,
  type RankingLosses,
} from '@crawlfoundry/contracts/rankings'
import { RequestError } from './api.ts'
import { usePage, type Search } from './context.ts'
import { LoadProblem, useCommand } from './evidence.tsx'
import type { Label } from './messages.ts'
import { pagerText } from './overview-pager.ts'
import { versionsFor } from './rankings-price.ts'
import { Delta } from './rankings-cards.tsx'
import { Course, shortDay } from './rankings-course.tsx'
import type { Rankings } from './rankings-data.ts'
import {
  causes,
  lossAddress,
  lossKey,
  lossRows,
  placeAddress,
  readSort,
  sortAddress,
  useAhead,
  useEvidenceFormat,
  useLoss,
  useLosses,
  useLossTask,
  type Chosen,
} from './rankings-losses-data.ts'
import { priceText, useMeasurePrice, type Measure } from './rankings-measure.tsx'
import { OriginFigure } from './supplier-value.tsx'

// Losses: the fallen keywords on the left, the open one on the right with everything that was seen
// around it on one time axis. Both cards keep their size whatever keyword is open.
export function Losses({
  r,
  measure,
  history,
  measureAll,
}: {
  r: Rankings
  measure: Measure
  // Opens the whole history of a keyword.
  history: (keyword: { id: string; phrase: string }) => void
  // The button that measures every keyword of the page.
  measureAll: ReactNode
}) {
  const { t, search, go, path } = usePage()
  const queries = useQueryClient()
  const list = useLosses(r, search)
  const first = list.data?.items[0]
  const chosen: Chosen | undefined = search.rkLoss
    ? { phrase: search.rkLoss, at: search.rkLossAt }
    : first && { phrase: first.phrase, at: lossAddress(first).rkLossAt }
  const detail = useLoss(r, chosen)
  // A link from another list names the exact keyword. Its words alone do when no other reads so.
  const found = detail.isPlaceholderData ? undefined : detail.data
  const plain = !!search.rkLossAt && !!found && !found.twin
  useEffect(() => {
    if (!plain || !search.rkLoss) return
    queries.setQueryData(lossKey(r, { phrase: search.rkLoss }), found)
    go(path, { ...search, rkLossAt: undefined }, true)
  }, [plain])
  if (list.isError) return <LoadProblem query={list} />
  if (!list.data) return <Loading label={t('loading')} />
  if (!search.rkLoss && list.data.kinds.all === 0 && !search.kwText)
    return <NoLosses r={r} data={list.data} measureAll={measureAll} />
  return (
    <>
      <div className={'rl' + (search.rkLoss ? ' rl-open-one' : '')}>
        <LossList data={list.data} chosen={chosen} stale={list.isPlaceholderData} />
        <section
          className={'panel rl-detail' + (detail.isPlaceholderData ? ' rl-stale' : '')}
          aria-busy={detail.isFetching}
        >
          {!chosen ? (
            <CardEmpty text={t('rlPick')} />
          ) : detail.isError ? (
            detail.error instanceof RequestError && detail.error.code === 'not_found' ? (
              <Unknown title={t('rlUnknownTitle')} note={t('rlUnknownNote')} />
            ) : (
              <LoadProblem query={detail} />
            )
          ) : detail.data ? (
            <Loss
              r={r}
              detail={detail.data}
              measure={measure}
              history={history}
              stale={detail.isPlaceholderData || list.isPlaceholderData}
            />
          ) : (
            <Loading label={t('loading')} />
          )}
        </section>
      </div>
      {detail.data && !detail.isError && chosen && <Stamp detail={detail.data} />}
    </>
  )
}

function NoLosses({ r, data, measureAll }: { r: Rankings; data: RankingLosses; measureAll: ReactNode }) {
  const { t, locale, search, go, path } = usePage()
  const day = shortDay(locale)
  const few = data.compared === 0
  const waiting = data.unconfirmed ? t('rlUnconfirmed', { count: data.unconfirmed }) : undefined
  return (
    <EmptyState
      state="start"
      backdrop={
        <GhostGrid columns="1fr 2fr">
          <GhostTable label={t('rlTab')} columns={[t('esColKeyword'), t('rlLoss')]} rows={9} />
          <GhostChart label={t('rlCourse')} />
        </GhostGrid>
      }
      title={t(few ? 'rlFewTitle' : 'rlNoneTitle')}
      note={
        waiting ??
        (!few
          ? t('rlNoneNote', {
              count: data.compared,
              from: day(data.period.from),
              to: day(data.period.to),
            })
          : r.baseline === 'start'
            ? t('rlFewStart', { from: day(data.period.from) })
            : t('rlFewNote'))
      }
      action={
        !few || waiting ? undefined : r.baseline === 'start' ? (
          <Button
            variant="primary"
            icon="clock"
            onClick={() => go(path, { ...search, range: '7d', page: undefined })}
          >
            {t('rlWeek')}
          </Button>
        ) : (
          measureAll
        )
      }
    />
  )
}

function Unknown({ title, note }: { title: string; note?: string }) {
  const { t, search, go, path } = usePage()
  return (
    <CardEmpty
      text={title}
      note={note}
      action={
        search.rkLoss && (
          <Button onClick={() => go(path, { ...search, rkLoss: undefined, rkLossAt: undefined })}>
            {t('rlBack')}
          </Button>
        )
      }
    />
  )
}

function LossList({
  data,
  chosen,
  stale,
}: {
  data: RankingLosses
  chosen: Chosen | undefined
  stale: boolean
}) {
  const { t, locale, search, go, path, href } = usePage()
  const n = (value: number) => value.toLocaleString(locale)
  const { sort, desc } = readSort(search.rkLossSort)
  const set = (patch: Partial<Search>, replace = false) =>
    go(path, { ...search, ...patch, page: undefined }, replace)
  const isChosen = (row: RankingLoss) =>
    row.phrase === chosen?.phrase && (chosen.at ? placeAddress(row) === chosen.at : !row.twin)
  const columns: Column<RankingLoss>[] = [
    {
      id: 'phrase',
      title: t('rkKeyword'),
      mobile: true,
      sort: () => 0,
      sortLabel: t('kdSortBy', { column: t('rkKeyword') }),
      display: (row) => {
        const next = { ...search, ...lossAddress(row) }
        return (
          <span className="rl-keyword">
            <Button
              variant="link"
              className="rl-phrase"
              href={href(path, next)}
              aria-current={isChosen(row) ? 'true' : undefined}
              title={t('rlOpen', { keyword: row.phrase })}
              onClick={() => go(path, next)}
            >
              <bdi className="rk-truncate">{row.phrase}</bdi>
            </Button>
            <span className="sub rk-truncate">{t(row.cause ? causes[row.cause][0] : 'rlNoneFor')}</span>
          </span>
        )
      },
    },
    {
      id: 'history',
      title: t('rkHistory'),
      mobile: true,
      display: (row) =>
        row.sparkline.length > 1 ? (
          <span className="rk-spark">
            <Trend
              label={t('rkHistoryOf', { keyword: row.phrase })}
              values={row.sparkline.map((p) => p.position ?? p.depth + 1)}
              reverse
            />
          </span>
        ) : (
          <span className="rk-nil">–</span>
        ),
    },
    {
      id: 'volume',
      title: t('rlVolume'),
      numeric: true,
      sort: () => 0,
      sortLabel: t('kdSortBy', { column: t('rlVolume') }),
      display: (row) =>
        row.volume === null ? (
          <span className="rk-nil">–</span>
        ) : (
          <span className="rl-volume" onClick={() => go(path, { ...search, ...lossAddress(row) })}>
            <OriginFigure field="volume" source={row.volumeSource}>
              {n(row.volume)}
            </OriginFigure>
          </span>
        ),
    },
    {
      id: 'loss',
      title: t('rlLoss'),
      numeric: true,
      mobile: true,
      sort: () => 0,
      sortLabel: t('kdSortBy', { column: t('rlLoss') }),
      display: (row) =>
        row.position === null ? (
          <span className="rk-state red">{t('rlGone')}</span>
        ) : (
          <Delta value={-row.loss} />
        ),
    },
  ]
  return (
    <section className={'panel rl-list' + (stale ? ' rl-stale' : '')} aria-busy={stale}>
      <div className="rl-tools">
        <Field
          label={t('rlSearch')}
          value={search.kwText ?? ''}
          maxLength={180}
          change={(value) => set({ kwText: value || undefined }, true)}
        />
        <Select
          label={t('rlKind')}
          value={search.rkLossKind ?? ''}
          options={[
            { value: '', label: t('rlKindAll', { count: n(data.kinds.all) }) },
            { value: 'top10', label: t('rlKindTop10', { count: n(data.kinds.top10) }) },
            { value: 'gone', label: t('rlKindGone', { count: n(data.kinds.gone) }) },
            { value: 'drop', label: t('rlKindDrop', { count: n(data.kinds.drop) }) },
          ]}
          change={(value) => set({ rkLossKind: value || undefined })}
        />
      </div>
      <div className="rl-rows">
        <DataTable
          caption={t('rlTab')}
          rows={data.items}
          columns={columns}
          identify={(row) => row.id}
          marked={isChosen}
          serverSort={{
            column: sort,
            descending: desc,
            change: (column, descending) => set({ rkLossSort: sortAddress(column, descending) }),
          }}
          empty={
            <CardEmpty
              text={t('rlNoMatch')}
              action={
                <Button onClick={() => set({ kwText: undefined, rkLossKind: undefined })}>
                  {t('rlReset')}
                </Button>
              }
            />
          }
        />
      </div>
      <Pager
        page={data.page}
        pageSize={data.pageSize}
        total={data.total}
        sizes={[lossRows]}
        change={({ page }) => go(path, { ...search, page: page > 1 ? page : undefined })}
        text={pagerText(t, locale)}
      />
    </section>
  )
}

function Loss({
  stale,
  r,
  detail,
  measure,
  history,
}: {
  r: Rankings
  detail: LossDetail
  stale: boolean
  measure: Measure
  history: (keyword: { id: string; phrase: string }) => void
}) {
  const { t, locale, search, go, path } = usePage()
  const { row, diagnosis } = detail
  return (
    <>
      <header className="panel-title">
        <Button
          className="rl-back"
          icon="left"
          onClick={() => go(path, { ...search, rkLoss: undefined, rkLossAt: undefined })}
        >
          {t('rlBack')}
        </Button>
        <h2 className="rk-truncate">
          <bdi>{row.phrase}</bdi>
        </h2>
        <Button
          variant="link"
          disabled={stale}
          onClick={() => history({ id: row.id, phrase: row.phrase })}
        >
          {t('rlHistory')}
        </Button>
      </header>
      <Figures detail={detail} />
      {diagnosis.course && <Course course={diagnosis.course} />}
      <p className="rl-assessment">{assessment(diagnosis, locale)}</p>
      <Reasons detail={detail} />
      <Ahead r={r} detail={detail} />
      <NextStep r={r} detail={detail} measure={measure} stale={stale} />
    </>
  )
}

function Figures({ detail: { row, diagnosis } }: { detail: LossDetail }) {
  const { t, locale } = usePage()
  const day = shortDay(locale)
  const n = (value: number) => Math.round(value).toLocaleString(locale)
  const iso = (time: number) => day(new Date(time).toISOString().slice(0, 10))
  const { search, estimate } = diagnosis
  const url = row.url ?? row.baseline?.url
  const place = (position: number | null | undefined) =>
    position == null ? t('rlGone') : position.toLocaleString(locale)
  return (
    <dl className="rl-figures">
      <div className="rl-main">
        <dt>
          {t('rlPosition')}
          {row.baseline && row.measuredAt !== null && (
            <>
              {', '}
              {t('rlFromTo', { from: iso(row.baseline.measuredAt), to: iso(row.measuredAt) })}
            </>
          )}
        </dt>
        <dd>
          {row.baseline && (
            <>
              <span>{place(row.baseline.position)}</span>
              <Icon name="right" />
            </>
          )}
          <b>{row.measuredAt === null ? '–' : place(row.position)}</b>
        </dd>
      </div>
      <div>
        <dt>{t('rlClicks', { days: 28 })}</dt>
        <dd>
          {search ? (
            <Change before={n(search.clicks.before)} after={n(search.clicks.after)} />
          ) : (
            <span className="rk-nil">{t('rlUnknown')}</span>
          )}
        </dd>
      </div>
      <div title={estimate ? t('rlVisitsHint', { volume: n(estimate.volume) }) : undefined}>
        <dt>{t('rlVisits')}</dt>
        <dd>
          {estimate ? (
            <Change before={n(estimate.before)} after={n(estimate.after)} />
          ) : (
            <span className="rk-nil">{t('rlUnknown')}</span>
          )}
        </dd>
      </div>
      <div className="rl-url">
        <dt>{t(row.url || !url ? 'rlPage' : 'rlPageWas')}</dt>
        <dd>{url ? <UrlLink url={url} /> : <span className="rk-nil">{t('rlUnknown')}</span>}</dd>
      </div>
    </dl>
  )
}
const Change = ({ before, after }: { before: string; after: string }) => (
  <>
    <span>{before}</span>
    <Icon name="right" />
    <span>{after}</span>
  </>
)

const strengths = {
  strong: ['rlStrong', 3],
  medium: ['rlMedium', 2],
  weak: ['rlWeak', 1],
} as const satisfies Record<DiagnosisSignal['strength'], readonly [Label, number]>

function Reasons({ detail: { diagnosis } }: { detail: LossDetail }) {
  const { t, locale } = usePage()
  const format = useEvidenceFormat()
  return (
    // Long lists scroll inside, so the card keeps its size.
    <div className="rl-reasons">
      <section tabIndex={0} aria-label={t('rlFor')}>
        <h3>{t('rlFor')}</h3>
        {diagnosis.signals.length ? (
          <ul>
            {diagnosis.signals.map((signal) => {
              const [strength, bars] = strengths[signal.strength]
              return (
                <Entry
                  key={signal.cause}
                  icon={causes[signal.cause][1]}
                  text={diagnosisTexts[signal.cause][locale].reason}
                  side={
                    <span className="rl-strength" title={t('rlStrength')}>
                      <span aria-hidden="true">
                        {[1, 2, 3].map((bar) => (
                          <i key={bar} className={bar <= bars ? 'on' : undefined} />
                        ))}
                      </span>
                      {t(strength)}
                    </span>
                  }
                >
                  {signal.cause === 'titleChanged' ? (
                    <>
                      <del>{signal.before ?? t('rlNoTitle')}</del>
                      <ins>{signal.after ?? t('rlNoTitle')}</ins>
                    </>
                  ) : (
                    evidenceText(signal, locale, format)
                  )}
                </Entry>
              )
            })}
          </ul>
        ) : (
          <CardEmpty text={t('rlNoneFor')} note={t('rlNoneForNote')} />
        )}
      </section>
      <section tabIndex={0} aria-label={t('rlAgainst') + ', ' + t('rlOpenFacts')}>
        <h3>{t('rlAgainst')}</h3>
        {diagnosis.against.length ? (
          <ul className="rl-counters">
            {diagnosis.against.map((counter) => (
              <Entry key={counter.fact} icon="check" text={counterTexts[counter.fact][locale]}>
                {'keywords' in counter ? null : counterText(counter, locale, format)}
              </Entry>
            ))}
          </ul>
        ) : (
          <p className="sub">{t('rlNoneAgainst')}</p>
        )}
        <h3>{t('rlOpenFacts')}</h3>
        {diagnosis.gaps.length ? (
          <ul>
            {diagnosis.gaps.map((gap) => (
              <Entry key={gap} icon="help" text={diagnosisTexts[gap][locale].reason}>
                {diagnosisTexts[gap][locale].step}
              </Entry>
            ))}
          </ul>
        ) : (
          <p className="sub">{t('rlNoneOpen')}</p>
        )}
      </section>
    </div>
  )
}
const Entry = ({
  icon,
  text,
  side,
  children,
}: {
  icon: SymbolName
  text: string
  side?: ReactNode
  children: ReactNode
}) => (
  <li>
    <Icon name={icon} />
    <strong>{text}</strong>
    {side}
    {children && <span className="sub">{children}</span>}
  </li>
)

const aheadLabels: Record<AheadMeasure, Label> = {
  words: 'rlAheadWords',
  headings: 'rlAheadHeadings',
  internalLinks: 'rlAheadLinks',
}
// What the pages ahead do differently, in numbers. Opening them is free and never starts by itself.
function Ahead({ r, detail }: { r: Rankings; detail: LossDetail }) {
  const { t, locale, site } = usePage()
  const command = useCommand(detail.row.id)
  const work = useAhead(r, detail)
  const { ahead } = detail.diagnosis
  const running = ahead?.state === 'running' || command.busy
  const n = (value: number) => Math.round(value).toLocaleString(locale)
  const start = site.canStart && (
    <Button
      icon={running ? 'loading' : ahead ? 'refresh' : 'compare'}
      disabled={running}
      onClick={() => command.run(work.start)}
    >
      {t(running ? 'rlAheadBusy' : ahead ? 'rlAheadAgain' : 'rlAheadStart')}
    </Button>
  )
  const filled = ahead && !running && ahead.pages > 0
  return (
    <section className="rl-ahead">
      <div>
        <h3>{t('rlAhead')}</h3>
        <p className="sub" role="status">
          {command.error !== undefined
            ? t('rlAheadUnread')
            : work.missing
              ? t('rlAheadNoList')
              : running
                ? t('rlAheadRunning')
                : !ahead
                  ? t('rlAheadNone')
                  : filled
                    ? t('rlAheadMiddle', {
                        count: ahead.pages,
                        day: shortDay(locale)(new Date(ahead.startedAt).toISOString().slice(0, 10)),
                      })
                    : t('rlAheadUnread')}
        </p>
      </div>
      {start}
      {filled && (
        <dl>
          {ahead.measures.map(({ measure, own, ahead: middle }) => (
            <div key={measure}>
              <dt>{t(aheadLabels[measure])}</dt>
              <dd>
                <b>{middle === null ? '–' : n(middle)}</b>
                <span className="sub">
                  {t('rlAheadOwn', { own: own === null ? t('rlUnknown') : n(own) })}
                </span>
              </dd>
            </div>
          ))}
          <div className="rl-topics">
            <dt>{t('rlAheadTopics')}</dt>
            <dd title={ahead.topics.join(', ')}>
              <bdi>{ahead.topics.join(', ') || t('rlAheadNoTopics')}</bdi>
            </dd>
          </div>
        </dl>
      )}
    </section>
  )
}

function NextStep({
  r,
  detail,
  measure,
  stale,
}: {
  r: Rankings
  detail: LossDetail
  measure: Measure
  stale: boolean
}) {
  const { t, locale, site, openSite } = usePage()
  const { row, diagnosis } = detail
  const command = useCommand(row.id)
  const task = useLossTask(detail)
  const versions = versionsFor([row])
  const price = useMeasurePrice(r, { selection: { ids: [row.id] } }, measure.allowed, versions)
  const measuring = row.measurement === 'measuring'
  const step = diagnosis.next && diagnosisTexts[diagnosis.next as DiagnosisCause]?.[locale].step
  const { estimate } = diagnosis
  const worth = estimate && Math.round(estimate.before - estimate.after)
  return (
    <section className="rl-next">
      <div>
        <h3>{t('rlNext')}</h3>
        <p>{step || t('rlNextNone')}</p>
        {command.error !== undefined ? (
          <p className="rl-problem" role="alert">
            {t('rlTaskFailed')}
          </p>
        ) : (
          !!worth &&
          worth > 0 && <p className="sub">{t('rlWorth', { count: worth.toLocaleString(locale) })}</p>
        )}
      </div>
      <div className="rl-actions">
        {measure.allowed && (
          <Button
            icon={measuring || measure.busy ? 'loading' : undefined}
            disabled={stale || measuring || measure.busy}
            onClick={() => measure.start.ids([row.id], versions, 100, measure.approve(price))}
          >
            {measuring
              ? t('rlMeasuring')
              : price === undefined || price.cents === null || !price.cents
                ? t('rlMeasure')
                : t(price.about ? 'rlMeasureAbout' : 'rlMeasureMost', {
                    price: priceText(price, locale, t),
                  })}
          </Button>
        )}
        {task.offered &&
          (task.created ? (
            <Button
              variant="primary"
              icon="check"
              disabled={stale || task.created.status === 'dismissed'}
              onClick={() => openSite(site, '/action', { task: task.created!.packageId })}
            >
              {t(task.created.status === 'dismissed' ? 'rlTaskGone' : 'rlTaskOpen')}
            </Button>
          ) : (
            <Button
              variant="primary"
              icon="list"
              disabled={stale || command.busy}
              onClick={() => command.run(task.create)}
            >
              {t('rlTask')}
            </Button>
          ))}
      </div>
    </section>
  )
}

function Stamp({ detail: { row } }: { detail: LossDetail }) {
  const { t, locale } = usePage()
  if (row.measuredAt === null) return null
  const region = new Intl.DisplayNames(locale, { type: 'region' }).of(row.market) ?? row.market
  return (
    <p className="sub rl-stamp">
      {t('rlStamp', {
        date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
          row.measuredAt,
        ),
        market: row.location ?? region,
        device: t(row.device === 'mobile' ? 'rkMobile' : 'rkDesktop'),
      })}{' '}
      {t('rlLegend')}
    </p>
  )
}
