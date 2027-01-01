import { useState, type ReactNode } from 'react'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import {
  scoreWeights,
  type Opportunity,
  type PageScore,
  type ScorePart,
} from '@crawlfoundry/contracts/agent/content'
import { readingChecks } from '@crawlfoundry/contracts/content-signals'
import {
  Button,
  EmptyState,
  Field,
  Loading,
  Panel,
  Segments,
  ToolButton,
  urlPath,
} from '@crawlfoundry/ui'
import { contentKey, useContentApi } from './content-api.ts'
import { useComparisonEntry } from './content-comparison-entry.ts'
import {
  CompareAction,
  CompareGate,
  CompareTerms,
  PageKinds,
  TopicMatrix,
  type Comparing,
} from './content-compare.tsx'
import { PageKnowledge } from './content-knowledge.tsx'
import {
  ageText,
  type Band,
  bandOf,
  daysSince,
  type Fact,
  Facts,
  GhostFacts,
  missingText,
  useFigures,
} from './content-parts.tsx'
import type { SearchData } from './content-source.tsx'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

type Part = PageScore['parts'][number]
type Context = {
  score: PageScore
  part: Part
  // Null while the page of the audit is not kept any more.
  page: PageInsight | null
  row: Opportunity | undefined
  data: SearchData
  compare: Comparing
  ask: (phrase: string) => void
}
const tone = (fine: boolean, soft = false): Pick<Fact, 'icon' | 'tone'> =>
  fine
    ? { icon: 'done', tone: 'good' }
    : soft
      ? { icon: 'warning', tone: 'warn' }
      : { icon: 'close', tone: 'bad' }

export function inText(query: string, { coverage }: PageScore) {
  const missing = Object.hasOwn(coverage, query) && coverage[query]
  return missing ? { there: missing.length === 0, words: missing } : null
}

// Queries this page is found for although their words do not stand in it.
function OwnQueries({ score, data, compare }: Context) {
  const { t } = usePage()
  const { number } = useFigures()
  const { matches } = data.values(urlPath(score.url))
  const checked = matches.filter(({ query }) => inText(query.name, score))
  if (!checked.length) return <p className="cx-say">{t('coCutList')}</p>
  const open = checked
    .filter(({ query }) => !inText(query.name, score)?.there)
    .sort((a, b) => b.query.impressions - a.query.impressions)
    .slice(0, 6)
  const offer = compare.state === 'free' || compare.state === 'offer'
  return (
    <div className="cx-stack">
      <p className="cx-say">{t(open.length ? 'coUnansweredText' : 'coAnsweredText')}</p>
      <Facts
        items={
          open.length
            ? open.map(({ query }) => ({
                ...{ id: query.name, icon: 'close', tone: 'bad' },
                title: t('coQuoted', { phrase: query.name }),
                note: [
                  t('coLacks', { words: (inText(query.name, score)?.words ?? []).join(', ') }),
                  query.position !== null && t('coAtPosition', { position: number(query.position, 1) }),
                ]
                  .filter(Boolean)
                  .join(' '),
                value: t('coImpressionsCount', { count: number(query.impressions) }),
              }))
            : [
                {
                  ...{ id: 'covered', ...tone(true) },
                  title: t('coWordsThere'),
                  note: t('coWordsThereText'),
                  value: t('coOfTotal', {
                    value: checked.length,
                    total: checked.length,
                  }),
                },
              ]
        }
      />
      {offer && (
        <div className="cx-hint">
          <span className="grow">
            <b>{t('coFirstPageAsk')}</b> <CompareTerms compare={compare} />
          </span>
          <CompareAction compare={compare} />
        </div>
      )}
      {compare.state === 'running' && (
        <div className="cx-hint" role="status">
          <span className="grow">
            <b>{t('coReadingFirst')}</b> {compare.progress && t('coReadPages', compare.progress)}
          </span>
        </div>
      )}
    </div>
  )
}

function AskPhrase({ ask, start }: { ask: (phrase: string) => void; start: string }) {
  const { t } = usePage()
  const [text, setText] = useState(start)
  return (
    <form
      className="cx-phrase"
      onSubmit={(event) => {
        event.preventDefault()
        if (text.trim()) ask(text.trim())
      }}
    >
      <Field label={t('coPhraseLabel')} value={text} maxLength={80} change={setText} />
      <Button type="submit" disabled={!text.trim()}>
        {t('coNextStep')}
      </Button>
    </form>
  )
}

