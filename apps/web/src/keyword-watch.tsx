import { useState } from 'react'
import { Button, Dialog, Field, type SelectionAction } from '@crawlfoundry/ui'
import type { KeywordsWatched } from '@crawlfoundry/contracts/agent/ai-visibility'
import type { BulkFilter, KeywordId, KeywordRow } from '@crawlfoundry/contracts/keywords'
import { isQuestion } from '@crawlfoundry/contracts/question-text'
import { promptLimit } from '@crawlfoundry/contracts/visibility'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { byReason } from './left-out.tsx'
import { useWatchCommand, WatchedWindow } from './question-watch.tsx'

const pageSize = 100
const reasons = {
  missing: 'kfStayMissing',
  not_question: 'kfStayNoQuestion',
  duplicate: 'kfStayDuplicate',
  limit: 'kfStayLimit',
} as const satisfies Record<KeywordsWatched['refused'][number]['reason'], string>

// Watches selected questions of the keyword database in AI visibility. What the running schedules
// do with them stands in the answer of the server.
export function useWatchKeywords({
  rows,
  all,
  except,
  filter,
  count,
  done,
}: {
  rows: KeywordRow[]
  all: boolean
  except: KeywordId[]
  filter: BulkFilter
  count: number
  // Without a message the change is announced elsewhere.
  done: (message?: string) => void
}) {
  const { t, client, site } = usePage()
  const command = useWatchCommand('kw-watch')
  const [answer, setAnswer] = useState<{ result: KeywordsWatched; names: Map<KeywordId, string> }>()
  const [brand, setBrand] = useState<string>()
  const offered = site.canStart && site.modules?.includes('visibility')
  const some = all || rows.some((row) => isQuestion(row.phrase, row.language))
  // The server answers for at most this many at once.
  const over = count > promptLimit
  async function selected() {
    if (!all) return rows
    const found: KeywordRow[] = []
    const left = new Set(except)
    for (let page = 1; found.length < count; page++) {
      const { items } = await client.library(
        { ...filter, order: 'phrase', desc: false, page, size: pageSize },
        new AbortController().signal,
      )
      found.push(...items.filter((row) => !left.has(row.id)))
      if (items.length < pageSize) break
    }
    return found.slice(0, promptLimit)
  }
  function watch(name?: string) {
    command.run(
      async () => {
        const chosen = await selected()
        const result = await client.watchKeywords({
          keywordIds: chosen.map((row) => row.id),
          ...(name && { brand: name }),
        })
        return { result, names: new Map(chosen.map((row) => [row.id, row.phrase])) }
      },
      (value) => {
        setBrand(undefined)
        const { done: added, same, refused, schedules } = value.result
        if (refused.length || schedules.length) setAnswer(value)
        else done(t('kfWatched', { count: added.length + same.length }))
      },
    )
  }
  const { error } = command
  // A website without a name for its brand is asked for it here.
  const nameless = error instanceof RequestError && error.fields.some((field) => field.path === 'brand')
  const action: SelectionAction[] = offered
    ? [
        {
          id: 'watch',
          label: over
            ? t('kfWatchMost', { count: promptLimit })
            : some
              ? t('kfWatchInAi')
              : t('kfWatchNoQuestion'),
          short: t('kfWatchShort'),
          icon: 'eye',
          priority: 3,
          busy: command.pending,
          disabled: !some || over || command.pending,
          run: () => watch(),
        },
      ]
    : []
  const elements = nameless ? (
    <Dialog title={t('kfBrandTitle')} close={command.clear} closeLabel={t('close')}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          const name = (brand ?? site.displayName ?? site.domain).trim()
          if (name) watch(name)
        }}
      >
        <Field
          type="text"
          label={t('kfBrand')}
          value={brand ?? site.displayName ?? site.domain}
          change={setBrand}
          maxLength={120}
        />
        <p className="sub">{t('kfBrandHint')}</p>
        <div className="actions end">
          <Button onClick={command.clear}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" icon="eye" disabled={brand?.trim() === ''}>
            {t('kfWatch')}
          </Button>
        </div>
      </form>
    </Dialog>
  ) : command.full ? (
    command.problem
  ) : command.problem ? (
    <div className="kd-toast kw-toast">{command.problem}</div>
  ) : answer ? (
    <Watched {...answer} close={() => done()} />
  ) : null
  return { action, elements }
}

function Watched({
  result: { done, same, refused, watched, limit, schedules },
  names,
  close,
}: {
  result: KeywordsWatched
  names: Map<KeywordId, string>
  close: () => void
}) {
  const { t } = usePage()
  return (
    <WatchedWindow
      count={done.length + same.length}
      {...{ watched, limit, schedules, close }}
      left={byReason(
        refused.map(({ keywordId, reason }) => ({
          reason: t(reasons[reason], { limit: promptLimit }),
          name: names.get(keywordId) ?? '',
        })),
      )}
    />
  )
}
