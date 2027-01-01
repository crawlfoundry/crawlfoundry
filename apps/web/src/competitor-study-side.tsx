import { useCallback, useState, type ReactNode } from 'react'
import {
  featureNames,
  isMark,
  type Feature,
  type Pattern,
  type StudyPage,
  type StudyResult,
  type Topic,
} from '@crawlfoundry/contracts/competitor-study'
import { Button, Icon, Pager } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { BackButton } from './competitor-study-map.tsx'
import {
  featureName,
  ownKnown,
  ownSide,
  pathOf,
  useStudyWords,
  type StudyWords,
} from './competitor-study-words.ts'
import { pagerText } from './overview-pager.ts'
import type { Translate } from './messages.ts'

// What stands beside the map: what works better there, one article or one topic.

const findings = 5
// So many pages make the share of a topic hold.
const enough = 12
export function Share({ part, tone = 'strong' }: { part: number; tone?: 'strong' | 'weak' | 'own' }) {
  const width = Math.min(1, Math.max(0.02, part)) * 100
  return (
    <svg className={'cst-share ' + tone} aria-hidden="true">
      <rect width={width + '%'} height="6" rx="3" />
    </svg>
  )
}

function Bar({
  name,
  share,
  text,
  tone,
}: {
  name: string
  share: number
  text: string
  tone: 'strong' | 'weak' | 'own'
}) {
  return (
    <span className="cst-bar">
      <span>{name}</span>
      <Share part={share} tone={tone} />
      <b>{text}</b>
    </span>
  )
}
// Only real web addresses become links. The page belongs to somebody else.
export function PageLink({ url, text }: { url: string; text: string }) {
  if (!/^https?:\/\//.test(url)) return <bdi>{text}</bdi>
  return (
    <a className="cst-link" href={url} target="_blank" rel="noopener noreferrer nofollow" title={url}>
      <bdi>{text}</bdi>
      <Icon name="external" />
    </a>
  )
}
// Only whole rows, as many as the card has room for. The rest stands on the next page.
function Fitted<T>({
  items,
  row,
  children,
}: {
  items: T[]
  // The least height of a row in pixels, as in the styles.
  row: number
  children: (shown: T[]) => ReactNode
}) {
  const { t, locale } = usePage()
  const [room, setRoom] = useState(8)
  const [wanted, turn] = useState(1)
  const measure = useCallback(
    (box: HTMLDivElement | null) => {
      if (!box) return
      const read = () => setRoom(Math.max(1, Math.floor(box.clientHeight / row)))
      read()
      const observer = new ResizeObserver(read)
      observer.observe(box)
      return () => observer.disconnect()
    },
    [row],
  )
  const page = Math.min(wanted, Math.ceil(items.length / room) || 1)
  const shown = items.slice((page - 1) * room, page * room)
  const paged = items.length > room
  return (
    <>
      <div className="cst-room" ref={measure} data-last={(paged && shown.length < room) || undefined}>
        {children(shown)}
      </div>
      {paged && (
        <Pager
          compact
          page={page}
          pageSize={room}
          total={items.length}
          change={(next) => turn(next.page)}
          text={pagerText(t, locale)}
        />
      )}
    </>
  )
}
export type StudyFact = { name: string; value: ReactNode; hint?: string | undefined; tone?: string }
export function Facts({ items }: { items: StudyFact[] }) {
  return (
    <dl className="cst-facts">
      {items.map(({ name, value, hint, tone }) => (
        <div key={name} title={hint}>
          <dt>{name}</dt>
          <dd className={tone}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

// First the topics that are found more often than the rest, then the structure.
function bestTopics({ topics }: StudyResult) {
  return topics
    .filter(
      ({ id, chance, found, foundElsewhere }) =>
        id !== 'other' &&
        chance !== null &&
        chance <= 0.05 &&
        foundElsewhere !== null &&
        found > foundElsewhere,
    )
    .sort((a, b) => b.found - a.found)
    .slice(0, 3)
}

// What stands even after a few pages read: the topics that bring the most visits.
function strongestTopics({ topics }: StudyResult) {
  return topics
    .filter(({ id, listed }) => id !== 'other' && listed > 0)
    .sort((a, b) => (b.visits ?? 0) - (a.visits ?? 0) || b.strong - a.strong)
    .slice(0, 4)
}

function patternHint(t: Translate, { feature, strong, weak, topics }: Pattern, own: number | null) {
  return t('cyPatternHint', {
    strong: strong?.pages ?? 0,
    weak: weak?.pages ?? 0,
    kind: t(isMark(feature) ? 'cyShare' : 'cyMedian'),
    topics: topics.tested
      ? t('cyTopicsSame', { same: topics.same, tested: topics.tested })
      : t('cyTopicsNone'),
    own: own === null ? t('cyOwnUnmeasured') : '',
  }).trim()
}

export function StudyFindings({
  result,
  openTopic,
}: {
  result: StudyResult
  openTopic: (topic: Topic) => void
}) {
  const { t } = usePage()
  const words = useStudyWords()
  const topics = bestTopics(result)
  const own = new Map(result.versus.map((row) => [row.feature, row.own]))
  const patterns = result.patterns
    .filter(({ level, strong, weak }) => (level === 'solid' || level === 'hint') && strong && weak)
    .slice(0, findings - topics.length)
  const plain = result.patterns.filter(({ level }) => level === 'none')
  if (!topics.length && !patterns.length)
    return <StrongTopics result={result} checked={plain.length} openTopic={openTopic} />
  const level = (solid: boolean) => (
    <small title={t(solid ? 'cySolidHint' : 'cyHintHint')}>{t(solid ? 'cySolid' : 'cyHint')}</small>
  )
  return (
    <>
      <header className="panel-title">
        <h2>{t('cyBetter')}</h2>
      </header>
      <div className="cst-findings">
        {topics.map((topic) => (
          <Button key={topic.id} variant="row" className="cst-finding" onClick={() => openTopic(topic)}>
            <span className="cst-top">
              <strong>{t('cyOften', { topic: words.topic(topic) })}</strong>
              {level(topic.pages >= enough)}
            </span>
            <Bar
              name={t('cyThisTopic')}
              share={topic.found}
              text={t('cyOf', { part: words.count(topic.listed), all: words.count(topic.pages) })}
              tone="strong"
            />
            <Bar
              name={t('cyOtherTopics')}
              share={topic.foundElsewhere ?? 0}
              text={words.share(topic.foundElsewhere)}
              tone="weak"
            />
          </Button>
        ))}
        {patterns.map((pattern) => {
          const { feature, strong, weak } = pattern
          const mine = own.get(feature) ?? null
          const most = Math.max(strong!.value, weak!.value, mine ?? 0) || 1
          return (
            <div
              key={feature}
              className="cst-finding"
              tabIndex={0}
              title={patternHint(t, pattern, mine)}
            >
              <span className="cst-top">
                <strong>{t(featureName(feature))}</strong>
                {level(pattern.level === 'solid')}
              </span>
              <Bar
                name={t('cyStrongOnes')}
                share={strong!.value / most}
                text={words.measure(feature, strong!.value)}
                tone="strong"
              />
              <Bar
                name={t('cyWeakOnes')}
                share={weak!.value / most}
                text={words.measure(feature, weak!.value)}
                tone="weak"
              />
              {mine !== null && (
                <Bar
                  name={t('cyYou')}
                  share={mine / most}
                  text={words.measure(feature, mine)}
                  tone="own"
                />
              )}
            </div>
          )
        })}
      </div>
      {plain.length > 0 && (
        <p
          className="cst-foot"
          tabIndex={0}
          title={plain.map(({ feature }) => t(featureName(feature))).join(', ')}
        >
          {t('cyChecked', { count: plain.length })}
        </p>
      )}
    </>
  )
}

function StrongTopics({
  result,
  checked,
  openTopic,
}: {
  result: StudyResult
  checked: number
  openTopic: (topic: Topic) => void
}) {
  const { t } = usePage()
  const words = useStudyWords()
  const topics = strongestTopics(result)
  const most = Math.max(...topics.map(({ visits }) => visits ?? 0), 1)
  return (
    <>
      <header className="panel-title">
        <h2>{t('cyStrongTopics')}</h2>
      </header>
      <div className="cst-findings">
        {topics.map((topic) => (
          <Button key={topic.id} variant="row" className="cst-finding" onClick={() => openTopic(topic)}>
            <span className="cst-top">
              <strong>{words.topic(topic)}</strong>
            </span>
            {topic.visits !== null && (
              <Bar
                name={t('cyVisits')}
                share={topic.visits / most}
                text={words.count(topic.visits)}
                tone="strong"
              />
            )}
            <Bar
              name={t('cyStrongOnes')}
              share={topic.strong / topic.listed}
              text={t('cyOf', { part: words.count(topic.strong), all: words.count(topic.listed) })}
              tone="weak"
            />
          </Button>
        ))}
      </div>
      <p className="cst-foot">{checked ? t('cyChecked', { count: checked }) : t('cyNoFinding')}</p>
    </>
  )
}

function ownText(t: Translate, page: StudyPage, known: boolean) {
  if (!known) return t('cyOwnUnread')
  if (page.ownUrl) return page.ownShared ? t('cyOwnShared') : undefined
  return t(ownSide(page, known) === 'cst-far' ? 'cyOwnFar' : 'cyOwnNone')
}
const courseTone = { rising: 'good', falling: 'bad', steady: '', unknown: '' } as const

// Measured features, those most people know first.
const first: Feature[] = [
  ...(['words', 'subheadings', 'images', 'tables', 'lists', 'textLinks', 'steps'] as const),
  ...(['answerFirst', 'ageDays'] as const),
]
const order = [...first, ...featureNames.filter((name) => !first.includes(name))]

function standingText(t: Translate, words: StudyWords, page: StudyPage) {
  const place = t(`cyStanding_${page.standing}`)
  if (page.delta === null || page.delta === 0) return place
  return (
    place + ' · ' + t('cySince', { change: words.signed(page.delta, words.count(Math.abs(page.delta))) })
  )
}

export function StudyArticle({
  page,
  result,
  back,
}: {
  page: StudyPage
  result: StudyResult
  back?: () => void
}) {
  const { t } = usePage()
  const words = useStudyWords()
  const { features } = page
  const topic = result.topics.find(({ id }) => id === page.topic)
  const note = ownText(t, page, ownKnown(result))
  return (
    <>
      <header className="panel-title">
        <h2>{t('cyArticle')}</h2>
        {back && <BackButton back={back} />}
      </header>
      <div className="cst-detail">
        <div className="cst-head">
          <h3>
            <PageLink url={page.url} text={page.title || page.path} />
          </h3>
          <p className="sub" title={page.path}>
            {words.topic(topic)} · <bdi>{page.path}</bdi>
          </p>
        </div>
        <Facts
          items={[
            {
              name: t('cyVisits'),
              value: words.count(page.visits),
              hint: page.visits === null ? t('cyStanding_unlisted') : t('cyVisitsEach'),
            },
            { name: t('cyKeywords'), value: words.count(page.keywords) },
            { name: t('cyPageOne'), value: words.share(page.top10Share), hint: t('cyPageOneHint') },
            {
              name: t('cyCourse'),
              value: page.course === 'unknown' ? '–' : t(`cyCourse_${page.course}`),
              hint: words.moved(page),
              tone: courseTone[page.course],
            },
          ]}
        />
        <p className="cst-standing sub">{standingText(t, words, page)}</p>
        <h4>{t('cyBuild')}</h4>
        {features ? (
          <Fitted key={page.url} items={order.filter((name) => features[name] !== null)} row={30}>
            {(names) => (
              <dl className="cst-build">
                {names.map((name) => (
                  <div key={name}>
                    <dt>{t(featureName(name))}</dt>
                    <dd>{words.reading(features, name)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Fitted>
        ) : (
          <p className="cst-nothing cst-fill">{t('cyNotRead')}</p>
        )}
        <h4>{t('cyAtYours')}</h4>
        <p className="cst-own">
          {page.ownUrl && <PageLink url={page.ownUrl} text={pathOf(page.ownUrl)} />} {note}
        </p>
      </div>
    </>
  )
}

export function StudyTopic({
  topic,
  pages,
  openPage,
  back,
}: {
  topic: Topic
  pages: StudyPage[]
  openPage: (page: StudyPage) => void
  back: () => void
}) {
  const { t } = usePage()
  const words = useStudyWords()
  const inside = pages
    .filter((page) => page.article && page.topic === topic.id)
    .sort((a, b) => (b.visits ?? -1) - (a.visits ?? -1))
  return (
    <>
      <header className="panel-title">
        <h2>{words.topic(topic)}</h2>
        <BackButton back={back} />
      </header>
      <div className="cst-detail">
        <Facts
          items={[
            { name: t('cyVisits'), value: words.count(topic.visits), hint: t('cyVisitsEach') },
            {
              name: t('cyFoundShort'),
              value: words.count(topic.listed) + '/' + words.count(topic.pages),
              hint: t('cyFoundHint'),
            },
            { name: t('cyAmongStrong'), value: words.count(topic.strong) },
            { name: t('cyCovered'), value: words.count(topic.covered), hint: t('cyCoveredHint') },
          ]}
        />
        <h4>{t('cyArticles')}</h4>
        {inside.length > 0 ? (
          <Fitted key={topic.id} items={inside} row={inside.length < 7 ? 52 : 38}>
            {(shown) => (
              <ul className="cst-list" data-few={inside.length < 7 || undefined}>
                {shown.map((page) => (
                  <li key={page.url}>
                    <Button variant="row" onClick={() => openPage(page)}>
                      <span>
                        <bdi>{page.title || page.path}</bdi>
                        {inside.length < 7 && <small>{words.moved(page)}</small>}
                      </span>
                      <b title={page.visits === null ? t('cyStanding_unlisted') : t('cyVisitsEach')}>
                        {words.count(page.visits)}
                      </b>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Fitted>
        ) : (
          <p className="cst-nothing cst-fill">{t('cyMapEmpty')}</p>
        )}
      </div>
    </>
  )
}