function Structure({ part, page }: Context) {
  const { t } = usePage()
  const { number } = useFigures()
  const facts = page?.facts
  const content = facts?.content
  if (!content) return <Unknown text={t('coNoMeasured')} />
  const wanted = Math.floor(content.words / 300)
  const title = facts.title ?? ''
  const items: Fact[] = [
    {
      ...{ id: 'main', ...tone(facts.headings === 1) },
      title: t('coMainHeading'),
      note: t(facts.headings === 1 ? 'coMainHeadingFine' : 'coMainHeadingRule'),
      value: facts.headings,
    },
    {
      ...{ id: 'sub', ...tone(content.subheadings >= wanted) },
      title: t('coSubheadings'),
      note: t('coSubheadingsRule', { count: wanted }),
      value: content.subheadings,
    },
    {
      ...{ id: 'title', ...tone(title.length > 0 && title.length <= 60, title.length > 60) },
      title: t('auTitle'),
      note: t(title ? (title.length <= 60 ? 'coTitleFine' : 'coTitleLong') : 'coTitleMissing'),
      value: title ? t('coCharacters', { count: title.length }) : '–',
    },
    ...(content.paragraphs
      ? [
          {
            ...{ id: 'longest', ...tone(content.longestParagraph <= 120, true) },
            title: t('coLongestParagraph'),
            note: t('coLongestParagraphRule'),
            value: t('coWords', { count: number(content.longestParagraph) }),
          },
        ]
      : []),
    {
      ...{ id: 'lists', icon: 'list', tone: 'none' },
      title: t('coLists'),
      note: t('coListsText'),
      value: content.lists,
    },
    {
      ...{ id: 'alt', ...tone(facts.missingAlt === 0, true) },
      title: t('coImages'),
      note: t(facts.missingAlt ? 'coImagesMissing' : 'coImagesFine'),
      value: facts.missingAlt,
    },
    {
      ...{ id: 'words', icon: 'info', tone: 'none' },
      title: t('coLength'),
      note: t('coLengthText'),
      value: t('coWords', { count: number(content.words) }),
    },
  ]
  return part.value === null ? <Unknown text={t('coNoMeasured')} /> : <Facts items={items} />
}

function Readability({ part, page }: Context) {
  const { t } = usePage()
  const { number } = useFigures()
  const { evidence } = part
  if (!evidence) return <Unknown text={t('coNoReading')} />
  const content = page?.facts?.content
  const items: Fact[] = [
    {
      ...{ id: 'lix', ...tone(evidence.observed <= evidence.target, bandOf(part.value) !== 'bad') },
      title: t('coEffort'),
      note: t('coEffortRule', { target: evidence.target }),
      value: number(evidence.observed),
    },
    ...(content
      ? readingChecks(
          content.words,
          content.sentences,
          content.paragraphs,
          content.paragraphWords,
        ).flatMap(({ label, value, pass }): Fact[] =>
          value === null || pass === null
            ? []
            : [
                {
                  ...{ id: label, ...tone(pass, true) },
                  title: t(label === 'ctSentence' ? 'coSentences' : 'coParagraphs'),
                  note: t(label === 'ctSentence' ? 'coSentencesRule' : 'coParagraphsRule'),
                  value: t('coWords', { count: number(value) }),
                },
              ],
        )
      : []),
    ...(part.location.number
      ? [
          {
            ...{ id: 'hardest', icon: 'edit' as const, tone: 'none' as const },
            title: t('coHardest'),
            note: t('coHardestText'),
            value: t('coParagraphNumber', { number: part.location.number }),
          },
        ]
      : []),
  ]
  return <Facts items={items} />
}

function Freshness({ part, score, page }: Context) {
  const { t } = usePage()
  const { day } = useFigures()
  const { evidence } = part
  const since = score.unchangedSince
  const items: Fact[] = [
    evidence
      ? {
          ...{ id: 'age', ...tone(evidence.observed <= evidence.target, bandOf(part.value) !== 'bad') },
          title: t('coLastChange'),
          note: score.changedAt
            ? t('coChangedOn', { date: day(score.changedAt) })
            : t('coNeverSeenChanged'),
          value: ageText(t, evidence.observed, evidence.atLeast),
        }
      : {
          ...{ id: 'age', icon: 'clock', tone: 'none' },
          title: t('coLastChange'),
          note: since
            ? t('coWatchedSince', { date: day(since), days: daysSince(since) })
            : t('coNoComparison'),
          value: '–',
        },
    {
      ...{ id: 'rule', icon: 'info', tone: 'none' },
      title: t('coFreshRule'),
      note: t('coFreshRuleText'),
    },
    ...(page?.facts?.title && /\b20\d\d\b/.test(page.facts.title) ? [yearFact(page.facts.title)] : []),
  ]
  function yearFact(title: string): Fact {
    const year = Number(/\b20\d\d\b/.exec(title)?.[0])
    const current = year >= new Date().getUTCFullYear()
    return {
      ...{ id: 'year', ...tone(current) },
      title: t('coYear'),
      note: t(current ? 'coYearFine' : 'coYearOld'),
      value: String(year),
    }
  }
  return <Facts items={items} />
}

