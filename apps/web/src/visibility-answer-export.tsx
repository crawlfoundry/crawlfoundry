import { useState } from 'react'
import { Button, Dialog, Loading, Notice, Select } from '@crawlfoundry/ui'
import {
  answerExportLimit,
  type AnswerExportQuery,
  type AnswerExportRow,
} from '@crawlfoundry/contracts/visibility-export'
import { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { answerArea } from './export-answers.ts'
import { ExportDialog } from './export-dialog.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { providerName } from './provider-names.ts'

type Scope = Omit<AnswerExportQuery, 'page' | 'upto'>

// The answers of the watched questions as a file. One provider that forbids passing its answers on
// blocks the whole file, so the dialog can leave it out.
export function ExportAnswers({ prompts }: { prompts: DocumentId[] }) {
  const { t } = usePage()
  const [open, set] = useState(false)
  return (
    <>
      <Button
        variant="ghost"
        icon="download"
        className="icon-only"
        aria-label={t('klExport')}
        title={t('klExport')}
        onClick={() => set(true)}
      />
      {open && <AnswerFile prompts={prompts} close={() => set(false)} />}
    </>
  )
}

function AnswerFile({
  prompts,
  close,
}: {
  // The questions of the visible page.
  prompts: DocumentId[]
  close: () => void
}) {
  const { t, locale, client, site } = usePage()
  const [source, choose] = useState<VisibilityProvider>()
  const chosen = source ? { source } : {}
  const page = { ...chosen, prompts: prompts.slice(0, 100) }
  const read = async (scope: Scope, page: number, upto: number | undefined, signal: AbortSignal) => {
    const data = await client.exportAnswers({ ...scope, page, ...(upto && { upto }) }, signal)
    if (data.workspaceId !== site.workspaceId || data.page !== page) throw new RequestError('forbidden')
    return data
  }
  // Another provider keeps the dialog with its choices until the new numbers arrive.
  const view = { ...chosen, part: 'answers' }
  const first = useSiteQuery(['visibility-answer-export', prompts, view], async (signal) => {
    // Null when the choice has more rows than a file holds. The other choice stays possible.
    const total = async (scope: Scope) => {
      try {
        return (await read(scope, 1, undefined, signal)).total
      } catch (error) {
        if (error instanceof RequestError && error.code === 'limit_reached') return null
        throw error
      }
    }
    const [all, some] = await Promise.all([total(chosen), prompts.length ? total(page) : undefined])
    return { all, some }
  })
  const collect = (scope: Scope) => async (signal: AbortSignal, progress: (done: number) => void) => {
    // Read again, because the numbers on screen may still belong to the provider before.
    const start = await read(scope, 1, undefined, signal)
    const rows: AnswerExportRow[] = [...start.rows]
    progress(rows.length)
    for (let page = 2; rows.length < start.total; page++) {
      const next = await read(scope, page, start.upto, signal)
      if (next.total !== start.total || !next.rows.length) throw new RequestError('conflict')
      rows.push(...next.rows)
      progress(rows.length)
    }
    return rows
  }
  if (first.isError || !first.data)
    return (
      <Dialog title={t('exTitle', { area: t('avTitle') })} closeLabel={t('close')} close={close}>
        {first.isError ? <LoadProblem query={first} /> : <Loading label={t('loading')} />}
      </Dialog>
    )
  const { all, some } = first.data
  return (
    <ExportDialog
      area={answerArea({ t, locale })}
      initial={all === null && some ? 'page' : 'all'}
      filtered={!!source}
      close={close}
      options={
        <>
          {all === null && (
            <Notice
              tone="amber"
              title={t('avTooMany', { count: answerExportLimit.toLocaleString(locale) })}
            />
          )}
          <Select<VisibilityProvider | ''>
            label={t('avSource')}
            value={source ?? ''}
            change={(value) => choose(value || undefined)}
            options={[
              { value: '', label: t('avAllSources') },
              ...VisibilityProvider.options.map((provider) => ({
                value: provider,
                label: providerName(provider),
              })),
            ]}
          />
        </>
      }
      scopes={{
        ...(some !== undefined && { page: { count: some ?? 0, load: collect(page) } }),
        // Without a count the choice is off.
        all: { count: all ?? 0, load: collect(chosen) },
      }}
    />
  )
}
