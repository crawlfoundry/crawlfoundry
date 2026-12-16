import { useState } from 'react'
import { Badge, Button, Dialog, Field, Notice, Segments } from '@crawlfoundry/ui'
import { ListName, type KeywordList } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import {
  RuleBuilder,
  compileDraftRules,
  toDraftRules,
  type DraftRules,
} from './keyword-lists-rules.tsx'

export function useKeywordLists(enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['keyword-lists'],
    async (signal) => {
      const res = await client.keywordLists(signal)
      if (res.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return res
    },
    enabled,
  )
}

type View =
  | { kind: 'overview' }
  | { kind: 'create' }
  | { kind: 'edit'; list: KeywordList }
  | { kind: 'delete'; list: KeywordList }

export type ListChangeEvent =
  | { kind: 'created'; list: KeywordList }
  | { kind: 'updated'; list: KeywordList; previousName: string }
  | { kind: 'deleted'; name: string }

export function ListManagerDialog({
  close,
  onSelectList,
  onChanged,
  initialMode,
}: {
  close: () => void
  onSelectList: (name: string) => void
  onChanged: (event: ListChangeEvent) => void
  initialMode?: 'overview' | 'create'
}) {
  const { t, client } = usePage()
  const listsQuery = useKeywordLists(true)
  const { run, pending, problem, clear } = useCommand()
  const [view, setView] = useState<View>(() =>
    initialMode === 'create' ? { kind: 'create' } : { kind: 'overview' },
  )
  const [mode, setMode] = useState<'manual' | 'smart'>('manual')
  const [name, setName] = useState('')
  const [rules, setRules] = useState<DraftRules>(() => toDraftRules(null))

  function startCreate(nextMode: 'manual' | 'smart' = 'manual') {
    clear()
    setMode(nextMode)
    setName('')
    setRules(toDraftRules(null))
    setView({ kind: 'create' })
  }
  function startEdit(list: KeywordList) {
    clear()
    setMode(list.mode)
    setName(list.name)
    setRules(toDraftRules(list.rules))
    setView({ kind: 'edit', list })
  }
  function startDelete(list: KeywordList) {
    clear()
    setView({ kind: 'delete', list })
  }

  const parsedName = ListName.safeParse(name)
  const compiledRules = mode === 'smart' ? compileDraftRules(rules) : null
  const valid = parsedName.success && (mode === 'manual' || compiledRules !== null)

  function submitCreate() {
    if (!parsedName.success || pending) return
    if (mode === 'smart') {
      if (!compiledRules) return
      run(
        () => client.createKeywordList({ mode: 'smart', name: parsedName.data, rules: compiledRules }),
        (res) => {
          onChanged({ kind: 'created', list: res.list })
          setView({ kind: 'overview' })
        },
      )
      return
    }
    run(
      () => client.createKeywordList({ mode: 'manual', name: parsedName.data }),
      (res) => {
        onChanged({ kind: 'created', list: res.list })
        setView({ kind: 'overview' })
      },
    )
  }

  function submitEdit(target: KeywordList) {
    if (!parsedName.success || pending) return
    if (target.mode === 'smart') {
      if (!compiledRules) return
      run(
        () =>
          client.updateKeywordList(target.id, {
            ...(parsedName.data !== target.name ? { name: parsedName.data } : {}),
            rules: compiledRules,
          }),
        (res) => {
          onChanged({ kind: 'updated', list: res.list, previousName: target.name })
          setView({ kind: 'overview' })
        },
      )
      return
    }
    if (parsedName.data === target.name) {
      setView({ kind: 'overview' })
      return
    }
    run(
      () => client.updateKeywordList(target.id, { name: parsedName.data }),
      (res) => {
        onChanged({ kind: 'updated', list: res.list, previousName: target.name })
        setView({ kind: 'overview' })
      },
    )
  }

  function submitDelete(target: KeywordList) {
    if (pending) return
    run(
      () => client.deleteKeywordList(target.id),
      () => {
        onChanged({ kind: 'deleted', name: target.name })
        setView({ kind: 'overview' })
      },
    )
  }

  const title =
    view.kind === 'create'
      ? t('klCreateList')
      : view.kind === 'edit'
        ? t('klListEdit')
        : view.kind === 'delete'
          ? t('klListDelete')
          : t('klManageLists')

  return (
    <Dialog title={title} closeLabel={t('close')} close={close}>
      <div className="stack">
        {view.kind === 'overview' && (
          <>
            <div className="actions end">
              <Button variant="primary" icon="plus" disabled={pending} onClick={() => startCreate('manual')}>
                {t('klCreateList')}
              </Button>
            </div>
            <ResultPanel query={listsQuery}>
              {({ lists }) =>
                lists.length === 0 ? (
                  <Notice icon="bookmark" title={t('klNoTopic')} />
                ) : (
                  <div className="feature-list">
                    {lists.map((item) => (
                      <div key={item.id} className="feature-row split feature-pad">
                        <div className="feature-row">
                          <Button
                            variant="link"
                            onClick={() => {
                              onSelectList(item.name)
                              close()
                            }}
                          >
                            {item.name}
                          </Button>
                          <Badge tone={item.mode === 'smart' ? 'purple' : 'neutral'}>
                            {t(item.mode === 'smart' ? 'klSmartList' : 'klManualList')}
                          </Badge>
                          <span className="sub">{t('klListCount', { count: item.count })}</span>
                        </div>
                        <div className="actions">
                          <Button variant="ghost" disabled={pending} onClick={() => startEdit(item)}>
                            {t(item.mode === 'manual' ? 'klListRename' : 'klListEdit')}
                          </Button>
                          <Button
                            variant="ghost"
                            icon="trash"
                            aria-label={t('klListDelete') + ': ' + item.name}
                            disabled={pending}
                            onClick={() => startDelete(item)}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )
              }
            </ResultPanel>
            <div className="actions end">
              <Button onClick={close}>{t('close')}</Button>
            </div>
          </>
        )}
        {view.kind === 'create' && (
          <>
            <div className="feature-row split">
              <span className="sub">{t('klListMode')}</span>
              <Segments
                label={t('klListMode')}
                value={mode}
                change={setMode}
                options={[
                  { value: 'manual', label: t('klManualList') },
                  { value: 'smart', label: t('klSmartList') },
                ]}
              />
            </div>
            <Field
              type="text"
              label={t('kwList')}
              value={name}
              maxLength={80}
              disabled={pending}
              change={setName}
            />
            {mode === 'smart' && <RuleBuilder value={rules} change={setRules} disabled={pending} />}
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => setView({ kind: 'overview' })}>
                {t('back')}
              </Button>
              <Button variant="primary" disabled={pending || !valid} onClick={submitCreate}>
                {t('save')}
              </Button>
            </div>
          </>
        )}
        {view.kind === 'edit' && (
          <>
            <Field
              type="text"
              label={t('kwList')}
              value={name}
              maxLength={80}
              disabled={pending}
              change={setName}
            />
            {view.list.mode === 'smart' && (
              <RuleBuilder value={rules} change={setRules} disabled={pending} />
            )}
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => setView({ kind: 'overview' })}>
                {t('back')}
              </Button>
              <Button
                variant="primary"
                disabled={pending || !valid}
                onClick={() => submitEdit(view.list)}
              >
                {t('save')}
              </Button>
            </div>
          </>
        )}
        {view.kind === 'delete' && (
          <>
            <p>{t('klListDeleteConfirm', { name: view.list.name })}</p>
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => setView({ kind: 'overview' })}>
                {t('cancel')}
              </Button>
              <Button variant="primary" disabled={pending} onClick={() => submitDelete(view.list)}>
                {t('klListDelete')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}
