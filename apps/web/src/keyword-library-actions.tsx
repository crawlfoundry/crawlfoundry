import { useState } from 'react'
import { Button, Dialog, Field, Select, SelectionBar, type SelectionAction } from '@crawlfoundry/ui'
import {
  Description,
  ListName,
  TagName,
  bulkLimit,
  type BulkFilter,
  type Filter,
  type KeywordId,
  type KeywordRow,
  type Library,
  type ModifyKeywords,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import type { OrderAccess } from './keyword-orders.tsx'
import { PricedOrder } from './keyword-library-price.tsx'
import { useStages } from './keyword-library-stages.ts'
import { ExportKeywords } from './keyword-library-export.tsx'
import { toEntry } from './keyword-library-data.ts'
import { useLibrary } from './keyword-library-query.ts'

type Change = ModifyKeywords['change']
type Form = 'status' | 'tag' | 'list' | 'topic' | 'delete'

// The selection bar of the keyword database: one row at the bottom with the
// count, "all matches", data purchase with its price and the changes. With
// "all" every change goes to the server as the filter minus unticked keywords.
export function SelectionActions({
  rows,
  all,
  except,
  total,
  exportScope,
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
  except: KeywordId[]
  total: number
  exportScope: { data: Library; filter: Filter } | undefined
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
  const stages = useStages()
  const [picked, setStage] = useState<string>()
  const stage = picked ?? stages.list[1]?.key ?? 'backlog'
  const [tagAction, setTagAction] = useState<'tag' | 'untag'>('tag')
  const [tag, setTag] = useState('')
  const [target, setTarget] = useState('')
  const [topic, setTopic] = useState('')
  const n = (v: number) => v.toLocaleString(locale)
  const count = all ? Math.max(0, total - except.length) : rows.length
  const [exporting, setExporting] = useState(0)
  // All matches: the keywords without figures, at most one order of 100.
  const missing = useLibrary(
    { ...filter, focus: 'missing', order: 'phrase', desc: false, page: 1, size: 100 },
    all && site.canStart && orders.allowed,
  )
  const unticked = new Set(except)
  const toEnrich = all
    ? (missing.data?.items ?? []).filter((row) => !unticked.has(row.id))
    : rows.filter((row) => !row.metrics)
  const enrichable = all ? (missing.data?.total ?? 0) - except.length <= 100 : true
  const listed = list && manualLists.includes(list) ? list : undefined
  function apply(change: Change) {
    command.run(
      () =>
        client.bulkKeywords({
          selection: all
            ? { kind: 'filter', filter, ...(except.length ? { except } : {}) }
            : { kind: 'ids', ids: rows.map((r) => r.id) },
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
      id: 'track',
      label: t('klBulkTrack'),
      short: t('kpTrack'),
      icon: 'target',
      priority: 3,
      run: () => apply({ type: 'track', enabled: true }),
    },
    {
      id: 'export',
      label: t('klExportSelected'),
      short: t('klExport'),
      icon: 'download',
      priority: 4,
      run: () => setExporting((n) => n + 1),
    },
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
  const canSelectAll = !all && total > rows.length && total <= bulkLimit
  function selectionLabel() {
    if (!all) return t('klSelectedCount', { count: n(count) })
    return except.length
      ? t('klAllSelectedExcept', { count: n(count), total: n(total) })
      : t('klAllSelected', { count: n(total) })
  }

  return (
    <>
      <SelectionBar
        label={t('klSelection')}
        count={selectionLabel()}
        extra={
          <>
            {canSelectAll && (
              <Button variant="link" onClick={selectAll}>
                {t('klSelectAll', { count: n(total) })}
              </Button>
            )}
            {site.canStart && enrichable && toEnrich.length > 0 && (
              <PricedOrder status={orders} rows={toEnrich} disabled={command.pending} />
            )}
          </>
        }
        measureExtra={
          <>
            {canSelectAll && <Button variant="link">{t('klSelectAll', { count: n(total) })}</Button>}
            {site.canStart && (
              <span className="kl-priced">
                <Button icon="refresh">{t('koRequest')}</Button>
                <span className="kl-price">{t('klPriceAbout', { price: '0,00 €' })}</span>
              </span>
            )}
          </>
        }
        actions={actions}
        close={clear}
        closeLabel={t('klSelectionClear')}
        moreLabel={t('klMore')}
      />
      {exporting > 0 && (
        <ExportKeywords
          key={exporting}
          rows={all ? [] : rows.map(toEntry)}
          tracking={false}
          selection
          scope={all ? exportScope : undefined}
          auto={{ except: unticked, close: () => setExporting(0) }}
        />
      )}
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
              <Select label={t('klStage')} value={stage} options={stages.options} change={setStage} />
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
