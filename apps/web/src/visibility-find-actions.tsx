import { useMemo, useRef, useState } from 'react'
import { Button, Notice, SelectionBar } from '@crawlfoundry/ui'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { runLimits, type RunSummary } from '@crawlfoundry/contracts/keyword-discovery'
import { Preferences } from '@crawlfoundry/contracts/settings'
import { promptLimit } from '@crawlfoundry/contracts/visibility'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { candidateQuery } from './keyword-discovery-view.ts'
import { useRefresh, type Discovery } from './keyword-discovery-data.ts'
import { SaveDialog } from './keyword-discovery-save.tsx'
import { byReason } from './left-out.tsx'
import { useMarketExport } from './market-export.tsx'
import { useWatchCommand, WatchedWindow, type Watched } from './question-watch.tsx'
import { sameQuestion, topicOf, type Similar } from './visibility-find-rows.ts'
import { useQuestions } from './visibility-measured.ts'
import { useAudience } from './visibility-new.tsx'

export const stayReasons = {
  duplicate: 'kfStayDuplicate',
  limit: 'kfStayLimit',
  running: 'kfStayRunning',
  missing: 'kfStayMissing',
} as const

// The questions this website watches already, by market and words. Two pages hold all it can watch.
export function useWatchedQuestions(run: RunSummary | undefined) {
  const list = { tracked: true, size: 100 } as const
  const first = useQuestions(list, 'watched', !!run)
  const more = (first.data?.total ?? 0) > list.size
  const second = useQuestions({ ...list, page: 2 }, 'watched-more', !!run && more)
  const known = useMemo(
    () =>
      new Map(
        [...(first.data?.rows ?? []), ...(second.data?.rows ?? [])].map((row) => [
          sameQuestion(row, row.question),
          row.prompt,
        ]),
      ),
    [first.data, second.data],
  )
  return (row: Pick<Similar, 'phrase'>) => run && known.get(sameQuestion(run, row.phrase))
}

// Watches found questions with the brand of the website. The research names their topic.
export function useWatchFound(run: RunSummary, say: (text: string) => void) {
  const { t, client } = usePage()
  const audience = useAudience()
  const command = useWatchCommand('visibility-questions')
  const [answer, setAnswer] = useState<Watched>()
  // The same question keeps its ID, so sending it again stores it once.
  const ids = useRef(new Map<string, DocumentId>())
  const idOf = (key: string) => {
    const id = ids.current.get(key) ?? DocumentId.parse(crypto.randomUUID())
    ids.current.set(key, id)
    return id
  }
  const language = Preferences.shape.language.safeParse(run.language).data
  const brand = audience.value?.brand.trim()
  return {
    // French and Spanish questions cannot be watched yet.
    ready: !!brand && !!language,
    unsupported: !language,
    pending: command.pending,
    watch: (rows: readonly Similar[], done: () => void) => {
      if (!brand || !language || !rows.length) return
      const names = new Map(rows.map((row) => [idOf(row.key), row.phrase]))
      const questions = rows.map((row) => {
        const topic = topicOf(run, row.phrase)
        return {
          ...{ id: idOf(row.key), text: row.phrase, market: run.market, language, brand },
          ...{ tracked: true, ...(topic && { topic }) },
        }
      })
      command.run(
        () => client.changeQuestions({ action: 'add', questions }),
        ({ done: added, same, refused, watched, limit, schedules }) => {
          const count = added.length + same.length
          const left = byReason(
            refused.map(({ id, reason }) => ({
              reason: t(stayReasons[reason], { limit: promptLimit }),
              name: names.get(id) ?? '',
            })),
          )
          if (left.length || schedules.length) setAnswer({ count, watched, limit, schedules, left })
          else say(t('kfWatched', { count }))
          done()
        },
      )
    },
    elements: (
      <>
        {command.problem}
        {answer && <WatchedWindow {...answer} close={() => setAnswer(undefined)} />}
      </>
    ),
  }
}
export type WatchFound = ReturnType<typeof useWatchFound>

export function FindBar({
  discovery,
  run,
  rows,
  watched,
  watching,
  plan,
  clear,
  say,
}: {
  discovery: Discovery
  run: RunSummary
  rows: Similar[]
  watched: (row: Similar) => DocumentId | undefined
  watching: WatchFound
  plan: ((phrase: string) => void) | undefined
  clear: () => void
  say: (text: string) => void
}) {
  const { t, locale, site, search } = usePage()
  const refresh = useRefresh(discovery)
  const [saving, save] = useState(false)
  const [failure, fail] = useState<unknown>()
  const output = useMarketExport([run.id, rows.map((row) => row.key)])
  const fresh = rows.filter((row) => !watched(row))
  const [single] = rows
  const over = rows.length > runLimits.selection
  const count = rows.length
  const most = t('kfWatchMost', { count: runLimits.selection })
  const crowded = fresh.length > promptLimit
  const copy = () =>
    output.run({
      checks: [{ kind: 'discovery', run: run.id, keys: rows.map((row) => row.key) }],
      write: () => {
        navigator.clipboard
          .writeText(rows.map((row) => row.phrase).join('\n'))
          .then(() => say(t('kfCopied', { count })))
          .catch(fail)
      },
    })
  return (
    <>
      {output.problem}
      {failure !== undefined && (
        <Notice
          alert
          tone="red"
          title={t(errorLabel(failure))}
          action={<Button onClick={() => fail(undefined)}>{t('close')}</Button>}
        />
      )}
      <SelectionBar
        label={t('kvSelection')}
        count={t('ktSelected', { count })}
        moreLabel={t('ktMore')}
        closeLabel={t('close')}
        close={clear}
        actions={[
          ...(site.canStart
            ? [
                {
                  id: 'watch',
                  label: watching.unsupported
                    ? t('kfWatchLanguage')
                    : crowded
                      ? t('kfWatchMost', { count: promptLimit })
                      : t(fresh.length ? 'kfWatch' : 'kfAllWatched'),
                  short: t('kfWatch'),
                  icon: 'eye' as const,
                  priority: 1,
                  busy: watching.pending,
                  disabled: !watching.ready || !fresh.length || crowded,
                  run: () => watching.watch(fresh, clear),
                },
                {
                  id: 'save',
                  label: over ? most : t('kdSaveToList'),
                  short: t('kdSaveToList'),
                  icon: 'bookmark' as const,
                  priority: 2,
                  disabled: over,
                  run: () => save(true),
                },
              ]
            : []),
          ...(plan
            ? [
                {
                  id: 'plan',
                  label: count === 1 ? t('cgPlan') : t('kfPlanOne'),
                  short: t('cgPlan'),
                  icon: 'pages' as const,
                  priority: 3,
                  disabled: count !== 1,
                  run: () => {
                    if (single) plan(single.phrase)
                  },
                },
              ]
            : []),
          {
            id: 'copy',
            label: over ? most : t('kdCopy'),
            short: t('kdCopy'),
            icon: 'copy',
            iconOnly: true,
            priority: 4,
            busy: output.pending,
            disabled: over,
            run: copy,
          },
        ]}
      />
      {saving && (
        <SaveDialog
          discovery={discovery}
          run={run.number}
          query={candidateQuery(search)}
          request={{ keys: rows.map((row) => row.key), count, tracked: false }}
          words="questions"
          close={() => save(false)}
          saved={({ added, existing }) => {
            save(false)
            clear()
            refresh()
            say(
              t('kfSaved', {
                added: added.toLocaleString(locale),
                existing: existing.toLocaleString(locale),
              }),
            )
          }}
        />
      )}
    </>
  )
}
