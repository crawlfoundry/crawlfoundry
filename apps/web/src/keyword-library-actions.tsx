import { useState } from 'react'
import { Button, Dialog, Field, Select, SelectionBar, type SelectionAction } from '@crawlfoundry/ui'
import {
  Description,
  KeywordStatus,
  ListName,
  TagName,
  bulkLimit,
  type BulkFilter,
  type KeywordRow,
  type ModifyKeywords,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { KeywordOrderButton, type OrderAccess } from './keyword-orders.tsx'
import { stageLabel } from './keyword-lists-rules.tsx'

type Change = ModifyKeywords['change']
type Form = 'status' | 'tag' | 'list' | 'topic' | 'delete'

// The selection bar of the keyword database: one row at the bottom with the
// count, "all matches", data purchase with its price dialog and the changes.
export function SelectionActions({
  rows,
  all,
  total,
  filter,
  list,
  manualLists,
  tags,
  topics,
  orders,
  selectAll,
  clear,
  done,
}: {
  rows: KeywordRow[]
  all: boolean
  total: number
  filter: BulkFilter
  list: string | undefined
  manualLists: string[]
  tags: string[]
  topics: string[]
  orders: OrderAccess
  selectAll: () => void
  clear: () => void
  done: (message: string) => void
}) {
  const { t, locale, client, site } = usePage()
  const prefs = useSiteOptions()
  const canManage = !!prefs.data?.canManage
  const command = useCommand('kw-selection')
  const [form, open] = useState<Form>()
  const [stage, setStage] = useState<KeywordStatus>('researched')
  const [tagAction, setTagAction] = useState<'tag' | 'untag'>('tag')
  const [tag, setTag] = useState('')
  const [target, setTarget] = useState('')
  const [topic, setTopic] = useState('')
  const n = (v: number) => v.toLocaleString(locale)
  const count = all ? total : rows.length
  const listed = list && manualLists.includes(list) ? list : undefined
  function apply(change: Change) {
    command.run(
      () =>
        client.bulkKeywords({
          selection: all ? { kind: 'filter', filter } : { kind: 'ids', ids: rows.map((r) => r.id) },
          change,
        }),
      (res) => {
        open(undefined)
        done(t(change.type === 'delete' ? 'klDeleted' : 'kwUpdated', { count: res.changed }))
      },
    )
  }
  const actions: SelectionAction[] = [
    {
      id: 'status',
      label: t('klBulkStage'),
      short: t('klStage'),
      icon: 'done',
      priority: 0,
      run: () => open('status'),
    },
    {
      id: 'tag',
      label: t('klBulkTag'),
      short: t('klTag'),
      icon: 'tag',
      priority: 1,
      run: () => open('tag'),
    },
    {
      id: 'list',
      label: t('klBulkList'),
      short: t('klLists'),
      icon: 'bookmark',
      priority: 2,
      run: () => open('list'),
    },
    ...(listed
      ? [
          {
            id: 'unlist',
            label: t('klBulkListRemove', { list: listed }),
            short: t('klRemove'),
            icon: 'close' as const,
            priority: 4,
            run: () => apply({ type: 'remove', list: listed }),
          },
        ]
      : []),
    {
      id: 'topic',
      label: t('klBulkTopic'),
      short: t('klTopic'),
      icon: 'folder',
      priority: 3,
      run: () => open('topic'),
    },
    ...(canManage
      ? [
          {
            id: 'delete',
            label: t('klBulkDelete'),
            short: t('klDelete'),
            icon: 'trash' as const,
            priority: 5,
            iconOnly: true,
            run: () => open('delete'),
          },
        ]
      : []),
  ]
  return (
    <>
      <SelectionBar
        label={t('klSelection')}
        count={t('klSelectedCount', { count: n(count) })}
        extra={
          <>
            {!all && total > rows.length && total <= bulkLimit && (
              <Button variant="link" onClick={selectAll}>
                {t('klSelectAll', { count: n(total) })}
              </Button>
            )}
            {!all && site.canStart && (
              <KeywordOrderButton
                status={orders}
                rows={rows}
                tracking={false}
                disabled={command.pending}
              />
            )}
          </>
        }
        measureExtra={
          <>
            {!all && total > rows.length && total <= bulkLimit && (
              <Button variant="link">{t('klSelectAll', { count: n(total) })}</Button>
            )}
            {!all && site.canStart && <Button icon="refresh">{t('koRequest')}</Button>}
          </>
        }
        actions={actions}
        close={clear}
        closeLabel={t('klSelectionClear')}
        moreLabel={t('klMore')}
      />
      {form && (
        <Dialog
          title={actions.find((a) => a.id === form)?.label ?? ''}
          closeLabel={t('close')}
          close={() => open(undefined)}
          dismissible
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              if (form === 'status') apply({ type: 'status', status: stage })
              if (form === 'tag' && TagName.safeParse(tag.trim()).success)
                apply(
                  tagAction === 'tag'
                    ? { type: 'tag', tag: tag.trim() }
                    : { type: 'untag', tag: tag.trim() },
                )
              if (form === 'list' && ListName.safeParse(target.trim()).success)
                apply({ type: 'add', list: target.trim() })
              if (form === 'topic') {
                const value = topic.trim()
                if (!value || Description.safeParse(value).success)
                  apply({ type: 'topic', topic: value || null })
              }
              if (form === 'delete') apply({ type: 'delete', confirmed: true })
            }}
          >
            <p className="sub">{t('klAppliesTo', { count: n(count) })}</p>
            {form === 'status' && (
              <Select
                label={t('klStage')}
                value={stage}
                options={KeywordStatus.options.map((s) => ({ value: s, label: t(stageLabel[s]) }))}
                change={setStage}
              />
            )}
            {form === 'tag' && (
              <>
                <Select
                  label={t('klTagAction')}
                  value={tagAction}
                  options={[
                    { value: 'tag', label: t('klTagAdd') },
                    { value: 'untag', label: t('klTagRemove') },
                  ]}
                  change={setTagAction}
                />
                <Choices label={t('klTagName')} value={tag} change={setTag} options={tags} max={40} />
              </>
            )}
            {form === 'list' && (
              <>
                <Choices
                  label={t('klListName')}
                  value={target}
                  change={setTarget}
                  options={manualLists}
                  max={80}
                />
                <p className="sub">{t('klListNewHint')}</p>
              </>
            )}
            {form === 'topic' && (
              <>
                <Choices
                  label={t('klTopic')}
                  value={topic}
                  change={setTopic}
                  options={topics}
                  max={120}
                />
                <p className="sub">{t('klEmptyClears')}</p>
              </>
            )}
            {form === 'delete' && <p>{t('klDeleteConfirm', { count: n(count) })}</p>}
            {command.problem}
            <div className="actions end">
              <Button onClick={() => open(undefined)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                type="submit"
                icon={form === 'delete' ? 'trash' : 'done'}
                disabled={command.pending}
              >
                {form === 'delete' ? t('klDelete') : t('klApply')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  )
}
// A text field with the known values as one-click choices.
function Choices({
  label,
  value,
  change,
  options,
  max,
}: {
  label: string
  value: string
  change: (v: string) => void
  options: string[]
  max: number
}) {
  return (
    <div className="stack">
      <Field type="text" label={label} value={value} maxLength={max} change={change} />
      {options.length > 0 && (
        <div className="kl-choices">
          {options.slice(0, 12).map((option) => (
            <Button
              key={option}
              variant="ghost"
              aria-pressed={value === option}
              onClick={() => change(option)}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