function Links({ part, score, page }: Context) {
  const { t, site, openSite } = usePage()
  const api = useContentApi()
  const { pageId } = score
  // Links to this page raise its score, links from it help the others.
  const query = useSiteQuery([contentKey, 'links', pageId], async (signal) => {
    const [to, from] = await Promise.all([
      api.links({ page: { pageId }, limit: 3 }, signal),
      api.links({ page: { pageId }, direction: 'outgoing', limit: 2 }, signal),
    ])
    return [
      ...to.items.map(({ source, ...link }) => ({ ...link, other: source, here: true })),
      ...from.items.map(({ target, ...link }) => ({ ...link, other: target, here: false })),
    ]
  })
  const audit = score.auditId
  const { evidence } = part
  const depth = page?.graph?.depth
  const items: Fact[] = [
    {
      ...(evidence
        ? { id: 'in', ...tone(evidence.observed >= evidence.target, evidence.observed > 0) }
        : { id: 'in', icon: 'link' as const, tone: 'none' as const }),
      title: t('coLinksIn'),
      note: evidence ? t('coLinksRule', { count: evidence.target }) : missingText(t, part.reason),
      value: evidence?.observed ?? '–',
    },
    ...(depth == null
      ? []
      : [
          {
            ...{ id: 'depth', ...tone(depth <= 3, true) },
            title: t('coDepth'),
            note: t('coDepthRule'),
            value: depth,
          },
        ]),
    ...(query.data ?? []).map(({ suggestionId, other, here, anchor }) => ({
      ...{ id: suggestionId + here, icon: 'plus' as const, tone: 'good' as const },
      title: <bdi>{urlPath(other.url)}</bdi>,
      note: t(here ? 'coLinkIdea' : 'coLinkOut', { anchor }),
      value: (
        <Button
          variant="link"
          onClick={() => openSite(site, '/content', { url: other.pageId })}
          aria-label={t('coShow') + ' · ' + urlPath(other.url)}
        >
          {t('coShow')}
        </Button>
      ),
    })),
  ]
  return (
    <div className="cx-stack">
      <Facts items={items} />
      <div className="cx-hint">
        <span className="grow">
          {query.isError
            ? t('coLinksFailed')
            : query.isPending
              ? t('loading')
              : t(query.data.length ? 'coLinksFound' : 'coLinksNone')}
        </span>
        {audit && (
          <Button
            icon="audit"
            onClick={() =>
              openSite(site, '/audit', {
                ...{ ansicht: 'urls', report: audit, url: pageId, auditDetail: 'links' },
              })
            }
          >
            {t('coAllLinks')}
          </Button>
        )}
      </div>
    </div>
  )
}

function Sources({ part, page }: Context) {
  const { t, site } = usePage()
  const { evidence, location } = part
  const items: Fact[] = [
    evidence
      ? {
          ...{ id: 'cited', ...tone(evidence.observed >= evidence.target, evidence.observed > 0) },
          title: t('coCited'),
          note: t('coCitedRule'),
          value: t('coOfTotal', { value: evidence.observed, total: evidence.target }),
        }
      : {
          ...{ id: 'cited', icon: 'book', tone: 'none' },
          title: t('coNoClaims'),
          note: t(part.reason === 'nothing_found' ? 'coNoClaimsText' : 'coNoMeasured'),
        },
    ...(location.number
      ? [
          {
            ...{ id: 'first', icon: 'edit' as const, tone: 'none' as const },
            title: t('coFirstUncited'),
            note: t('coFirstUncitedText'),
            value: t('coParagraphNumber', { number: location.number }),
          },
        ]
      : []),
  ]
  return (
    <div className="cx-stack">
      <Facts items={items} />
      {page && site.modules?.includes('knowledge') && (
        <div className="cx-hint">
          <span className="grow">{t('coKnowledgeHint')}</span>
          <PageKnowledge path={page.path} />
        </div>
      )}
    </div>
  )
}

