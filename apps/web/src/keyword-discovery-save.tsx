import { useState } from 'react'
import { Button, Check, Dialog, Field, Icon, Notice, Select } from '@crawlfoundry/ui'
import { ListName } from '@crawlfoundry/contracts/keywords'
import type { CandidateQuery, SavedCandidates } from '@crawlfoundry/contracts/keyword-discovery'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { useKeywordLists } from './keyword-lists-dialogs.tsx'
import type { Discovery } from './keyword-discovery-data.ts'

export type SaveRequest = { keys: string[] | 'all'; count: number; tracked: boolean }

// "Save to a list" in the shared dialog frame: an existing or a new list, and
// optionally tracking in rankings. Uses the normal keyword import with its limits.
export function SaveDialog({
  discovery,
  run,
  query,
  request,
  close,
  saved,
}: {
  discovery: Discovery
  run: number
  query: CandidateQuery
  request: SaveRequest
  close: () => void
  saved: (result: SavedCandidates) => void
}) {
  const { t } = usePage()
  const lists = useKeywordLists(true)
  const manual = lists.data?.lists.filter((list) => list.mode === 'manual') ?? []
  const [choice, choose] = useState('')
  const [name, setName] = useState('')
  const [tracked, setTracked] = useState(request.tracked)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [result, setResult] = useState<SavedCandidates>()
  const list = choice === 'new' ? ListName.safeParse(name.trim()) : undefined
  const ready = choice !== 'new' || !!list?.success
  async function submit() {
    setBusy(true)
    setError(undefined)
    try {
      const answer = await discovery.api.save(run, {
        ...(request.keys === 'all' ? { filter: query } : { keys: request.keys }),
        list: choice === 'new' ? (list?.data ?? null) : choice || null,
        tracked,
      })
      if (answer.reason) setResult(answer)
      else saved(answer)
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  const { count } = request
  // Part of a large selection can already be saved when a limit is reached.
  const leave = () => (result && result.added + result.existing > 0 ? saved(result) : close())
  return (
    <Dialog
      title={t(tracked ? 'kdTrackTitle' : 'kdSaveTitle')}
      close={leave}
      closeLabel={t('close')}
      settled={!!result}
    >
      <form
        className="stack kd-buy"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready && !busy) submit().catch(() => undefined)
        }}
      >
        <div className="kd-order">
          <span className="tile teal">
            <Icon name="bookmark" />
          </span>
          <div>
            <strong>{t('kdSaveLine', { count })}</strong>
            <span className="sub">{t('kdSaveHint')}</span>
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
              ...manual.map((item) => ({ value: item.name, label: item.name })),
              { value: 'new', label: t('kdNewList') },
            ]}
          />
        </div>
        {choice === 'new' && (
          <Field type="text" label={t('kdListName')} value={name} change={setName} maxLength={80} />
        )}
        <Check label={t('kdAlsoTrack')} checked={tracked} change={setTracked} />
        {result?.reason === 'language_unsupported' && (
          <Notice tone="amber" title={t('kdSaveLanguage')} />
        )}
        {result?.reason === 'limit_reached' && (
          <Notice
            tone="amber"
            title={t('kdSaveSkipped', { count: result.skipped })}
            description={t('kdSavedResult', { added: result.added, existing: result.existing })}
          />
        )}
        {error !== undefined && <Notice tone="red" alert title={t(errorLabel(error))} />}
        <div className="actions end">
          <Button onClick={leave}>{t(result ? 'close' : 'cancel')}</Button>
          <Button
            type="submit"
            variant="primary"
            icon={busy ? 'loading' : 'bookmark'}
            disabled={busy || !ready || !!result}
          >
            {t('kdSaveCount', { count })}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
