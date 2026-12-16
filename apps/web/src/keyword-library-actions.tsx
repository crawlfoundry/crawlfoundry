import { useState } from 'react'
import { Button, Dialog, Field, Select } from '@crawlfoundry/ui'
import {
  Description,
  KeywordId,
  ListName,
  Priority,
  importLimit,
  type BulkFilter,
  type ModifyKeywords,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { ExportKeywords } from './keyword-library-export.tsx'
import { KeywordOrderButton, type OrderAccess } from './keyword-orders.tsx'
import type { Entry } from './keyword-library-data.ts'
import { parseTargetPageInput } from './keyword-lists-rules.tsx'

type DialogKind =
  | 'listAdd'
  | 'listRemove'
  | 'topic'
  | 'targetPage'
  | 'priority'
  | 'erase'
  | null

type Props = {
  orders: OrderAccess
  rows: Entry[]
  list: string | undefined
  lists: string[]
  manualLists?: string[]
  topics?: string[]
  allMatching?: boolean
  totalMatching?: number
  canSelectAllMatching?: boolean
  onSelectAllMatching?: () => void
  filter?: BulkFilter
  tracking: boolean
  clear: () => void
  done: (message: string) => void
}
export function BulkActions(props: Props) {
  const { site } = usePage()
  return site.canStart && props.rows.every((r) => !!r.saved) ? (
    <EditableSelection {...props} />
  ) : (
    <Selection {...props} canManage={false} />
  )
}
function EditableSelection(props: Props) {
  const prefs = useSiteOptions()
  return <Selection {...props} canManage={!!prefs.data?.canManage} />
}
function Selection({
  orders,
  rows,
  tracking,
  list,
  lists,
  manualLists,
  topics = [],
  allMatching = false,
  totalMatching,
  canSelectAllMatching = false,
  onSelectAllMatching,
  filter,
  clear,
  done,
  canManage,
}: Props & { canManage: boolean }) {
  const { site, t, locale, client } = usePage()
  const { run, pending, problem, clear: clearProblem } = useCommand()
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [name, setName] = useState('')
  const [existing, setExisting] = useState('')
  const [topicText, setTopicText] = useState('')
  const [topicPick, setTopicPick] = useState('')
  const [targetPageText, setTargetPageText] = useState('')
  const [targetPageInvalid, setTargetPageInvalid] = useState(false)
  const [priorityVal, setPriorityVal] = useState<'' | Priority>('high')

  const editableLists = manualLists ?? lists
  const targetList = existing || name.trim()
  const availableAdd = editableLists.filter(
    (label) => allMatching || !rows.every((r) => r.lists.includes(label)),
  )
  const availableRemove = editableLists.filter(
    (label) => allMatching || rows.some((r) => r.lists.includes(label)),
  )
  const targets = rows.flatMap(({ saved }) => (saved ? [{ id: saved.id, version: saved.version }] : []))
  const canEdit = site.canStart && targets.length === rows.length && rows.length > 0
  const canDelete = canEdit && canManage
  const effectiveCount = allMatching && totalMatching !== undefined ? totalMatching : rows.length
  const stop = !allMatching && (tracking || rows.every((row) => row.saved?.tracked))
  const listIsManual = !!list && editableLists.includes(list)

  function openDialog(next: DialogKind) {
    clearProblem()
    setName('')
    setExisting(
      next === 'listRemove' ? (listIsManual ? list : (availableRemove[0] ?? '')) : '',
    )
    setTopicText('')
    setTopicPick('')
    setTargetPageText('')
    setTargetPageInvalid(false)
    setPriorityVal('high')
    setDialog(next)
  }

  function modify(change: ModifyKeywords['change']) {
    if (!canEdit || pending || (change.type === 'delete' && !canDelete)) return
    const msg = t(change.type === 'delete' ? 'kwRemoved' : 'kwUpdated')
    if (allMatching && filter) {
      run(
        () => client.bulkKeywords({ selection: { kind: 'filter', filter }, change }),
        () => {
          setDialog(null)
          done(msg)
        },
      )
      return
    }
    if (rows.length > importLimit) {
      run(
        () =>
          client.bulkKeywords({
            selection: { kind: 'ids', ids: rows.map((r) => KeywordId.parse(r.id)) },
            change,
          }),
        () => {
          setDialog(null)
          done(msg)
        },
      )
      return
    }
    run(
      () => client.modifyKeywords({ targets, change }),
      () => {
        setDialog(null)
        done(msg)
      },
    )
  }

  function submitTargetPage() {
    const parsed = parseTargetPageInput(targetPageText, site.domain)
    if (!parsed.ok || parsed.value === null) {
      setTargetPageInvalid(true)
      return
    }
    modify({ type: 'targetPage', targetPage: parsed.value })
  }

  const effectiveTopic = topicPick || topicText.trim()

  return (
    <>
      <div className="selection-bar feature-row split">
        <div className="feature-row">
          <strong>
            {allMatching && totalMatching !== undefined
              ? t('klSelectedAllMatching', { count: totalMatching.toLocaleString(locale) })
              : t('kwSelected', { count: rows.length })}
          </strong>
          {canEdit && canSelectAllMatching && !allMatching && onSelectAllMatching && totalMatching !== undefined && (
            <Button variant="ghost" disabled={pending} onClick={onSelectAllMatching}>
              {t('klSelectAllMatching', { count: totalMatching.toLocaleString(locale) })}
            </Button>
          )}
        </div>
        <div className="actions">
          {canEdit && (
            <>
              {!allMatching && rows.length <= 100 && (
                <KeywordOrderButton
                  status={orders}
                  rows={rows.flatMap((row) => (row.saved ? [row.saved] : []))}
                  tracking={tracking}
                  disabled={pending || !!dialog}
                />
              )}
              <Button disabled={pending} icon="bookmark" onClick={() => openDialog('listAdd')}>
                {t('kwAddList')}
              </Button>
              {listIsManual ? (
                <Button disabled={pending} onClick={() => modify({ type: 'remove', list })}>
                  {t('kwRemoveList')}
                </Button>
              ) : (
                availableRemove.length > 0 && (
                  <Button disabled={pending} onClick={() => openDialog('listRemove')}>
                    {t('klBulkListRemove')}
                  </Button>
                )
              )}
              <Button disabled={pending} onClick={() => openDialog('topic')}>
                {t('klBulkTopic')}
              </Button>
              <Button disabled={pending} onClick={() => openDialog('targetPage')}>
                {t('klBulkTargetPage')}
              </Button>
              <Button disabled={pending} onClick={() => openDialog('priority')}>
                {t('klBulkPriority')}
              </Button>
              <Button
                disabled={pending}
                icon="trend"
                onClick={() => modify({ type: 'track', enabled: !stop })}
              >
                {t(stop ? 'kwStop' : 'kwStartTracking')}
              </Button>
              {canDelete && (
                <Button disabled={pending} icon="trash" onClick={() => openDialog('erase')}>
                  {t('kwRemove')}
                </Button>
              )}
            </>
          )}
          {!allMatching && <ExportKeywords rows={rows} tracking={tracking} selection />}
          <Button
            icon="close"
            variant="ghost"
            aria-label={t('kwClear')}
            disabled={pending}
            onClick={clear}
          />
        </div>
      </div>
      {dialog && canEdit ? (
        <Dialog
          title={t(
            dialog === 'listAdd'
              ? 'kwAddList'
              : dialog === 'listRemove'
                ? 'klBulkListRemove'
                : dialog === 'topic'
                  ? 'klBulkTopic'
                  : dialog === 'targetPage'
                    ? 'klBulkTargetPage'
                    : dialog === 'priority'
                      ? 'klBulkPriority'
                      : 'kwRemove',
          )}
          closeLabel={t('close')}
          close={() => setDialog(null)}
        >
          <div className="stack">
            {dialog === 'listAdd' && (
              <>
                {!!availableAdd.length && (
                  <Select
                    label={t('kwLists')}
                    options={[
                      { value: '', label: t('klCreateList') },
                      ...availableAdd.map((value) => ({ value, label: value })),
                    ]}
                    value={existing}
                    change={setExisting}
                  />
                )}
                {!existing && (
                  <Field
                    type="text"
                    label={t('kwList')}
                    value={name}
                    change={setName}
                    maxLength={80}
                  />
                )}
              </>
            )}
            {dialog === 'listRemove' && (
              <Select
                label={t('kwList')}
                options={availableRemove.map((value) => ({ value, label: value }))}
                value={existing}
                change={setExisting}
              />
            )}
            {dialog === 'topic' && (
              <>
                {!!topics.length && (
                  <Select
                    label={t('kwTopics')}
                    options={[
                      { value: '', label: t('klAllTopics') },
                      ...topics.map((value) => ({ value, label: value })),
                    ]}
                    value={topicPick}
                    change={setTopicPick}
                  />
                )}
                {!topicPick && (
                  <Field
                    type="text"
                    label={t('kwTopic')}
                    value={topicText}
                    change={setTopicText}
                    maxLength={64}
                  />
                )}
              </>
            )}
            {dialog === 'targetPage' && (
              <>
                <Field
                  type="text"
                  label={t('klTargetPage')}
                  value={targetPageText}
                  change={(value) => {
                    setTargetPageText(value)
                    setTargetPageInvalid(false)
                  }}
                  maxLength={1024}
                />
                {targetPageInvalid && (
                  <span className="feature-error">{t('klInvalidTargetPage')}</span>
                )}
              </>
            )}
            {dialog === 'priority' && (
              <Select
                label={t('klPriority')}
                value={priorityVal}
                options={[
                  { value: 'high', label: t('klPriorityHigh') },
                  { value: 'medium', label: t('klPriorityMedium') },
                  { value: 'low', label: t('klPriorityLow') },
                  { value: '', label: t('klPriorityNone') },
                ]}
                change={(v) => setPriorityVal(v === '' ? '' : Priority.parse(v))}
              />
            )}
            {dialog === 'erase' && (
              <p>{t('kwRemoveWarning', { count: effectiveCount, domain: site.domain })}</p>
            )}
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => setDialog(null)}>
                {t('cancel')}
              </Button>
              {dialog === 'topic' && (
                <Button disabled={pending} onClick={() => modify({ type: 'topic', topic: null })}>
                  {t('klBulkTopicClear')}
                </Button>
              )}
              {dialog === 'targetPage' && (
                <Button
                  disabled={pending}
                  onClick={() => modify({ type: 'targetPage', targetPage: null })}
                >
                  {t('klBulkTargetPageClear')}
                </Button>
              )}
              {dialog === 'listAdd' && (
                <Button
                  variant="primary"
                  disabled={pending || !ListName.safeParse(targetList).success}
                  onClick={() => modify({ type: 'add', list: ListName.parse(targetList) })}
                >
                  {t('save')}
                </Button>
              )}
              {dialog === 'listRemove' && (
                <Button
                  variant="primary"
                  disabled={pending || !ListName.safeParse(existing).success}
                  onClick={() => modify({ type: 'remove', list: ListName.parse(existing) })}
                >
                  {t('klBulkListRemove')}
                </Button>
              )}
              {dialog === 'topic' && (
                <Button
                  variant="primary"
                  disabled={pending || !Description.safeParse(effectiveTopic).success}
                  onClick={() => modify({ type: 'topic', topic: Description.parse(effectiveTopic) })}
                >
                  {t('save')}
                </Button>
              )}
              {dialog === 'targetPage' && (
                <Button variant="primary" disabled={pending} onClick={submitTargetPage}>
                  {t('save')}
                </Button>
              )}
              {dialog === 'priority' && (
                <Button
                  variant="primary"
                  disabled={pending}
                  onClick={() => modify({ type: 'priority', priority: priorityVal || null })}
                >
                  {t('save')}
                </Button>
              )}
              {dialog === 'erase' && (
                <Button
                  variant="primary"
                  disabled={pending || !canDelete}
                  onClick={() => modify({ type: 'delete', confirmed: true })}
                >
                  {t('kwRemove')}
                </Button>
              )}
            </div>
          </div>
        </Dialog>
      ) : (
        problem
      )}
    </>
  )
}
