import type { ReactNode } from 'react'
import { ActionMenu, Button, Icon, type MenuAction } from '@crawlfoundry/ui'
import type { CompetitorHeatmap } from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import { pathOf } from './backlinks-rows.tsx'
import { bestOf, type Place, type Word, type WordKind, type Words } from './competitors-words-data.ts'
import type { WordActions } from './competitors-words-actions.tsx'
import { DomainName } from './competitors-parts.tsx'
import { Difficulty, intentLabels } from './keyword-discovery-table.tsx'
import { PosChip } from './rankings-heatmap.tsx'
import { OriginFigure } from './supplier-value.tsx'
import { Detail } from './visibility-split.tsx'

// One keyword beside the list: its figures, what helps next and the place and page of every
// domain, best first.

export const kindTexts = {
  gap: { name: 'cgGap', why: 'cgGapWhy', next: 'cgGapNext' },
  weaker: { name: 'cgWeaker', why: 'cgWeakerWhy', next: 'cgImprove' },
  shared: { name: 'cgShared', why: 'cgSharedWhy', next: 'cgImprove' },
  stronger: { name: 'cgStronger', why: 'cgStrongerWhy', next: 'cgHold' },
  onlyUs: { name: 'cgOnlyUs', why: 'cgOnlyUsWhy', next: 'cgHold' },
} as const satisfies Record<WordKind, Record<'name' | 'why' | 'next', string>>

type HeatClass = NonNullable<CompetitorHeatmap['rows'][number]['own']>['class']
const classOf = (position: number): HeatClass =>
  position <= 3
    ? 'top3'
    : position <= 10
      ? 'top10'
      : position <= 20
        ? 'top20'
        : position <= 50
          ? 'top50'
          : 'top100'
const noPlace = {
  unranked: 'cgNotTop',
  partial: 'cgNotInPart',
  missing: 'cgNoList',
} as const satisfies Record<NonNullable<Place['why']>, string>

// A place as a chip in the colour of its band, or a dash that says why there is none.
export function PlaceChip({ place }: { place: Place | undefined }) {
  const { t } = usePage()
  if (!place) return <PosChip cell={null} title={t('cgNoRival')} />
  const { position, side, why } = place
  return position === null ? (
    <PosChip cell={null} title={t(noPlace[why ?? 'unranked'])} />
  ) : (
    <PosChip
      cell={{ position, depth: 100, class: classOf(position) }}
      title={t('cgPlaceOf', { position, domain: side.host })}
    />
  )
}
export function Wants({ intent }: { intent: Word['intent'] }) {
  const { t } = usePage()
  return intent ? (
    <span className={'kd-intent ' + intent}>{t(intentLabels[intent])}</span>
  ) : (
    <span title={t('cgNoIntent')}>–</span>
  )
}
export function Hard({ value }: { value: Word['difficulty'] }) {
  const { t } = usePage()
  return value == null ? (
    <span title={t('cgNoFigure')}>–</span>
  ) : (
    <span title={t(value < 30 ? 'cgEasy' : value < 60 ? 'cgMiddle' : 'cgHard', { value })}>
      <Difficulty value={value} />
    </span>
  )
}
export function Searches({ word }: { word: Word }) {
  const { t, locale } = usePage()
  return word.volume === null ? (
    <span title={t('cgNoFigure')}>–</span>
  ) : (
    <OriginFigure field="volume" source={word.source}>
      {word.volume.toLocaleString(locale)}
    </OriginFigure>
  )
}
export function Visits({ value, about = false }: { value: Word['traffic']; about?: boolean }) {
  const { t, locale } = usePage()
  const shown = value == null ? undefined : Math.round(value)
  if (shown === undefined) return <span title={t('cgNoFigure')}>–</span>
  const text = shown.toLocaleString(locale)
  return <span title={t('cgVisitsHint')}>{about ? t('cgAbout', { value: text }) : text}</span>
}

