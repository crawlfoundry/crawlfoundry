import { useState, type ReactNode } from 'react'
import { Button, Dialog, Field, Select, type SelectionAction } from '@crawlfoundry/ui'
import {
  Description,
  TagName,
  bulkLimit,
  type BulkFilter,
  type Filter,
  type KeywordId,
  type KeywordRow,
  type KeywordSelection,
  type Library,
  type ModifyKeywords,
  type Priority,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import type { OrderAccess } from './keyword-orders.tsx'
import { BatchOrder } from './keyword-orders-batch.tsx'
import { DataOrder } from './keyword-data-order.tsx'
import { PricedOrder } from './keyword-library-price.tsx'
import { useStages } from './keyword-library-stages.ts'
import { ExportKeywords } from './keyword-library-export.tsx'
import { useLibrary } from './keyword-library-query.ts'
import { lacksNational } from './keyword-library-state.ts'
import { townAction } from './keyword-library-town.tsx'
import type { LocalSource } from './local-volume-query.ts'
import { PriorityField, TargetPageField } from './keyword-planning.tsx'
import { readTargetPage } from './keyword-target-page.ts'
import { KeywordBar } from './keyword-window-bar.tsx'
import { useBinned } from './trash-api.ts'
import { useWatchKeywords } from './keyword-watch.tsx'

type Change = ModifyKeywords['change']
type Form = 'status' | 'tag' | 'topic' | 'priority' | 'targetPage' | 'delete'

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
  loadLocal,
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
  // Opens the purchase for one town. Left out for people who cannot buy.
  loadLocal: ((source: LocalSource) => void) | undefined
  selectAll: () => void
  clear: () => void
  // Without a message the change is announced elsewhere.
  done: (message?: string) => void
}) {
  const { t, locale, client, site } = usePage()
  const prefs = useSiteOptions()
  const canManage = !!prefs.data?.canManage
  const command = useCommand('kw-selection')
  const binned = useBinned()
  const [form, open] = useState<Form>()
  const n = (v: number) => v.toLocaleString(locale)
  const count = all ? Math.max(0, total - except.length) : rows.length
  const [exporting, setExporting] = useState(false)
  // All matches: the keywords without figures. Above 100 the server splits them into orders.
  const missing = useLibrary(
    { ...filter, focus: 'buyable', order: 'phrase', desc: false, page: 1, size: 100 },
    all && site.canStart && orders.allowed,
  )
  const unticked = new Set(except)
  const toEnrich = all
    ? (missing.data?.items ?? []).filter((row) => !unticked.has(row.id))
    : lacksNational(rows)
  const several = (all ? (missing.data?.total ?? 0) : toEnrich.length) > 100
  const watching = useWatchKeywords({ rows, all, except, filter, count, done })
  const listed = list && manualLists.includes(list) ? list : undefined
  function apply(change: Change) {
    command.run(
      () =>
        client.bulkKeywords({
          selection: all
            ? {
                kind: 'filter',
                filter,
                ...(change.type === 'delete' && { expectedCount: count }),
                ...(except.length ? { except } : {}),
              }
            : { kind: 'ids', ids: rows.map((r) => r.id) },
          change,
        }),
      (res) => {
        open(undefined)
        if (change.type !== 'delete') return done(t('kwUpdated', { count: res.changed }))
        const [only] = rows
        binned({
          kind: 'keywords.keyword',
          entries: res.trash ? [res.trash] : [],
          ...(only && res.changed === 1 && !all && { name: only.phrase }),
          count: res.changed,
        })
        done()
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
    ...townAction(t, loadLocal, { all, except, filter, rows, count }),
    {
      id: 'track',
      label: t('klBulkTrack'),
      short: t('kpTrack'),
      icon: 'target',
      priority: 3,
      run: () => apply({ type: 'track', enabled: true }),
    },
    ...watching.action,
    {
      id: 'export',
      label: t('klExportSelected'),
      short: t('klExport'),
      icon: 'download',
      priority: 4,
      run: () => setExporting(true),
    },
    {
      id: 'topic',
      label: t('klBulkTopic'),
      short: t('klTopic'),
      icon: 'folder',
      priority: 3,
      run: () => open('topic'),
    },
    {
      id: 'priority',
      label: t('klBulkPriority'),
      short: t('klPriority'),
      icon: 'sliders',
      priority: 5,
      run: () => open('priority'),
    },
    {
      id: 'targetPage',
      label: t('klBulkTargetPage'),
      short: t('klTargetPage'),
      icon: 'link',
      priority: 5,
      run: () => open('targetPage'),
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
  const selection: KeywordSelection = all
    ? {
        kind: 'filter',
        filter: { ...filter, focus: 'buyable' },
        ...(except.length ? { except } : {}),
      }
    : { kind: 'ids', ids: toEnrich.map((row) => row.id) }
  const canSelectAll = !all && total > rows.length && total <= bulkLimit
  function selectionLabel() {
    if (!all) return t('klSelectedCount', { count: n(count) })
    return except.length
      ? t('klAllSelectedExcept', { count: n(count), total: n(total) })
      : t('klAllSelected', { count: n(total) })
  }

  return (
    <>
      <KeywordBar
        addTo={(target) => target && apply({ type: 'add', list: target })}
        heading={t('kwAddHeading', { count })}
        short={t('klLists')}
        priority={2}
        disabled={command.pending}
        count={selectionLabel()}
        extra={
          <>
            {canSelectAll && (
              <Button variant="link" onClick={selectAll}>
                {t('klSelectAll', { count: n(total) })}
              </Button>
            )}
            {site.canStart && several && !orders.figures && (
              <BatchOrder status={orders} selection={selection} disabled={command.pending} done={done} />
            )}
            {several && orders.figures && (
              <DataOrder
                status={orders}
                request={{
                  selection,
                  source: orders.data?.enabled ? 'leading' : 'seranking',
                  fillGaps: orders.data?.enabled === true,
                  fresh: false,
                }}
                label={t('koRequest')}
                disabled={command.pending}
                done={done}
              />
            )}
            {site.canStart && !several && toEnrich.length > 0 && (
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
      />
      {!form && command.problem && <div className="kd-toast kw-toast">{command.problem}</div>}
      {watching.elements}
      {exporting && exportScope && (
        <ExportKeywords
          {...exportScope}
          picked={{ rows, all, except }}
          fromSelection
          close={() => setExporting(false)}
        />
      )}
      {form && (
        <Dialog
          title={actions.find((a) => a.id === form)?.label ?? ''}
          closeLabel={t('close')}
          close={() => open(undefined)}
          dismissible
        >
          <SelectionForm
            form={form}
            count={count}
            tags={tags}
            topics={topics}
            pending={command.pending}
            problem={command.problem}
            apply={apply}
            close={() => open(undefined)}
          />
        </Dialog>
      )}
    </>
  )
}
// The one value that a change of the selection needs.
function SelectionForm({
  form,
  count,
  tags,
  topics,
  pending,
  problem,
  apply,
  close,
}: {
  form: Form
  count: number
  tags: string[]
  topics: string[]
  pending: boolean
  problem: ReactNode
  apply: (change: Change) => void
  close: () => void
}) {
  const { t, locale, site } = usePage()
  const stages = useStages()
  const [picked, setStage] = useState<string>()
  const stage = picked ?? stages.list[1]?.key ?? 'backlog'
  const [tagAction, setTagAction] = useState<'tag' | 'untag'>('tag')
  const [tag, setTag] = useState('')
  const [topic, setTopic] = useState('')
  const [priority, setPriority] = useState<Priority | ''>('high')
  const [page, setPage] = useState('')
  const target = readTargetPage(page, site.domain)
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        if (form === 'status') apply({ type: 'status', status: stage })
        if (form === 'tag' && TagName.safeParse(tag.trim()).success)
          apply(
            tagAction === 'tag' ? { type: 'tag', tag: tag.trim() } : { type: 'untag', tag: tag.trim() },
          )
        if (form === 'topic') {
          const value = topic.trim()
          if (!value || Description.safeParse(value).success)
            apply({ type: 'topic', topic: value || null })
        }
        if (form === 'priority') apply({ type: 'priority', priority: priority || null })
        if (form === 'targetPage' && target !== undefined)
          apply({ type: 'targetPage', targetPage: target })
        if (form === 'delete') apply({ type: 'delete', confirmed: true })
      }}
    >
      <p className="sub">{t('klAppliesTo', { count })}</p>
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
      {form === 'topic' && (
        <>
          <Choices
            label={t('klTopic')}
            value={topic}
            change={setTopic}
            options={topics}
            max={64}
            optional
          />
          <p className="sub">{t('klEmptyClears')}</p>
        </>
      )}
      {form === 'priority' && <PriorityField value={priority} change={setPriority} />}
      {form === 'targetPage' && <TargetPageField value={page} change={setPage} />}
      {form === 'delete' && <p>{t('klDeleteConfirm', { count: count.toLocaleString(locale) })}</p>}
      {problem}
      <div className="actions end">
        <Button onClick={() => close()}>{t('cancel')}</Button>
        <Button
          variant="primary"
          type="submit"
          icon={form === 'delete' ? 'trash' : 'done'}
          disabled={pending || (form === 'targetPage' && target === undefined)}
        >
          {form === 'delete' ? t('klDelete') : t('klApply')}
        </Button>
      </div>
    </form>
  )
}
// A text field with the known values as one-click choices.
function Choices({
  label,
  value,
  change,
  options,
  max,
  optional = false,
}: {
  label: string
  value: string
  change: (v: string) => void
  options: string[]
  max: number
  optional?: boolean
}) {
  return (
    <div className="stack">
      <Field
        type="text"
        label={label}
        value={value}
        maxLength={max}
        optional={optional}
        change={change}
      />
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
