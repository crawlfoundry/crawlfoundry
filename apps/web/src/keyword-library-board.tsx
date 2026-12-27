import { useState, type DragEvent, type ReactNode } from 'react'
import { Button, Dialog, Field, Select, SourcedValue } from '@crawlfoundry/ui'
import {
  stageLimit,
  type Filter,
  type KeywordRow,
  type KeywordStatus,
  type KeywordTag,
  type LookColor,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useLibrary } from './keyword-library-query.ts'
import { useKeywordStages, useStages, type StageLook, type Stages } from './keyword-library-stages.ts'
import { Swatches } from './keyword-library-tags.tsx'
import { LocalSource, shortTown } from './local-volume-cells.tsx'
import { placeName } from './place-names.ts'
import { useSourceTips } from './supplier-value.tsx'

// Cards per page of a column. Every column pages on its own.
const cardLimit = 8

type Props = {
  filter: Filter
  tags: KeywordTag[]
  editable: boolean
  busy: boolean
  open: (row: KeywordRow) => void
  move: (row: KeywordRow, status: KeywordStatus) => void
}
// The board groups keywords by the website's own columns. Cards move by drag
// and drop or with the move buttons; columns are added at the end, edited in
// their head and reordered by dragging the head. Agents set the same status.
export function KeywordBoard(props: Props) {
  const { t, client } = usePage()
  const stages = useStages()
  const stored = useKeywordStages()
  const command = useCommand('kw-stages')
  const [target, setTarget] = useState<KeywordStatus>()
  const [dragged, drag] = useState<string>()
  const [editing, edit] = useState<StageLook | 'new'>()
  // Saves the whole list. moves hands keywords of removed columns to another.
  function save(
    next: { key?: string; name: string | null; color: LookColor }[],
    moves = [] as { from: string; to: string }[],
    after?: () => void,
  ) {
    command.run(
      () => client.saveKeywordStages({ stages: next, moves }),
      () => after?.(),
    )
  }
  const current = () =>
    (stored.data?.stages ?? []).map((s) => ({ key: s.key, name: s.name, color: s.color }))
  function reorder(from: string, to: string) {
    const list = current()
    const moved = list.find((s) => s.key === from)
    if (!moved || from === to) return
    const rest = list.filter((s) => s.key !== from)
    rest.splice(
      rest.findIndex((s) => s.key === to),
      0,
      moved,
    )
    save(rest)
  }
  const canEdit = props.editable && !!stored.data
  return (
    <>
      {command.problem}
      <div className="kb-board" role="list" aria-label={t('klBoard')}>
        {stages.list.map((stage, index) => (
          <Stage
            key={stage.key}
            stage={stage}
            stages={stages}
            index={index}
            {...props}
            target={target}
            setTarget={setTarget}
            head={
              canEdit
                ? {
                    edit: () => edit(stage),
                    start: () => drag(stage.key),
                    end: () => drag(undefined),
                    drop: () => dragged && reorder(dragged, stage.key),
                    dragging: !!dragged,
                  }
                : undefined
            }
          />
        ))}
        {canEdit && stages.list.length < stageLimit && (
          <div role="listitem" className="kb-add-slot">
            <Button
              variant="ghost"
              icon="plus"
              className="icon-only kb-add"
              aria-label={t('klStageAdd')}
              title={t('klStageAdd')}
              disabled={command.pending}
              onClick={() => edit('new')}
            />
          </div>
        )}
      </div>
      {editing && (
        <StageDialog
          stage={editing === 'new' ? undefined : editing}
          stages={stages}
          busy={command.pending}
          problem={command.problem}
          close={() => edit(undefined)}
          save={(name, color, moveTo) => {
            const list = current()
            if (editing === 'new') save([...list, { name, color }], [], () => edit(undefined))
            else if (moveTo)
              save(
                list.filter((s) => s.key !== editing.key),
                [{ from: editing.key, to: moveTo }],
                () => edit(undefined),
              )
            else
              save(
                list.map((s) => (s.key === editing.key ? { ...s, name, color } : s)),
                [],
                () => edit(undefined),
              )
          }}
          shift={(step) => {
            if (editing === 'new') return
            const list = current()
            const at = list.findIndex((s) => s.key === editing.key)
            const other = list[at + step]
            if (other) reorder(editing.key, other.key)
          }}
        />
      )}
    </>
  )
}

