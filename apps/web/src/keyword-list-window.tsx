import { useState, type ReactNode } from 'react'
import { Button, Check, Dialog, Field, Icon, Notice, Select } from '@crawlfoundry/ui'
import { ListName } from '@crawlfoundry/contracts/keywords'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { useKeywordLists } from './keyword-lists-dialogs.tsx'

export type ListOutcome = {
  // Leaves the window once it was read, or at once if nothing stayed out.
  leave: () => void
  // What the server left out and why.
  left?: ReactNode
}

// "Save to a list" in the shared dialog frame: an existing or a new list, wherever keywords or
// questions come from. What the server left out stays on screen with its reason.
export function ListWindow({
  title,
  line,
  hint,
  action,
  track,
  send,
  close,
}: {
  title: string
  line: string
  hint: string
  // The button with the number of keywords.
  action: string
  // Offers to track the keywords in the rankings as well.
  track?: { chosen: boolean; change: (on: boolean) => void }
  send: (list: string | null) => Promise<ListOutcome>
  close: () => void
}) {
  const { t } = usePage()
  const lists = useKeywordLists(true)
  const manual = lists.data?.lists.filter((list) => list.mode === 'manual') ?? []
  const [choice, choose] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [outcome, setOutcome] = useState<ListOutcome>()
  const list =
    choice === 'new'
      ? ListName.safeParse(name.trim()).data
      : manual.find((item) => item.id === choice)?.name
  const ready = !choice || !!list
  async function submit() {
    setBusy(true)
    setError(undefined)
    try {
      const answer = await send(list ?? null)
      if (answer.left) setOutcome(answer)
      else answer.leave()
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  const leave = outcome?.leave ?? close
  return (
    <Dialog title={title} close={leave} closeLabel={t('close')} settled={!!outcome}>
      <form
        className="kd-buy"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready && !busy) submit().catch(() => undefined)
        }}
      >
        <div className="kd-buy-body">
          <div className="kd-order">
            <span className="tile teal">
              <Icon name="bookmark" />
            </span>
            <div>
              <strong>{line}</strong>
              <span className="sub">{hint}</span>
            </div>
          </div>
          <div className="field">
            <span>{t('kdList')}</span>
            <Select
              label={t('kdList')}
              value={choice}
              change={choose}
              options={[
                { value: '', label: t('kdNoList') },
                ...manual.map((item) => ({ value: item.id, label: item.name })),
                { value: 'new', label: t('kdNewList') },
              ]}
            />
          </div>
          {choice === 'new' && (
            <Field type="text" label={t('kdListName')} value={name} change={setName} maxLength={80} />
          )}
          {track && <Check label={t('kdAlsoTrack')} checked={track.chosen} change={track.change} />}
          {outcome?.left}
          {error !== undefined && <Notice tone="red" alert title={t(errorLabel(error))} />}
        </div>
        <div className="actions end">
          <Button onClick={leave}>{t(outcome ? 'close' : 'cancel')}</Button>
          <Button
            type="submit"
            variant="primary"
            icon={busy ? 'loading' : 'bookmark'}
            disabled={busy || !ready || !!outcome}
          >
            {action}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
