import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button,
  DataTable,
  Field,
  Panel,
  State,
  TableFilters,
  type Column,
  type FilterValues,
} from '@crawlfoundry/ui'
import type { FanoutMatrix } from '@crawlfoundry/contracts/keyword-discovery'
import { usePage } from './context.ts'
import type { Search } from './context.ts'
import { Difficulty, filterText, TablePager } from './keyword-discovery-table.tsx'
import {
  fanoutRows,
  filtered,
  modelState,
  pageSizeOf,
  words,
  type FanoutRow,
  type Row,
} from './keyword-discovery-view.ts'
import type { Label } from './messages.ts'

const stateNotes: Partial<Record<ReturnType<typeof modelState>, Label>> = {
  stated: 'kdModelOnlyStated',
  not_exposed: 'kdModelHidden',
  failed: 'kdModelFailed',
  no_search: 'kdModelNoSearch',
}
const short = (model: string) => model.split('/').at(-1) ?? model

// AI searches as a matrix: one row per phrase, one column per model. A filled mark
// means the model ran that search, a ring that it only named it when asked.
export function FanoutView({
  matrix,
  rows,
  ask,
  open,
}: {
  matrix: FanoutMatrix
  // Candidate rows of the same phrases, for volume, difficulty and the detail.
  rows: Map<string, Row>
  ask: ReactNode
  open: (key: string) => void
}) {
  const { t, locale, search, go, path } = usePage()
  // The matrix arrives whole: filters and pages apply here but live in the address.
  const [text, setText] = useState(search.kwText ?? '')
  const typed = useRef(search.kwText ?? '')
  useEffect(() => {
    if ((search.kwText ?? '') !== typed.current) {
      typed.current = search.kwText ?? ''
      setText(typed.current)
    }
  }, [search.kwText])
  useEffect(() => {
    if (text === typed.current) return
    const timer = setTimeout(() => {
      typed.current = text
      go(path, { ...search, kwText: text.trim() || undefined, page: undefined }, true)
    }, 350)
    return () => clearTimeout(timer)
  }, [text])
  const set = (patch: Partial<Search>) => go(path, { ...search, ...patch, page: undefined })
  const numbers = (value: string | undefined) =>
    (value ?? '')
      .split(',')
      .filter(Boolean)
      .map(Number)
      .filter((n) => Number.isInteger(n))
  const models = numbers(search.kwModel)
  const prompts = numbers(search.kwPrompt)
  const all = fanoutRows(matrix)
  const states = matrix.models.map((_, i) => modelState(matrix, i))
  const include = words(search.kwText).map((w) => w.toLowerCase())
  const exclude = words(search.kwOut).map((w) => w.toLowerCase())
  const shown = all.filter((row) => {
    const query = row.query.toLowerCase()
    return (
      include.every((w) => query.includes(w)) &&
      !exclude.some((w) => query.includes(w)) &&
      (!models.length || models.some((m) => row.marks[m] !== undefined && row.marks[m] !== 'none')) &&
      (!prompts.length || prompts.some((p) => row.prompts.includes(p))) &&
      (search.kwShow !== 'volume' || row.hasVolume)
    )
  })
  const size = pageSizeOf(search)
  const pages = Math.max(1, Math.ceil(shown.length / size))
  const page = Math.min(search.page ?? 1, pages)
  const visible = shown.slice((page - 1) * size, page * size)
  const promptLabel = (index: number) => {
    const item = matrix.prompts[index]
    return item ? 'P' + (index + 1) + ' ' + item.text : ''
  }
  const columns: Column<FanoutRow>[] = [
    {
      id: 'query',
      title: t('kdAiQuery'),
      mobile: true,
      display: (row) => (
        <Button variant="link" className="kd-phrase" onClick={() => open(row.key)}>
          <bdi>{row.query}</bdi>
        </Button>
      ),
    },
    ...matrix.models.map((m, index): Column<FanoutRow> => ({
      id: 'model-' + index,
      title: m.model,
      header: (
        <span className="kd-model" title={m.provider + ' · ' + m.model}>
          {short(m.model)}
          {stateNotes[states[index] ?? 'pending'] && (
            <small>{t(stateNotes[states[index] ?? 'pending'] ?? 'kdModelHidden')}</small>
          )}
        </span>
      ),
      mobile: index < 2,
      display: (row) => {
        const mark = row.marks[index] ?? 'none'
        return (
          <span className={'kd-mark ' + mark} title={t(markLabels[mark])}>
            <span className="sr">{t(markLabels[mark])}</span>
          </span>
        )
      },
    })),
    {
      id: 'prompt',
      title: t('kdAiPrompt'),
      display: (row) => (
        <span className="kd-prompt" title={row.prompts.map(promptLabel).join('\n')}>
          {promptLabel(row.prompts[0] ?? -1)}
          {row.prompts.length > 1 && <small> +{row.prompts.length - 1}</small>}
        </span>
      ),
    },
    {
      id: 'volume',
      title: t('kdAiVolume'),
      numeric: true,
      display: (row) =>
        row.volume !== null && row.volume > 0 ? (
          row.volume.toLocaleString(locale)
        ) : (
          <span className="sub">{t('kdNoVolume')}</span>
        ),
    },
    {
      id: 'difficulty',
      title: t('kdDifficulty'),
      display: (row) => {
        const value = rows.get(row.key)?.metrics?.difficulty
        return value === null || value === undefined ? '–' : <Difficulty value={value} />
      },
    },
  ]
  if (!matrix.models.length)
    return (
      <Panel className="kd-results">
        <State icon="bot" title={t('kdAiEmpty')} description={t('kdAiEmptyHint')} action={ask} />
      </Panel>
    )
  const asked = states.filter((s) => s !== 'pending').length
  return (
    <Panel className="kd-results kd-ai">
      <TableFilters
        lead={
          <Field label={t('kdContains')} placeholder={t('kdContains')} value={text} change={setText} />
        }
        end={ask}
        quick={[
          { id: 'all', label: t('kdQuickAll'), count: filtered(search) ? undefined : all.length },
          { id: 'volume', label: t('kdOnlyVolume'), count: all.filter((row) => row.hasVolume).length },
        ]}
        quickValue={search.kwShow === 'volume' ? 'volume' : 'all'}
        quickChange={(id) => set({ kwShow: id === 'volume' ? 'volume' : undefined })}
        fields={[
          { id: 'query', label: t('kdAiQuery'), kind: 'text' },
          {
            id: 'model',
            label: t('kdAiModel'),
            kind: 'choice',
            options: matrix.models.map((m, i) => ({ value: String(i), label: m.model })),
          },
          {
            id: 'prompt',
            label: t('kdAiPrompt'),
            kind: 'choice',
            options: matrix.prompts.map((_, i) => ({ value: String(i), label: promptLabel(i) })),
          },
        ]}
        values={
          {
            ...(search.kwOut ? { query: { kind: 'text', op: 'excludes', text: search.kwOut } } : {}),
            ...(models.length ? { model: { kind: 'choice', values: models.map(String) } } : {}),
            ...(prompts.length ? { prompt: { kind: 'choice', values: prompts.map(String) } } : {}),
          } satisfies FilterValues
        }
        change={(next) => {
          const query = next.query?.kind === 'text' ? next.query : undefined
          const list = (id: string) => {
            const value = next[id]
            return value?.kind === 'choice' && value.values.length ? value.values.join(',') : undefined
          }
          set({
            kwOut: query?.op === 'excludes' ? query.text.trim() || undefined : undefined,
            ...(query?.op === 'contains' ? { kwText: query.text.trim() || undefined } : {}),
            kwModel: list('model'),
            kwPrompt: list('prompt'),
          })
        }}
        total={filtered(search) ? shown.length : undefined}
        text={filterText(t, (n) => n.toLocaleString(locale))}
      />
      <div className="kd-table kd-matrix">
        <DataTable
          caption={t('kdAiCaption')}
          rows={visible}
          columns={columns}
          identify={(row) => row.key}
          empty={<State title={t('kdNoMatches')} />}
        />
      </div>
      <TablePager total={shown.length} page={page} size={size} />
      <div className="kd-foot">
        <span>
          {t('kdAiSummary', {
            shown: shown.length.toLocaleString(locale),
            total: all.length.toLocaleString(locale),
            prompts: matrix.prompts.length,
            asked,
            models: matrix.models.length,
            volume: all.filter((row) => row.hasVolume).length,
          })}
        </span>
        <span className="kd-legend" aria-label={t('kdLegend')}>
          <span>
            <span className="kd-mark observed" aria-hidden="true" /> {t('kdMarkObserved')}
          </span>
          <span>
            <span className="kd-mark stated" aria-hidden="true" /> {t('kdMarkStated')}
          </span>
          <span>
            <span className="kd-mark none" aria-hidden="true" /> {t('kdMarkNone')}
          </span>
        </span>
      </div>
    </Panel>
  )
}
const markLabels = {
  observed: 'kdMarkObserved',
  stated: 'kdMarkStated',
  none: 'kdMarkNone',
} as const satisfies Record<FanoutRow['marks'][number], Label>
