import type { AnswerOrigin } from '@crawlfoundry/contracts/visibility-summary'
import type {
  CitationKind,
  CitationRow,
  CitationSource,
  CitationView,
} from '@crawlfoundry/contracts/visibility-citations'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { ExportArea, ExportColumn, PageColumn, PageRow, Statement } from './export-data.ts'
import { cut, dayRange, isoTime, listing, numberColumn, share, source } from './export-values.ts'
import { groupNames, sourceTitle } from './citations-data.ts'
import type { Locale, Translate } from './messages.ts'

type Context = {
  t: Translate
  locale: Locale
  period: Window
  origin: AnswerOrigin
  view: CitationView
  kind: CitationKind
  // The base of every share.
  answers: number
  sources: CitationSource[]
}

// The addresses AI answers link to, most frequent first.
export function citationArea(context: Context): ExportArea<CitationRow> {
  const { t, locale, period, origin, view, kind, answers, sources } = context
  const n = (value: number) => value.toLocaleString(locale)
  const owner = (row: CitationRow) => t(`ztOwner_${row.owner}`)
  const name = t(view === 'pages' ? 'ztPage' : 'ztDomain')
  const days = dayRange([period.from, period.to], locale)
  const from = () =>
    source(t('ztAnswers'), t('ztxSourceName', { origin: t(`ztOrigin_${origin}`) }), days)
  const many = sources.length > 1 ? sources : []
  const columns: ExportColumn<CitationRow>[] = [
    {
      key: view === 'pages' ? 'page' : 'domain',
      label: name,
      kind: 'text',
      width: 56,
      value: (r) => r.item,
    },
    ...(view === 'pages'
      ? [
          {
            key: 'domain',
            label: t('ztDomain'),
            kind: 'text' as const,
            width: 28,
            value: (r: CitationRow) => r.domain,
          },
        ]
      : []),
    { key: 'owner', label: t('ztOwner'), kind: 'text', width: 16, value: (r) => r.owner, shown: owner },
    { key: 'answers', label: t('ztAnswers'), kind: 'number', width: 12, value: (r) => r.answers },
    {
      key: 'share_percent',
      label: t('ztShare') + ' %',
      kind: 'number',
      width: 12,
      value: (r) => (answers ? Math.round((1000 * r.answers) / answers) / 10 : null),
    },
    { key: 'questions', label: t('ztQuestions'), kind: 'number', width: 12, value: (r) => r.questions },
    ...many.map((item): ExportColumn<CitationRow> => ({
      key: 'answers_' + item.id,
      label: sourceTitle(item),
      kind: 'number',
      width: 16,
      value: (r) => r.sources[item.id] ?? 0,
    })),
    { key: 'last_seen', label: t('ztLast'), kind: 'date', width: 14, value: (r) => isoTime(r.last) },
  ]
  const page = (row: CitationRow): PageRow => ({
    id: row.item,
    cells: {
      item: row.item,
      owner: owner(row),
      answers: row.answers,
      share: answers ? Math.round((100 * row.answers) / answers) : null,
      questions: row.questions,
    },
  })
  const table = (withOwner: boolean): PageColumn[] => [
    { key: 'item', label: name, kind: 'path', width: withOwner ? 342 : 442 },
    ...(withOwner ? [{ key: 'owner', label: t('ztOwner'), kind: 'text' as const, width: 100 }] : []),
    { ...numberColumn('answers', t('ztAnswers'), 100), kind: 'bar' },
    numberColumn('share', t('ztShare'), 70, '%'),
    numberColumn('questions', t('ztQuestions'), 70),
  ]
  return {
    title: t('ztTitle'),
    file: view === 'pages' ? 'ai-cited-pages' : 'ai-cited-domains',
    columns,
    // The server has checked every answer behind the rows before it handed them out.
    checks: () => [],
    refused: t('ztRefused'),
    sources: from,
    content(given, limit) {
      const rows = [...given].sort((a, b) => b.answers - a.answers || a.item.localeCompare(b.item))
      const own = rows.filter((row) => row.owner === 'own')
      const [first] = rows
      const statements: Statement[] = []
      if (first)
        statements.push({
          title: t('ztxLeadTitle', { name: cut(first.item) }),
          text: t('ztxLeadText', { count: first.answers, questions: first.questions }),
        })
      if (own[0] && own[0] !== first)
        statements.push({
          title: t('ztxOwnTitle', { name: cut(own[0].item) }),
          text: t('ztxLeadText', { count: own[0].answers, questions: own[0].questions }),
        })
      else if (!own.length) statements.push({ title: t('ztxOwnNone'), text: t('ztxOwnNoneText') })
      return {
        title: t('ztTitle'),
        scope: [t(kind === 'read' ? 'ztxScopeRead' : 'ztxScope'), t(`ztOrigin_${origin}`), days]
          .filter(Boolean)
          .join(', '),
        figures: [
          { label: t(view === 'pages' ? 'ztPages' : 'ztDomains'), value: n(rows.length), note: '' },
          { label: t('ztxOwn'), value: n(own.length), note: '' },
          ...(first
            ? [
                {
                  label: t('ztxTop'),
                  value: share(first.answers, answers, locale),
                  note: t('ztxShareNote', { count: n(answers) }),
                },
              ]
            : []),
        ],
        statements,
        charts: rows.length
          ? [
              {
                title: t('ztxTop'),
                unit: t('ztAnswers'),
                kind: 'bars',
                items: rows.slice(0, 8).map((row) => ({ label: cut(row.item), value: row.answers })),
              },
            ]
          : [],
        lead: rows.length ? { title: t('ztxTop'), rows: rows.slice(0, 10).map(page) } : null,
        ...listing({
          rows,
          limit,
          page,
          state: (row) => row.owner,
          states: groupNames.map((group): [string, string] => [group, t(`ztOwner_${group}`)]),
          note: (some) => n(some.length),
          title: t(view === 'pages' ? 'ztPages' : 'ztDomains'),
          columns: table(true),
          groupColumns: table(false),
          more: (part) => t('ztxMore', part),
          locale,
          t,
        }),
        explain: [
          { title: t('ztShare'), text: t('ztxShareText') },
          { title: t('ztxSample'), text: t('ztxSampleText') },
        ],
        sources: from(),
      }
    },
  }
}