function Intent({ part, compare, row, ask }: Context) {
  const { t } = usePage()
  const { evidence } = part
  if (!evidence && !compare.done)
    return (
      <CompareGate
        {...{ compare }}
        part="intent"
        ask={<AskPhrase ask={ask} start={row?.title ?? ''} />}
      />
    )
  const share = evidence && Math.round((100 * evidence.observed) / Math.max(1, evidence.target))
  const items: Fact[] = evidence
    ? [
        {
          ...{ id: 'share', ...tone(bandOf(part.value) === 'good', bandOf(part.value) === 'warn') },
          title: t('coFitting'),
          note: t('coFittingText'),
          value: share + ' %',
        },
        ...(evidence.query
          ? [
              {
                ...{ id: 'query', icon: 'search' as const, tone: 'none' as const },
                title: t('coQuoted', { phrase: evidence.query }),
                note: t(share === 100 ? 'coFittingQuery' : 'coOtherQuery'),
              },
            ]
          : []),
      ]
    : []
  return (
    <div className="cx-stack">
      {compare.done && <PageKinds found={compare.done} />}
      {items.length > 0 && <Facts items={items} />}
      {!compare.done && (compare.state === 'free' || compare.state === 'offer') && (
        <div className="cx-hint">
          <span className="grow">
            <b>{t('coIntentLocked')}</b> <CompareTerms compare={compare} />
          </span>
          <CompareAction compare={compare} />
        </div>
      )}
    </div>
  )
}

const Unknown = ({ text }: { text: ReactNode }) => <p className="cx-say cx-alone">{text}</p>

type Source = 'first' | 'own'
// The proof behind one part of the score. Always the same height, so nothing moves when another
// part is chosen.
export function Evidence(context: Context) {
  const { t } = usePage()
  const { part, score, compare, row, ask, data } = context
  const [wanted, want] = useState<Source>()
  const compareQuestion = useComparisonEntry()
  const own = part.value !== null
  const source: Source = compare.done && (wanted !== 'own' || !own) ? 'first' : 'own'
  const phrase = compare.subject?.phrase
  function topics() {
    if (compare.done && source === 'first') return <TopicMatrix found={compare.done} />
    if (own)
      return data.enabled && data.loading ? (
        <Loading label={t('loading')} />
      ) : (
        <OwnQueries {...context} />
      )
    return (
      <CompareGate
        {...{ compare }}
        part="topics"
        ask={<AskPhrase ask={ask} start={row?.title ?? ''} />}
      />
    )
  }
  const body = {
    topics,
    intent: () => <Intent {...context} />,
    structure: () => <Structure {...context} />,
    readability: () => <Readability {...context} />,
    freshness: () => <Freshness {...context} />,
    links: () => <Links {...context} />,
    sources: () => <Sources {...context} />,
  } satisfies Record<ScorePart, () => ReactNode>
  const band: Band = bandOf(part.value)
  // A short page has no score yet, but links to it help already.
  const linkable = part.part === 'links' && score.unscored === 'short'
  return (
    <Panel
      title={
        <>
          {t(`coPart_${part.part}`)}{' '}
          <span className={'c-' + band} title={t('coCounts', { weight: scoreWeights[part.part] })}>
            {part.value ?? '–'}
          </span>
        </>
      }
      tools={
        <>
          {part.part === 'topics' && compare.done && own ? (
            <Segments<Source>
              label={t('coEvidenceFrom')}
              value={source}
              change={want}
              options={[
                { value: 'first', label: t('coFirstPage') },
                { value: 'own', label: t('coOwnQueries') },
              ]}
            />
          ) : (
            (part.part === 'topics' || part.part === 'intent') &&
            compare.done &&
            phrase && <span className="sub">{t('coFirstFor', { phrase })}</span>
          )}
          {part.part === 'topics' && phrase && compareQuestion && (
            <ToolButton
              icon="compare"
              label={t('cvOpen')}
              onClick={() => compareQuestion({ phrase, own: score.url })}
            />
          )}
        </>
      }
    >
      <div className="cx-fill">
        {score.score === null && score.unscored && !linkable ? (
          <EmptyState
            state="empty"
            backdrop={<GhostFacts />}
            title={t('coUnrated')}
            note={t('coUnratedText')}
          />
        ) : (
          body[part.part]()
        )}
      </div>
    </Panel>
  )
}
