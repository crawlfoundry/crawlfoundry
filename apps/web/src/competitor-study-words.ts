import {
  featureNames,
  isMark,
  StrategyKind,
  type Feature,
  type Features,
  type Gap,
  type StudyIdea,
  type StudyPage,
  type StudyResult,
  type Topic,
} from '@crawlfoundry/contracts/competitor-study'
import { usePage } from './context.ts'
import type { Label, Translate } from './messages.ts'

// How the deep analysis reads: numbers, names and the fixed wording in the language of the person.
// Texts of a model come from the server and are shown as they are.
export const featureName = (feature: Feature) => `cyF_${feature}` as const satisfies Label
const formatNames: Record<string, Label> = { tool: 'cyFormat_tool', data: 'cyFormat_data' }
// The subject of a strategy is a topic in the words of the website, a feature or a kind of page.
export function subjectName(t: Translate, subject: string) {
  const feature = featureNames.find((name) => name === subject)
  if (feature) return t(featureName(feature))
  return formatNames[subject] ? t(formatNames[subject]) : subject
}

// The title of a stored idea. Its key is `kind:subject`.
export function ideaTitle(t: Translate, strategy: string, subject: string) {
  const kind = StrategyKind.safeParse(strategy.split(':')[0]).data
  const feature = kind === 'feature' ? featureNames.find((name) => name === subject) : undefined
  if (feature) return t(`cyA_${feature}`)
  const name = subjectName(t, subject)
  return kind && kind !== 'feature' ? t(`cyTitle_${kind}`, { subject: name }) : name
}

export type IdeaWords = { title: string; why: string; firstStep: string; check: string }

// The path of an address. Without one the address itself is the best name.
export const pathOf = (url: string) => URL.parse(url)?.pathname ?? url

// Whether the run knew any own page. Without one nobody can say what is missing.
export const ownKnown = ({ sources }: StudyResult) =>
  sources.some(({ kind, key }) => kind === 'content' || /^own-(?:pages|ranked)-/.test(key))

// What the own website has on the subject of an article.
export type OwnSide = 'have' | 'lack' | 'cst-far' | 'cst-unknown'
export function ownSide({ ownUrl, ownShared, near }: StudyPage, known: boolean): OwnSide {
  if (!known) return 'cst-unknown'
  return ownUrl && !ownShared ? 'have' : near < 0.15 ? 'cst-far' : 'lack'
}

export function useStudyWords() {
  const { t, locale } = usePage()
  const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 })
  const fine = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const part = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 })
  const count = (value: number | null | undefined) =>
    value === null || value === undefined ? '–' : value > 0 && value < 1 ? '< 1' : whole.format(value)
  const share = (value: number | null | undefined) =>
    value === null || value === undefined ? '–' : part.format(value)
  const signed = (value: number, text: string) => (value > 0 ? '+' : value < 0 ? '−' : '±') + text
  const measure = (feature: Feature, value: number | null) =>
    value === null
      ? '–'
      : isMark(feature)
        ? part.format(value)
        : value < 10
          ? fine.format(value)
          : whole.format(value)
  const reading = (features: Features, feature: Feature) => {
    const value = features[feature]
    return typeof value === 'boolean' ? t(value ? 'cyYes' : 'cyNo') : count(value)
  }
  const topic = (value: Pick<Topic, 'label'> | undefined) =>
    value?.label.trim() ? value.label : t('cyNoTopic')

  function ideaWords(idea: StudyIdea, host: string): IdeaWords {
    const { title, why, firstStep, check } = idea
    if (idea.wording === 'model') return { title, why, firstStep, check }
    const { kind, subject, figures } = idea
    const figure = (key: string) => count(figures[key])
    if (kind === 'feature') {
      const feature = subject as Feature
      return {
        title: ideaTitle(t, idea.id, subject),
        why: [
          t('cyWhyIdea_feature', {
            name: t(featureName(feature)),
            strong: measure(feature, figures['strong'] ?? null),
            weak: measure(feature, figures['weak'] ?? null),
            strongPages: figure('strongPages'),
            weakPages: figure('weakPages'),
          }),
          feature === 'ageDays' && t('cyReversed'),
        ]
          .filter(Boolean)
          .join(' '),
        firstStep: t('cyStep_feature'),
        check: t('cyCheck_feature'),
      }
    }
    return {
      title: ideaTitle(t, idea.id, subject),
      why: t(`cyWhyIdea_${kind}`, {
        host,
        ...{ listed: figure('listed'), pages: figure('pages'), strong: figure('strong') },
        ...{ missing: figure('missing'), visits: figure('visits') },
        ...{ keywords: figure('keywords'), difficulty: figure('difficulty') },
        count: figures.pages ?? 0,
      }),
      firstStep: t(`cyStep_${kind}`),
      check: t(`cyCheck_${kind}`),
    }
  }

  function gapWords(gap: Gap, { coverage }: StudyResult) {
    const { total, listed, read, floor } = coverage
    if (gap === 'partial_list')
      return {
        name:
          total !== null && total > listed
            ? t('cyGap_partial_list', { missing: count(total - listed), total: count(total) })
            : t('cyGap_partial_list_plain'),
        why: floor ? t('cyFloor', { count: floor }) : t('cyGapWhy_partial_list'),
      }
    return {
      name: t(`cyGap_${gap}`),
      why: gap === 'pages_not_read' ? t(`cyGapWhy_${gap}`, { read: count(read) }) : t(`cyGapWhy_${gap}`),
    }
  }

  const benefit = ({ benefit }: StudyIdea) =>
    benefit && t('cyFromTo', { from: count(benefit.from), to: count(benefit.to) })
  const moved = ({ risen, fallen, course, delta }: StudyPage) =>
    delta !== null
      ? t('cySince', { change: signed(delta, count(Math.abs(delta))) })
      : course === 'unknown' || risen === null || fallen === null
        ? t('cyMovedNone')
        : t('cyMoved', { risen: count(risen), fallen: count(fallen) })

  return { count, share, signed, measure, reading, topic, ideaWords, gapWords, benefit, moved }
}
export type StudyWords = ReturnType<typeof useStudyWords>
