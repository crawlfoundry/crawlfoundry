import type { CitationKind, CitationView } from '@crawlfoundry/contracts/visibility-citations'
import type { MeasuredAssistant, MeasuredSourceRow } from '@crawlfoundry/contracts/visibility-measured'
import type { ExportArea, ExportColumn, PageColumn, PageRow, Statement } from './export-data.ts'
import { cut, dayRange, listing, numberColumn, share, source } from './export-values.ts'
import { groupNames, sourceTitle } from './citations-data.ts'
import type { Locale, Translate } from './messages.ts'

type Context = {
  t: Translate
  locale: Locale
  // When the measurement started that every row belongs to.
  at: number | null
  view: CitationView
  kind: CitationKind
  // The base of every share.
  answers: number
  assistants: MeasuredAssistant[]
}

// The addresses AI answers link to, most frequent first.
export function citationArea(context: Context): ExportArea<MeasuredSourceRow> {
  const { t, locale, at, view, kind, answers, assistants } = context
  const n = (value: number) => value.toLocaleString(locale)
  const owner = (row: MeasuredSourceRow) => t(`ztOwner_${row.owner}`)
  const name = t(view === 'pages' ? 'ztPage' : 'ztDomain')
  const day = dayRange([at], locale)
  const from = () => source(t('ztAnswers'), t('visibility'), day)
  const many = assistants.length > 1 ? assistants : []
  const columns: ExportColumn<MeasuredSourceRow>[] = [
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
            value: (r: MeasuredSourceRow) => r.domain,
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
    ...many.map((item): ExportColumn<MeasuredSourceRow> => ({
      key: 'answers_' + item.id.replace(':', '_'),
      label: sourceTitle(item),
      kind: 'number',
      width: 16,
      value: (r) => r.assistants[item.id] ?? 0,
    })),
  ]
  const page = (row: MeasuredSourceRow): PageRow => ({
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
        scope: [t(kind === 'read' ? 'ztxScopeRead' : 'ztxScope'), day].filter(Boolean).join(', '),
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
