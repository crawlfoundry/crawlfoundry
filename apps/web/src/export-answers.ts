import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import type { AnswerExportRow } from '@crawlfoundry/contracts/visibility-export'
import { VisibilityGap } from '@crawlfoundry/contracts/visibility-schedule'
import type { ExportArea, ExportColumn, PageColumn, PageRow, Statement } from './export-data.ts'
import { cut, dayRange, groupBy, isoTime, listing, share, source } from './export-values.ts'
import type { Label, Locale, Translate } from './messages.ts'
import { providerName } from './provider-names.ts'

// The server checks at most this many answers at a time.
const checkSize = 5000
const states = ['delivered', 'sending', 'ordered', 'failed', 'unresolved'] as const
const reasons: Record<VisibilityGap, Label> = {
  limit: 'vsGapLimit',
  provider_limit: 'vsGapProviderLimit',
  price_changed: 'vsPriceChanged',
  balance: 'vsGapBalance',
  busy: 'vsGapBusy',
  access: 'vsGapAccess',
  request: 'vsGapRequest',
  closed: 'vsGapClosed',
  sale_closed: 'vsGapSaleClosed',
  account_changed: 'vsGapAccountChanged',
  module: 'vsGapModule',
  permission: 'vsGapPermission',
  schedule: 'vsGapSchedule',
  cancelled: 'vsGapCancelled',
  prompt: 'vsGapPrompt',
  invalid: 'vsGapInvalid',
  interrupted: 'vsGapInterrupted',
  revoked: 'vsGapRevoked',
  empty: 'vsGapEmpty',
  unavailable: 'vsGapUnavailable',
}
const lines = (list: string[] | null) => list?.join('\n') ?? null

// The stored answers of the watched questions with what was found in them.
export function answerArea({
  t,
  locale,
}: {
  t: Translate
  locale: Locale
}): ExportArea<AnswerExportRow> {
  const n = (value: number) => value.toLocaleString(locale)
  const assistant = (row: AnswerExportRow) => (row.provider ? providerName(row.provider) : row.model)
  const question = (row: AnswerExportRow) => row.question ?? t('ztDetailNoText')
  // Without a counted answer nothing is known, which is not the same as "no".
  const named = (row: AnswerExportRow) =>
    row.mentioned === null ? null : t(row.mentioned ? 'avYes' : 'avNo')
  const reason = (row: AnswerExportRow) =>
    row.reason === null ? null : t(reasons[VisibilityGap.parse(row.reason)])
  const column = (
    key: string,
    label: Label,
    kind: ExportColumn<AnswerExportRow>['kind'],
    width: number,
    value: ExportColumn<AnswerExportRow>['value'],
    shown?: ExportColumn<AnswerExportRow>['shown'],
  ): ExportColumn<AnswerExportRow> => ({
    key,
    label: t(label),
    kind,
    width,
    value,
    ...(shown && { shown }),
  })
  const sources = (rows: AnswerExportRow[]) =>
    source(
      t('avTitle'),
      t('visibility'),
      dayRange(
        rows.map((row) => row.at),
        locale,
      ),
    )
  const page = (row: AnswerExportRow): PageRow => ({
    id: row.id ?? row.prompt + row.at + row.model,
    cells: {
      question: question(row),
      assistant: assistant(row),
      at: dayRange([row.at], locale),
      named: named(row),
    },
  })
  const columns: PageColumn[] = [
    { key: 'question', label: t('avQuestion'), kind: 'text', width: 342 },
    { key: 'assistant', label: t('ztSource'), kind: 'text', width: 140 },
    { key: 'at', label: t('avMeasured'), kind: 'text', width: 110 },
    { key: 'named', label: t('avMentioned'), kind: 'text', width: 90 },
  ]
  return {
    title: t('avTitle'),
    file: 'ai-answers',
    refused: t('avRefused'),
    columns: [
      column('question', 'avQuestion', 'text', 48, (r) => r.question, question),
      column('provider', 'avSource', 'text', 20, (r) => r.provider, assistant),
      column('model', 'avModel', 'text', 22, (r) => r.model),
      column(
        'origin',
        'ztOrigin',
        'text',
        18,
        (r) => r.origin,
        (r) => t(`ztOrigin_${r.origin}`),
      ),
      column('measured_at', 'avMeasured', 'date', 14, (r) => isoTime(r.at)),
      column(
        'state',
        'avState',
        'text',
        16,
        (r) => r.state,
        (r) => t(`avState_${r.state}`),
      ),
      column('reason', 'avReason', 'text', 30, (r) => r.reason, reason),
      column(
        'mentioned',
        'avMentioned',
        'text',
        12,
        (r) => (r.mentioned === null ? null : String(r.mentioned)),
        named,
      ),
      column('brands', 'avBrands', 'text', 28, (r) => lines(r.brands)),
      column('cited_links', 'avCited', 'text', 48, (r) => lines(r.cited)),
      column('read_links', 'avRead', 'text', 48, (r) => lines(r.read)),
      column('answer', 'avText', 'text', 80, (r) => r.response),
    ],
    checks: (rows) => {
      // Only an answer can leave. A request without one has an id too, but nothing to permit.
      const ids = rows.flatMap((row) => (row.state === 'delivered' && row.id ? row.id : []))
      const checks: MarketExport[] = []
      for (let from = 0; from < ids.length; from += checkSize)
        checks.push({ kind: 'visibility', ids: ids.slice(from, from + checkSize) })
      return checks
    },
    json: (rows) =>
      rows.map((row) => ({
        question: row.question,
        provider: row.provider,
        model: row.model,
        origin: row.origin,
        measured_at: isoTime(row.at),
        state: row.state,
        reason: row.reason,
        mentioned: row.mentioned,
        brands: row.brands,
        cited_links: row.cited,
        read_links: row.read,
        answer: row.response,
      })),
    sources,
    content(rows, limit) {
      const delivered = rows.filter((row) => row.state === 'delivered')
      const counted = delivered.filter((row) => row.mentioned !== null)
      const hits = counted.filter((row) => row.mentioned)
      const missing = rows.length - delivered.length
      const statements: Statement[] = [
        ...(counted.length
          ? [
              {
                title: t('avNamedTitle', { share: share(hits.length, counted.length, locale) }),
                text: t('ztxShareNote', { count: n(counted.length) }),
              },
            ]
          : []),
        ...(missing
          ? [{ title: t('avMissingTitle', { count: missing }), text: t('avMissingText') }]
          : []),
      ]
      return {
        title: t('avTitle'),
        scope: t('avScope'),
        figures: [
          { label: t('avDelivered'), value: n(delivered.length), note: '' },
          { label: t('avMentioned'), value: n(hits.length), note: '' },
        ],
        statements,
        charts: delivered.length
          ? [
              {
                title: t('avBySource'),
                unit: t('ztAnswers'),
                kind: 'bars',
                items: [...groupBy(delivered, assistant)]
                  .map(([label, some]) => ({ label: cut(label), value: some.length }))
                  .sort((a, b) => b.value - a.value)
                  .slice(0, 8),
              },
            ]
          : [],
        lead: null,
        ...listing({
          rows,
          limit,
          page,
          state: (row) => row.state,
          states: states.map((state): [string, string] => [state, t(`avState_${state}`)]),
          note: (some) => n(some.length),
          title: t('avTitle'),
          columns,
          groupColumns: columns,
          more: (part) => t('ztxMore', part),
          locale,
          t,
        }),
        explain: [{ title: t('ztxSample'), text: t('ztxSampleText') }],
        sources: sources(rows),
      }
    },
  }
}