// Name, color, place and removal of one column, or a new column.
function StageDialog({
  stage,
  stages,
  busy,
  problem,
  close,
  save,
  shift,
}: {
  stage: StageLook | undefined
  stages: Stages
  busy: boolean
  problem: ReactNode
  close: () => void
  save: (name: string | null, color: LookColor, moveTo?: string) => void
  shift: (step: -1 | 1) => void
}) {
  const { t } = usePage()
  const [name, setName] = useState(stage?.label ?? '')
  const [color, setColor] = useState<LookColor>(stage?.tone ?? 'blue')
  const [removing, remove] = useState(false)
  const others = stages.list.filter((s) => s.key !== stage?.key)
  const [moveTo, setMoveTo] = useState(others[0]?.key ?? 'backlog')
  const index = stage ? stages.list.findIndex((s) => s.key === stage.key) : -1
  // An unchanged standard name stays localized.
  const value = stage && stage.name === null && name.trim() === stage.label ? null : name.trim()
  return (
    <Dialog
      title={stage ? t('klStageEdit', { name: stage.label }) : t('klStageAdd')}
      closeLabel={t('close')}
      close={close}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (removing && stage) save(null, color, moveTo)
          else if (name.trim()) save(value, color)
        }}
      >
        {problem}
        {removing && stage ? (
          <>
            <p>{t('klStageRemoveText', { name: stage.label, count: stage.count })}</p>
            <Select
              label={t('klStageMoveTo')}
              value={moveTo}
              options={others.map((s) => ({ value: s.key, label: s.label }))}
              change={setMoveTo}
            />
          </>
        ) : (
          <>
            <Field type="text" label={t('klStageName')} value={name} change={setName} maxLength={40} />
            <Swatches value={color} change={setColor} label={t('klColor')} />
            {stage && (
              <div className="actions">
                <Button icon="left" disabled={busy || index <= 0} onClick={() => shift(-1)}>
                  {t('klStageLeft')}
                </Button>
                <Button
                  icon="right"
                  disabled={busy || index >= stages.list.length - 1}
                  onClick={() => shift(1)}
                >
                  {t('klStageRight')}
                </Button>
              </div>
            )}
          </>
        )}
        <div className="actions end">
          {stage && !removing && stage.key !== 'backlog' && (
            <Button variant="ghost" icon="trash" className="kb-remove" onClick={() => remove(true)}>
              {t('klStageRemove')}
            </Button>
          )}
          <Button onClick={removing ? () => remove(false) : close}>{t('cancel')}</Button>
          <Button
            variant="primary"
            type="submit"
            icon={removing ? 'trash' : 'done'}
            disabled={busy || (!removing && !name.trim())}
          >
            {t(removing ? 'klStageRemoveConfirm' : stage ? 'klStageSave' : 'klStageAdd')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

type Head = {
  edit: () => void
  start: () => void
  end: () => void
  drop: () => void
  dragging: boolean
}
function Stage({
  stage,
  stages,
  index,
  head,
  filter,
  tags,
  editable,
  busy,
  open,
  move,
  target,
  setTarget,
}: Props & {
  stage: StageLook
  stages: Stages
  index: number
  head: Head | undefined
  target: KeywordStatus | undefined
  setTarget: (status: KeywordStatus | undefined) => void
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const status = stage.key
  const [page, setPage] = useState(1)
  const query = useLibrary({ ...filter, status, page, size: cardLimit })
  const rows = query.data?.items ?? []
  const total = query.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / cardLimit))
  const place = query.data?.local?.place
  const color = new Map(tags.map((g) => [g.name, g.color]))
  function drop(event: DragEvent) {
    event.preventDefault()
    setTarget(undefined)
    if (head?.dragging) {
      head.drop()
      return
    }
    const id = event.dataTransfer.getData('text/plain')
    const row = id ? cards.get(id) : undefined
    if (row && (row.status ?? 'backlog') !== status) move(row, status)
  }
  return (
    <section
      role="listitem"
      className={'kb-column' + (target === status ? ' over' : '')}
      aria-label={stage.label}
      onDragOver={
        editable
          ? (event) => {
              event.preventDefault()
              if (target !== status) setTarget(status)
            }
          : undefined
      }
      onDragLeave={() => setTarget(undefined)}
      onDrop={editable ? drop : undefined}
    >
      <header
        className={'kb-column-head' + (head ? ' movable' : '')}
        draggable={!!head}
        onDragStart={
          head
            ? (event) => {
                event.dataTransfer.setData('text/plain', 'stage:' + status)
                event.dataTransfer.effectAllowed = 'move'
                head.start()
              }
            : undefined
        }
        onDragEnd={head?.end}
        title={head ? t('klStageDrag') : undefined}
      >
        <i className={'kr-dot look-' + stage.tone} aria-hidden="true" />
        <h3>{stage.label}</h3>
        <span className="kr-count">{n(total)}</span>
        {head && (
          <Button
            variant="ghost"
            icon="edit"
            className="icon-only kb-edit"
            aria-label={t('klStageEdit', { name: stage.label })}
            title={t('klStageEdit', { name: stage.label })}
            onClick={head.edit}
          />
        )}
      </header>
      {query.isError ? (
        <p className="sub">{t('klBoardError')}</p>
      ) : rows.length === 0 ? (
        <p className="kb-column-empty sub">{query.isPending ? '…' : t('klBoardEmpty')}</p>
      ) : (
        <ul className="kb-cards">
          {rows.map((row) => (
            <li
              key={row.id}
              className="kb-card"
              draggable={editable && !busy}
              onDragStart={(event) => {
                cards.set(row.id, row)
                event.dataTransfer.setData('text/plain', row.id)
                event.dataTransfer.effectAllowed = 'move'
              }}
            >
              <span className="kb-top">
                {editable && (
                  <span className="kb-grip" aria-hidden="true">
                    ⋮⋮
                  </span>
                )}
                <Button
                  variant="ghost"
                  className="kb-phrase"
                  title={row.phrase}
                  onClick={() => open(row)}
                >
                  {row.phrase}
                </Button>
              </span>
              <Facts row={row} color={color} town={place ? placeName(place, locale) : undefined} />
              {editable && (
                <span className="kb-move">
                  <Button
                    variant="ghost"
                    icon="left"
                    className="icon-only"
                    disabled={busy || index === 0}
                    aria-label={t('klMoveBack', { phrase: row.phrase })}
                    onClick={() => {
                      const previous = stages.list[index - 1]
                      if (previous) move(row, previous.key)
                    }}
                  />
                  <Button
                    variant="ghost"
                    icon="right"
                    className="icon-only"
                    disabled={busy || index === stages.list.length - 1}
                    aria-label={t('klMoveOn', { phrase: row.phrase })}
                    onClick={() => {
                      const next = stages.list[index + 1]
                      if (next) move(row, next.key)
                    }}
                  />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav className="kb-pages" aria-label={t('klColumnPages', { column: stage.label })}>
          <Button
            variant="ghost"
            icon="left"
            className="icon-only"
            aria-label={t('pagerPrevious')}
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          />
          <span className="sub">{t('klPageOf', { page: n(page), pages: n(pages) })}</span>
          <Button
            variant="ghost"
            icon="right"
            className="icon-only"
            aria-label={t('pagerNext')}
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
          />
        </nav>
      )}
    </section>
  )
}
// Rows being dragged, by id. Drag data only carries the id.
const cards = new Map<string, KeywordRow>()

// Volume, position and tag colours: only what is known, so a card stays one line.
function Facts({
  row,
  color,
  town,
}: {
  row: KeywordRow
  color: Map<string, string>
  town: string | undefined
}) {
  const { t, locale } = usePage()
  const { line } = useSourceTips()
  const volume = row.metrics?.value.volume
  // With a town its figure decides the order, so it stands first and both name their area.
  const local = row.local?.volume
  const country = new Intl.DisplayNames(locale, { type: 'region' }).of(row.market) ?? row.market
  const organic = row.position?.organic
  const tags = row.tags ?? []
  if (local == null && volume == null && organic == null && tags.length === 0)
    return <span className="kb-facts sub">{t('klNoFigures')}</span>
  return (
    <span className="kb-facts">
      {local != null && (
        <LocalSource
          title={town ? t('lvVolume', { place: town }) : t('klVolume')}
          value={local.toLocaleString(locale)}
          at={row.local?.observedAt}
        >
          {local.toLocaleString(locale)}
          <small> {town ? shortTown(town) : t('klVolumeShort')}</small>
        </LocalSource>
      )}
      {volume != null && (
        <SourcedValue
          tip={{
            title: row.local ? t('lvVolume', { place: country }) : t('klVolume'),
            rows: [line(row.metrics!, volume.toLocaleString(locale))],
          }}
        >
          {volume.toLocaleString(locale)}
          <small> {row.local ? country : t('klVolumeShort')}</small>
        </SourcedValue>
      )}
      {organic != null && (
        <span className="kb-pos" title={t('kwPosition')}>
          #{organic}
        </span>
      )}
      {tags.length > 0 && (
        <span className="kb-tags" title={tags.join(', ')}>
          {tags.slice(0, 4).map((tag) => (
            <i key={tag} className={'kr-dot look-' + (color.get(tag) ?? 'slate')} />
          ))}
        </span>
      )}
    </span>
  )
}
