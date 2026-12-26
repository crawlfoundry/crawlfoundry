import { useMemo, useState } from 'react'
import { DataTable, Select, SiteMark, UrlLink, type Column } from '@crawlfoundry/ui'
import type { Measure, PageKind, PageSign } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { median } from '@crawlfoundry/contracts/domain-field'
import type { ComparedPage, ComparisonReading } from '@crawlfoundry/contracts/result-pages'
import { useWidth } from './backlinks-charts.tsx'
import { usePage } from './context.ts'
import { unreadLabel } from './unread-label.ts'
import { Num } from './domain-view-parts.tsx'
import type { Label } from './messages.ts'

// The figures of a comparison: one scale each, the words and headings beside each other, and a
// table with the values of every page.
const measureLabel = {
  words: 'srpWords',
  headings: 'srpHeadings',
  internalLinks: 'srpLinksIn',
  externalLinks: 'srpLinksOut',
  authority: 'srpAuthority',
} as const satisfies Record<Measure, Label>
const kindLabel = {
  offer: 'srpKindOffer',
  guide: 'srpKindGuide',
  home: 'srpKindHome',
  other: 'srpKindOther',
} as const satisfies Record<PageKind, Label>
const usualLabel = {
  offer: 'srpUsualOffer',
  guide: 'srpUsualGuide',
  home: 'srpUsualHome',
  all: 'srpUsualAll',
} as const satisfies Record<Exclude<PageKind, 'other'> | 'all', Label>
const signLabel = {
  root_address: 'srpSignRoot',
  product_data: 'srpSignProduct',
  article_data: 'srpSignArticle',
  cart_button: 'srpSignCart',
  price_list: 'srpSignPrices',
  publish_date: 'srpSignDate',
  path_words: 'srpSignPath',
  mixed: 'srpSignMixed',
  none: 'srpSignNone',
} as const satisfies Record<PageSign, Label>

type Reading = ComparisonReading['measures'][number]
// Links to others are no aim of their own. Everything else is short of what is usual or not.
const toneOf = ({ measure, median, gap }: Reading) =>
  measure === 'externalLinks' || gap === null || median === null
    ? 'neutral'
    : gap === 0
      ? 'good'
      : gap * 2 >= median
        ? 'bad'
        : 'warn'
const whole = (value: number | null, locale: string) =>
  value === null ? '–' : Math.round(value).toLocaleString(locale)

type Parts = {
  own: ComparedPage
  pages: ComparedPage[]
  reading: ComparisonReading
  // Whether a page belongs to those the usual values come from.
  counts: (page: ComparedPage) => boolean
}

