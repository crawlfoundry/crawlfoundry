import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Dialog, Segments, SelectionBar, type SelectionAction } from '@crawlfoundry/ui'
import type { CompetitorExport, KeywordGapChange } from '@crawlfoundry/contracts/competitor-insights'
import './export-dialog.css'
import { usePage } from './context.ts'
import { usePoolApi } from './competitors-data.ts'
import { rivalsIn, type Words } from './competitors-words-data.ts'
import type { Shared } from './competitors-parts.tsx'
import { downloadBlob } from './delimited.ts'
import { useCommand } from './feature-state.tsx'
import { ToastLine } from './keyword-discovery-buy.tsx'
import { AdoptionNote, useAdoption } from './keyword-window.tsx'

// What a person does with keywords of the comparison: keep them, plan a page, make a task of
// them or hide them. Everything here is free.

export function useWordActions(shared: Shared, words: Words, clear: () => void) {
  const { t, site, search, openSite } = usePage()
  const api = usePoolApi()
  const queries = useQueryClient()
  const adoption = useAdoption(shared.market)
  const { run, pending, problem } = useCommand('competitor-words')
  const [text, say] = useState<string>()
  const rivals = rivalsIn(search, shared.sides)
  const listed = words.source === 'lists'
  const { allowed } = adoption
  const change = (
    phrases: string[],
    action: KeywordGapChange['action'],
    told: (done: { changed: number; known: number; matched: number }) => string,
  ) => {
    say(undefined)
    run(
      () =>
        api.gapsChange({
          market: shared.market,
          selection: { kind: 'phrases', phrases },
          action,
        }),
      (done) => {
        say(told(done))
        clear()
        queries.invalidateQueries({ queryKey: words.key }).catch(() => undefined)
      },
    )
  }
  return {
    allowed,
    busy: pending || adoption.pending,
    // Tracked keywords are in the database already.
    keep: allowed && listed,
    plans: site.canStart && !!site.modules?.includes('content'),
    // Only a keyword you do not rank for becomes a task here.
    tasks: allowed && listed && words.shown === 'gap' && !!site.modules?.includes('agents'),
    hides: allowed && listed,
    hidden: !!search.cpHidden,
    save: (phrases: string[]) =>
      adoption.add(phrases, { type: 'save' }, { clear, restore: () => undefined }),
    plan: (phrase: string) => openSite(site, '/content', { coView: 'planning', term: phrase }),
    task: (phrases: string[]) =>
      change(phrases, { do: 'task', ...(rivals.length && { rivals }) }, ({ changed, known, matched }) =>
        [
          changed > 0 && t('cgTasks', { count: changed }),
          known > 0 && t('cgTasksKnown', { count: known }),
          matched > changed + known && t('cgTasksNone', { count: matched - changed - known }),
        ]
          .filter(Boolean)
          .join(' '),
      ),
    hide: (phrases: string[]) =>
      change(phrases, { do: 'hide' }, ({ matched }) => t('cgHidden', { count: matched })),
    show: (phrases: string[]) =>
      change(phrases, { do: 'show' }, ({ matched }) => t('cgShown', { count: matched })),
    notes: (
      <>
        <AdoptionNote state={adoption} floating />
        {problem ? (
          <div className="kd-toast kw-toast" role="status">
            {problem}
          </div>
        ) : (
          text !== undefined && <ToastLine toast={{ text }} close={() => say(undefined)} />
        )}
      </>
    ),
  }
}
export type WordActions = ReturnType<typeof useWordActions>

export function WordsBar({
  picked,
  actions,
  close,
}: {
  picked: string[]
  actions: WordActions
  close: () => void
}) {
  const { t, locale } = usePage()
  if (!picked.length) return null
  const [only] = picked
  const { busy } = actions
  const list: (SelectionAction | false)[] = [
    actions.keep && {
      ...{ id: 'keep', label: t('cgKeepLong'), short: t('cgKeep'), icon: 'bookmark', priority: 1 },
      ...{ busy, run: () => actions.save(picked) },
    },
    // Planning opens one keyword.
    actions.plans &&
      picked.length === 1 && {
        ...{ id: 'plan', label: t('cgPlan'), short: t('cgPlan'), icon: 'pages', priority: 2 },
        ...{ run: () => only !== undefined && actions.plan(only) },
      },
    actions.tasks && {
      ...{ id: 'task', label: t('cgTask'), short: t('cgTaskShort'), icon: 'jobs', priority: 3 },
      ...{ busy, run: () => actions.task(picked) },
    },
    actions.hides &&
      (actions.hidden
        ? {
            ...{ id: 'show', label: t('cgShow'), short: t('cgShow'), icon: 'eye', priority: 4 },
            ...{ busy, run: () => actions.show(picked) },
          }
        : {
            ...{ id: 'hide', label: t('cgHide'), short: t('cgHide'), icon: 'unwatch', priority: 4 },
            ...{ busy, run: () => actions.hide(picked) },
          }),
  ]
  return (
    <SelectionBar
      label={t('cgSelection')}
      count={t('cgSelected', { count: picked.length.toLocaleString(locale) })}
      actions={list.filter((action) => action !== false)}
      close={close}
      closeLabel={t('cgClear')}
      moreLabel={t('cgMore')}
    />
  )
}

const formats = {
  xlsx: { note: 'exExcelNote', load: 'exLoadExcel' },
  csv: { note: 'exCsvNote', load: 'exLoadCsv' },
  json: { note: 'exJsonNote', load: 'exLoadJson' },
} as const
type Format = keyof typeof formats
type Asked = CompetitorExport extends infer Kind
  ? Kind extends { kind: string; filter: unknown }
    ? Pick<Kind, 'kind' | 'filter'>
    : never
  : never
// The file holds everything the filters leave, not only the shown page. The server writes it.
export function WordsFile({
  asked,
  count,
  area,
  text,
  reason,
  close,
}: {
  asked: Asked
  count: number
  // What the file is about and holds. Without them it is the list of keywords.
  area?: string
  text?: string
  reason?: string | undefined
  close: () => void
}) {
  const { t, locale } = usePage()
  const api = usePoolApi()
  const [format, setFormat] = useState<Format>('xlsx')
  const { run, pending, problem, clear } = useCommand('competitor-words-file')
  const load = () => {
    clear()
    run(
      () => api.file({ ...asked, format, locale }),
      ({ name, content }) => {
        downloadBlob(name, content)
        close()
      },
    )
  }
  return (
    <Dialog
      title={t('exTitle', { area: area ?? t('cgFile') })}
      close={close}
      closeLabel={t('close')}
      dismissible
    >
      <div className="ex-dialog">
        <div className="ex-choices" inert={pending}>
          <p className="sub">{text ?? t('cgFileText', { count: count.toLocaleString(locale) })}</p>
          {reason && <p className="sub">{reason}</p>}
          <div className="ex-group">
            <span>{t('exFormat')}</span>
            <Segments<Format>
              label={t('exFormat')}
              value={format}
              change={setFormat}
              options={[
                { value: 'xlsx', label: 'Excel' },
                { value: 'csv', label: 'CSV' },
                { value: 'json', label: 'JSON' },
              ]}
            />
            <p className="sub">{t(formats[format].note)}</p>
          </div>
        </div>
        {problem}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            variant="primary"
            icon={pending ? 'loading' : 'download'}
            disabled={pending}
            onClick={load}
          >
            {t(pending ? 'exWorking' : formats[format].load)}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
