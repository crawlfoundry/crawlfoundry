import { useState } from 'react'
import { Button, Dialog, Field, Select } from '@crawlfoundry/ui'
import { SavedViewName, type SavedView, type SavedViewState } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'

export function useKeywordViews(enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['keyword-views'],
    async (signal) => {
      const res = await client.keywordViews(signal)
      if (res.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return res
    },
    enabled,
  )
}

export function sameViewState(a: SavedViewState, b: SavedViewState) {
  return JSON.stringify(canonicalView(a)) === JSON.stringify(canonicalView(b))
}

function canonicalView(v: SavedViewState): SavedViewState {
  return {
    ...(v.focus !== undefined ? { focus: v.focus } : {}),
    ...(v.url !== undefined ? { url: v.url } : {}),
    ...(v.text !== undefined ? { text: v.text } : {}),
    ...(v.origin !== undefined ? { origin: v.origin } : {}),
    ...(v.list !== undefined ? { list: v.list } : {}),
    ...(v.topic !== undefined ? { topic: v.topic } : {}),
    ...(v.topicState !== undefined ? { topicState: v.topicState } : {}),
    ...(v.intent !== undefined ? { intent: v.intent } : {}),
    ...(v.priority !== undefined ? { priority: v.priority } : {}),
    ...(v.positionBand !== undefined ? { positionBand: v.positionBand } : {}),
    ...(v.market !== undefined ? { market: v.market } : {}),
    ...(v.device !== undefined ? { device: v.device } : {}),
    ...(v.language !== undefined ? { language: v.language } : {}),
    ...(v.tracked !== undefined ? { tracked: v.tracked } : {}),
    order: v.order,
    desc: v.desc,
    columns: v.columns,
    ...(v.mode !== undefined ? { mode: v.mode } : {}),
    ...(v.axis !== undefined ? { axis: v.axis } : {}),
  }
}

export function SavedViewsControl({
  views,
  activeId,
  currentState,
  canEdit,
  onApply,
  onSaved,
  onDeleted,
}: {
  views: SavedView[]
  activeId: string
  currentState: SavedViewState
  canEdit: boolean
  onApply: (view: SavedView | null) => void
  onSaved: (view: SavedView) => void
  onDeleted: (id: string) => void
}) {
  const { t, client } = usePage()
  const { run, pending, problem, clear } = useCommand()
  const [dialog, setDialog] = useState<'save' | 'delete' | null>(null)
  const [name, setName] = useState('')

  const activeView = views.find((v) => v.id === activeId)
  const dirty = activeView ? !sameViewState(activeView.state, currentState) : false
  const parsedName = SavedViewName.safeParse(name)

  function openSave() {
    clear()
    setName(activeView?.name ?? '')
    setDialog('save')
  }

  function saveNew() {
    if (!parsedName.success || pending) return
    run(
      () => client.createKeywordView({ name: parsedName.data, state: canonicalView(currentState) }),
      (res) => {
        setDialog(null)
        onSaved(res.view)
      },
    )
  }

  function overwriteActive() {
    if (!activeView || !parsedName.success || pending) return
    run(
      () =>
        client.updateKeywordView(activeView.id, {
          name: parsedName.data,
          state: canonicalView(currentState),
        }),
      (res) => {
        setDialog(null)
        onSaved(res.view)
      },
    )
  }

  function removeActive() {
    if (!activeView || pending) return
    run(
      () => client.deleteKeywordView(activeView.id),
      () => {
        setDialog(null)
        onDeleted(activeView.id)
      },
    )
  }

  return (
    <>
      <div className="feature-row">
        <Select
          label={t('klSavedViews')}
          value={activeId}
          options={[
            { value: '', label: t('klDefaultView') },
            ...views.map((v) => ({ value: v.id, label: v.name })),
          ]}
          change={(id) => onApply(views.find((v) => v.id === id) ?? null)}
        />
        {canEdit && (
          <>
            <Button
              variant="ghost"
              icon="bookmark"
              active={dirty}
              disabled={pending}
              onClick={openSave}
            >
              {t(dirty && activeView ? 'klUpdateView' : 'klSaveView')}
            </Button>
            {activeView && (
              <Button
                variant="ghost"
                icon="trash"
                aria-label={t('klDeleteView') + ': ' + activeView.name}
                disabled={pending}
                onClick={() => {
                  clear()
                  setDialog('delete')
                }}
              />
            )}
          </>
        )}
      </div>
      {dialog === 'save' && (
        <Dialog title={t('klSaveView')} closeLabel={t('close')} close={() => setDialog(null)}>
          <div className="stack">
            <Field
              type="text"
              label={t('klViewName')}
              value={name}
              maxLength={60}
              disabled={pending}
              change={setName}
            />
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => setDialog(null)}>
                {t('cancel')}
              </Button>
              {activeView && (
                <Button disabled={pending || !parsedName.success} onClick={overwriteActive}>
                  {t('klUpdateView')}
                </Button>
              )}
              <Button variant="primary" disabled={pending || !parsedName.success} onClick={saveNew}>
                {t('save')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {dialog === 'delete' && activeView && (
        <Dialog title={t('klDeleteView')} closeLabel={t('close')} close={() => setDialog(null)}>
          <div className="stack">
            <p>{activeView.name}</p>
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => setDialog(null)}>
                {t('cancel')}
              </Button>
              <Button variant="primary" disabled={pending} onClick={removeActive}>
                {t('klDeleteView')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