export function Scales({ own, pages, reading, counts }: Parts) {
  const { t, locale } = usePage()
  // The place under the pointer is marked on every scale at once.
  const [over, setOver] = useState<number>()
  return (
    <div className="srp-scales">
      {reading.measures.map((entry) => {
        const { measure } = entry
        const label = t(measureLabel[measure])
        const values = [own, ...pages].flatMap((page) => page[measure] ?? [])
        return (
          <div key={measure} className="srp-scale">
            <span>{label}</span>
            <Num big text={whole(entry.own, locale)} tone={toneOf(entry)} />
            {entry.median === null ? (
              <p className="sub">{t(measure === 'authority' ? 'srpNoAuthority' : 'srpNoValues')}</p>
            ) : (
              <Scale
                {...{ entry, label, over, setOver }}
                // Every page keeps its place whatever is counted, so switching moves nothing.
                high={measure === 'authority' ? 100 : Math.max(1, ...values)}
                marks={pages.flatMap((page) => {
                  const value = page[measure]
                  const { position, host } = page
                  return value === null
                    ? []
                    : [{ value, place: position ?? 0, host, out: !counts(page) }]
                })}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

const size = 20
const step = size + 2
// Where the numbered marks stand: over their value, or beside each other where they would touch.
function spread(wanted: number[], width: number) {
  type Group = { sum: number; count: number }
  const groups: Group[] = []
  const first = ({ sum, count }: Group) =>
    Math.max(size / 2, Math.min(sum / count, width - size / 2 - (count - 1) * step))
  for (const x of wanted) {
    let group: Group = { sum: x, count: 1 }
    for (;;) {
      const before = groups.at(-1)
      if (!before || first(before) + before.count * step <= first(group)) break
      groups.pop()
      group = {
        sum: before.sum + group.sum - before.count * group.count * step,
        count: before.count + group.count,
      }
    }
    groups.push(group)
  }
  return groups.flatMap((group) =>
    Array.from({ length: group.count }, (_, i) => first(group) + i * step),
  )
}

// out: a page of another kind that does not count.
type Mark = { value: number; place: number; host: string; out: boolean }
function Scale({
  entry: { own, median, lowest, highest },
  label,
  high,
  marks,
  over,
  setOver,
}: {
  entry: Reading
  label: string
  high: number
  marks: Mark[]
  over: number | undefined
  setOver: (place: number | undefined) => void
}) {
  const { t, locale } = usePage()
  const { ref, width } = useWidth<HTMLDivElement>(520)
  const pad = 9
  const x = (value: number) => pad + (value / high) * (width - 2 * pad)
  const sorted = [...marks].sort((a, b) => a.value - b.value || a.place - b.place)
  const at = spread(
    sorted.map(({ value }) => x(value)),
    width,
  )
  const usual = x(median ?? 0)
  const text = t('srpUsualIs', { value: whole(median, locale) })
  // About as wide as it is drawn: enough to keep it inside and the ends clear of it.
  const half = text.length * 3.4
  const middle = Math.max(half, Math.min(usual, width - half))
  const line = 38
  return (
    <div ref={ref}>
      <svg
        role="img"
        viewBox={`0 0 ${width} 62`}
        height={62}
        aria-label={t('srpScaleOf', {
          ...{ name: label, own: whole(own, locale), usual: whole(median, locale) },
          ...{ low: whole(lowest, locale), high: whole(highest, locale) },
        })}
      >
        <line className="srp-axis" x1={pad} x2={width - pad} y1={line} y2={line} />
        {sorted.map(({ value, place, host, out }, i) => (
          <g
            key={place}
            className={'srp-mark' + (out ? ' out' : '') + (over === place ? ' over' : '')}
            onPointerEnter={() => setOver(place)}
            onPointerLeave={() => setOver(undefined)}
          >
            <title>{t('srpMarkOf', { place, host, value: whole(value, locale) })}</title>
            <path d={`M${at[i]} ${size + 1}L${x(value)} ${line - 5}V${line + 4}`} />
            <circle cx={at[i]} cy={size / 2 + 1} r={size / 2} />
            <text x={at[i]} y={size / 2 + 5}>
              {place}
            </text>
          </g>
        ))}
        <rect className="srp-usual" x={usual - 1.5} y={line - 9} width={3} height={18} rx={1.5} />
        <text className="srp-usual-text" x={middle} y={59}>
          {text}
        </text>
        {middle - half > 24 && (
          <text className="srp-end" x={pad} y={59}>
            0
          </text>
        )}
        {middle + half < width - 60 && (
          <text className="srp-end high" x={width - pad} y={59}>
            {whole(high, locale)}
          </text>
        )}
        {own !== null && <circle className="srp-own-mark" cx={x(own)} cy={line} r={7} />}
      </svg>
    </div>
  )
}

export function Topics({ reading, known }: { reading: ComparisonReading; known: boolean }) {
  const { t } = usePage()
  const { topics, compared, missing } = reading
  const more = (missing[0] ?? 0) - topics.length
  return (
    <section className="srp-topics" aria-label={t('srpMissingWords')}>
      <h3 className="srp-head">{t('srpMissingWords')}</h3>
      {/* A list of any length has the same room and scrolls inside. */}
      <ul className="srp-chips" tabIndex={0}>
        {topics.map(({ word, pages }) => (
          <li key={word}>
            <bdi>{word}</bdi>
            <span className="sub">{t('srpOnPages', { pages, all: compared })}</span>
          </li>
        ))}
        {more > 0 && <li className="srp-plain">{t('srpMoreWords', { count: more })}</li>}
        {!topics.length && (
          <li className="srp-plain">
            {t(!known ? 'srpTopicsUnread' : compared < 3 ? 'srpTopicsFew' : 'srpTopicsNone')}
          </li>
        )}
      </ul>
      <p className="sub">{t('srpTopicsHint')}</p>
    </section>
  )
}

export function Outlines({ own, pages }: Pick<Parts, 'own' | 'pages'>) {
  const { t } = usePage()
  const others = pages.filter(({ outline }) => outline.length)
  const [chosen, setChosen] = useState<string>()
  // The best page of the same kind says most, otherwise the best one.
  const usual = others.find(({ kind }) => kind === own.kind && kind !== 'other') ?? others[0]
  const other = others.find(({ position }) => String(position) === chosen) ?? usual
  const list = (outline: ComparedPage['outline'], label: string) => (
    <ol tabIndex={0} aria-label={label}>
      {outline.map(({ level, text }, i) => (
        <li key={i} data-level={Math.min(level, 4)}>
          {text}
        </li>
      ))}
      {!outline.length && <li className="sub">{t('srpNoHeadings')}</li>}
    </ol>
  )
  return (
    <section className="panel srp-outlines" aria-label={t('srpOutlines')}>
      <div>
        <h2>{t('srpOwnOutline')}</h2>
        {list(own.outline, t('srpOwnOutline'))}
      </div>
      <div>
        <header>
          <h2>{t('srpOtherOutline')}</h2>
          {other && (
            <Select
              label={t('srpOtherOutline')}
              value={String(other.position)}
              options={others.map(({ position, host }) => ({
                value: String(position),
                label: t('srpPlaceOf', { place: position ?? 0, host }),
              }))}
              change={setChosen}
            />
          )}
        </header>
        {list(other?.outline ?? [], t('srpOtherOutline'))}
      </div>
    </section>
  )
}

type Row = { page: ComparedPage; missing: number | null; own: boolean; counted: boolean }
export function ComparedTable({
  own,
  pages,
  reading,
  counts,
  basis,
}: Parts & { basis: Exclude<PageKind, 'other'> | 'all' }) {
  const { t, locale } = usePage()
  const byMeasure = new Map(reading.measures.map((entry) => [entry.measure, entry]))
  // The order of the results, the own page at its place or at the end.
  const rows = useMemo(
    () =>
      [own, ...pages]
        .map((page, i): Row => {
          const missing = reading.missing[i] ?? null
          return { page, missing, own: page === own, counted: page === own || counts(page) }
        })
        .sort((a, b) => (a.page.position ?? 1000) - (b.page.position ?? 1000)),
    [own, pages, reading],
  )
  const amount = (measure: Measure): Column<Row> => ({
    ...{ id: measure, title: t(measureLabel[measure]), numeric: true, mobile: true },
    sort: ({ page }) => page[measure] ?? -1,
    display: ({ page, own }) => {
      const entry = byMeasure.get(measure)
      const text = whole(page[measure], locale)
      return own && entry && page[measure] !== null ? <Num text={text} tone={toneOf(entry)} /> : text
    },
  })
  const lacking = reading.missing.slice(1).filter((_, i) => counts(pages[i]!))
  const columns: Column<Row>[] = [
    {
      ...{ id: 'place', title: t('srpPlace'), mobile: true },
      sort: ({ page }) => page.position ?? 1000,
      display: ({ page }) => <span className="srp-place-number">{page.position ?? '–'}</span>,
    },
    {
      ...{ id: 'page', title: t('srpPageColumn'), mobile: true },
      sort: ({ page }) => page.host,
      display: ({ page: { host, url, state, reason } }) => (
        <span className="srp-site-cell">
          <SiteMark domain={host} />
          <span>
            <bdi title={host}>{host}</bdi>
            {state === 'unreachable' ? (
              <span className="sub">{t(unreadLabel(reason))}</span>
            ) : (
              url && <UrlLink url={url} />
            )}
          </span>
        </span>
      ),
    },
    {
      ...{ id: 'kind', title: t('srpKind'), mobile: true },
      sort: ({ page }) => (page.kind ? t(kindLabel[page.kind]) : '~'),
      display: ({ page: { kind, sign } }) =>
        kind && sign ? (
          <span className="srp-kind">
            {t(kindLabel[kind])}
            <span className="sub">{t(signLabel[sign])}</span>
          </span>
        ) : (
          '–'
        ),
    },
    amount('words'),
    amount('headings'),
    amount('internalLinks'),
    amount('externalLinks'),
    amount('authority'),
    {
      ...{ id: 'missing', title: t('srpMissingShort'), numeric: true, mobile: true },
      sort: ({ missing }) => missing ?? 1000,
      display: ({ missing, own }) =>
        own && missing !== null ? (
          <Num text={String(missing)} tone={missing ? 'bad' : 'good'} />
        ) : (
          (missing ?? '–')
        ),
    },
  ]
  const foot = ({ id }: Column<Row>) => {
    if (id === 'page') return t(usualLabel[basis])
    if (id === 'missing') return whole(median(lacking.flatMap((count) => count ?? [])), locale)
    const entry = reading.measures.find(({ measure }) => measure === id)
    return entry ? whole(entry.median, locale) : null
  }
  return (
    <section className="panel srp-table" aria-label={t('srpEveryHit')}>
      <header className="panel-title">
        <h2>{t('srpEveryHit')}</h2>
      </header>
      <div>
        <DataTable
          caption={t('srpEveryHit')}
          {...{ rows, columns, foot }}
          identify={({ page, own }) => (own ? 'own' : String(page.position))}
          marked={({ own }) => own}
          empty={null}
        />
      </div>
    </section>
  )
}