// The path as people write it.
const readable = (url: string) => {
  const path = pathOf(url)
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

const Fact = ({ name, hint, children }: { name: string; hint?: string; children: ReactNode }) => (
  <div>
    <dt title={hint}>{name}</dt>
    <dd>{children}</dd>
  </div>
)

export function WordPane({
  word,
  words,
  actions,
  close,
}: {
  word: Word
  words: Words
  actions: WordActions
  close: () => void
}) {
  const { t, site, search, openSite } = usePage()
  const { shown: kind, source } = words
  const texts = kindTexts[kind]
  const best = bestOf(word)
  const beside = word.rivals.filter((place) => place.position !== null).length
  const places = [word.own, ...word.rivals].sort(
    (a, b) => (a.position ?? 101) - (b.position ?? 101) || a.side.index - b.side.index,
  )
  const { phrase } = word
  const menu: MenuAction[] = [
    ...(actions.keep
      ? [
          {
            id: 'keep',
            label: t('cgKeep'),
            icon: 'bookmark' as const,
            act: () => actions.save([phrase]),
          },
        ]
      : []),
    ...(actions.tasks
      ? [{ id: 'task', label: t('cgTask'), icon: 'jobs' as const, act: () => actions.task([phrase]) }]
      : []),
    ...(actions.hides
      ? [
          actions.hidden
            ? { id: 'show', label: t('cgShow'), icon: 'eye' as const, act: () => actions.show([phrase]) }
            : {
                ...{ id: 'hide', label: t('cgHide'), icon: 'unwatch' as const },
                act: () => {
                  close()
                  actions.hide([phrase])
                },
              },
        ]
      : []),
  ]
  // The comparison knows no page of your own. The list of your rankings names it.
  const own = () =>
    source === 'tracked'
      ? openSite(site, '/keyword', { term: word.id, origin: 'tracking', zeit: search.zeit })
      : openSite(site, '/domain', {
          doTab: 'rankings',
          doList: 'keywords',
          filter: phrase.slice(0, 64).replace(/[\uD800-\uDBFF]$/, ''),
          kwMarket: search.kwMarket,
          kwLanguage: search.kwLanguage,
          kwDevice: search.kwDevice,
          kwLocation: search.kwLocation,
        })
  const holds = kind === 'stronger' || kind === 'onlyUs'
  return (
    <Detail
      title={<bdi>{phrase}</bdi>}
      sub={`${t(texts.name)}. ${t(kind === 'onlyUs' && source === 'tracked' ? 'cgOnlyUsTracked' : texts.why)}`}
      tools={menu.length > 0 && <ActionMenu label={t('cgMore')} items={menu} />}
      close={close}
    >
      <dl className="kv-part cg-facts">
        <Fact name={t('cgVolume')}>
          <Searches word={word} />
        </Fact>
        {word.difficulty !== undefined && (
          <Fact name={t('caDifficulty')}>
            <Hard value={word.difficulty} />
          </Fact>
        )}
        {word.intent !== undefined && (
          <Fact name={t('cgIntent')}>
            <Wants intent={word.intent} />
          </Fact>
        )}
        {word.traffic !== undefined && kind !== 'onlyUs' && (
          <Fact name={t('cgTheirVisits')} hint={t('cgVisitsHint')}>
            <Visits value={word.traffic} about />
          </Fact>
        )}
      </dl>
      <div className="kv-part cg-next">
        <div>
          <strong>{t(texts.next)}</strong>
          <p>
            {best
              ? t('cgBeside', { count: beside, all: word.rivals.length, position: best.position! })
              : t('cgNobody')}
          </p>
        </div>
        {holds ? (
          <Button icon="eye" onClick={own}>
            {t(source === 'tracked' ? 'cgOpenCourse' : 'cgOpenPage')}
          </Button>
        ) : (
          actions.plans && (
            <Button variant="primary" icon="pages" onClick={() => actions.plan(phrase)}>
              {t('cgPlan')}
            </Button>
          )
        )}
      </div>
      <ol className="cg-ranks" aria-label={t('cgPlaces')}>
        {places.map((place) => (
          <li key={place.side.host} className={place.side.own ? 'own' : undefined}>
            <PlaceChip place={place} />
            <span>
              <DomainName side={place.side} />
              {place.position === null ? (
                <small>{t(noPlace[place.why ?? 'unranked'])}</small>
              ) : (
                place.url && (
                  <small className="ca-truncate" title={place.url}>
                    <bdi>{readable(place.url)}</bdi>
                  </small>
                )
              )}
            </span>
            {place.url && (
              <a
                className="btn ghost icon-only"
                href={place.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('cgOpenAt', { domain: place.side.host })}
                title={t('cgOpenAt', { domain: place.side.host })}
              >
                <Icon name="external" />
              </a>
            )}
          </li>
        ))}
      </ol>
    </Detail>
  )
}
