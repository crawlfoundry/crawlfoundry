import { useEffect, useState } from 'react'
import { Button, Dialog, Field, Notice } from '@crawlfoundry/ui'
import type { EditCandidates, RunSummary, Topic } from '@crawlfoundry/contracts/keyword-discovery'
import { Description } from '@crawlfoundry/contracts/keywords'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { useCandidates, useRefresh, useResearchOpen, type Discovery } from './keyword-discovery-data.ts'
import { words } from './keyword-discovery-view.ts'

type Target = Pick<EditCandidates, 'keys' | 'filter'>
// find: every keyword with a word. chosen: those of a selection. rename: those of a topic.
export type TopicTask =
  { kind: 'find' } | { kind: 'chosen'; target: Target; count: number } | { kind: 'rename'; topic: Topic }

// Hidden keywords follow their topic, so nothing of it stays behind.
export const wholeTopic = (id: string): Target[] => [
  { filter: { topics: [id] } },
  { filter: { topics: [id], hidden: true } },
]

// A topic of one's own: its name and, without a selection, the word its keywords have in common.
export function TopicDialog({
  discovery,
  run,
  task,
  close,
  done,
}: {
  discovery: Discovery
  run: RunSummary
  task: TopicTask
  close: () => void
  done: (text: string) => void
}) {
  const { t } = usePage()
  const active = useResearchOpen()
  const refresh = useRefresh(discovery)
  const [name, write] = useState(task.kind === 'rename' ? task.topic.name : '')
  // The word follows the name until it is written by hand.
  const [own, setOwn] = useState<string>()
  const word = own ?? name
  const [settled, settle] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => settle(word.trim()), 300)
    return () => clearTimeout(timer)
  }, [word])
  const include = words(settled)
  const found = useCandidates(discovery, task.kind === 'find' && include.length ? run : undefined, {
    include,
    pageSize: 1,
  })
  const current = settled === word.trim() && !found.isPlaceholderData
  const count =
    task.kind === 'chosen'
      ? task.count
      : task.kind === 'rename'
        ? task.topic.count
        : include.length && current
          ? found.data?.total
          : undefined
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const topic = Description.safeParse(name.trim()).data
  const same = task.kind === 'rename' && topic === task.topic.name
  const ready = !!topic && !same && !!count && !busy
  async function submit() {
    if (!topic) return
    setBusy(true)
    setError(undefined)
    try {
      const targets =
        task.kind === 'rename'
          ? wholeTopic(task.topic.id)
          : [task.kind === 'chosen' ? task.target : { filter: { include } }]
      for (const target of targets) await discovery.api.edit(run.number, { ...target, topic })
      if (!active.current) return refresh()
      done(t(task.kind === 'rename' ? 'kwtRenamed' : 'kwtOwnMade', { topic }))
    } catch (failure) {
      setError(failure)
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={t(task.kind === 'rename' ? 'kwtRename' : 'kwtOwn')}
      close={close}
      closeLabel={t('close')}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready) submit().catch(() => undefined)
        }}
      >
        <Field type="text" label={t('kwtOwnName')} maxLength={64} value={name} change={write} />
        {task.kind === 'find' && (
          <Field type="text" label={t('kwtOwnWord')} maxLength={80} value={word} change={setOwn} />
        )}
        {/* The line keeps its place while the count is on its way. */}
        <p className="sub kd-topic-fits" role="status">
          {count === undefined
            ? found.isError
              ? t(errorLabel(found.error))
              : ' '
            : t(task.kind === 'rename' ? 'kwtCount' : 'kwtOwnFits', { count })}
        </p>
        {error !== undefined && <Notice alert tone="red" title={t(errorLabel(error))} />}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" icon={busy ? 'loading' : undefined} disabled={!ready}>
            {t(task.kind === 'rename' ? 'kwtRename' : 'kwtOwnMake')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
