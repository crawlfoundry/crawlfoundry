import { useState, type DragEvent } from 'react'
import { Button } from '@crawlfoundry/ui'
import {
  KeywordStatus,
  type Filter,
  type KeywordRow,
  type KeywordTag,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useLibrary } from './keyword-library-query.ts'
import { stageTone } from './keyword-library-rail.tsx'
import { stageLabel } from './keyword-lists-rules.tsx'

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
// The board groups keywords by status. Cards move by drag and drop or with the
// two move buttons; agents set the same status through the API.
export function KeywordBoard(props: Props) {
  const { t } = usePage()
  const [target, setTarget] = useState<KeywordStatus>()
  return (
    <div className="kb-board" role="list" aria-label={t('klBoard')}>
      {KeywordStatus.options.map((status) => (
        <Stage key={status} status={status} {...props} target={target} setTarget={setTarget} />
      ))}
    </div>
  )
}

function Stage({
  status,
  filter,
  tags,
  editable,
  busy,
  open,
  move,
  target,
  setTarget,
}: Props & {
  status: KeywordStatus
  target: KeywordStatus | undefined
  setTarget: (status: KeywordStatus | undefined) => void
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const [page, setPage] = useState(1)
  const query = useLibrary({ ...filter, status, page, size: cardLimit })
  const rows = query.data?.items ?? []
  const total = query.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / cardLimit))
  const index = KeywordStatus.options.indexOf(status)
  const color = new Map(tags.map((g) => [g.name, g.color]))
  function drop(event: DragEvent) {
    event.preventDefault()
    setTarget(undefined)
    const id = event.dataTransfer.getData('text/plain')
    const row = id ? cards.get(id) : undefined
    if (row && (row.status ?? 'backlog') !== status) move(row, status)
  }
  return (
    <section
      role="listitem"
      className={'kb-column' + (target === status ? ' over' : '')}
      aria-label={t(stageLabel[status])}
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
      <header className="kb-column-head">
        <i className={'kr-dot look-' + stageTone[status]} aria-hidden="true" />
        <h3>{t(stageLabel[status])}</h3>
        <span className="kr-count">{n(total)}</span>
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
              <Facts row={row} color={color} />
              {editable && (
                <span className="kb-move">
                  <Button
                    variant="ghost"
                    icon="left"
                    className="icon-only"
                    disabled={busy || index === 0}
                    aria-label={t('klMoveBack', { phrase: row.phrase })}
                    onClick={() => {
                      const previous = KeywordStatus.options[index - 1]
                      if (previous) move(row, previous)
                    }}
                  />
                  <Button
                    variant="ghost"
                    icon="right"
                    className="icon-only"
                    disabled={busy || index === KeywordStatus.options.length - 1}
                    aria-label={t('klMoveOn', { phrase: row.phrase })}
                    onClick={() => {
                      const next = KeywordStatus.options[index + 1]
                      if (next) move(row, next)
                    }}
                  />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav className="kb-pages" aria-label={t('klColumnPages', { column: t(stageLabel[status]) })}>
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
function Facts({ row, color }: { row: KeywordRow; color: Map<string, string> }) {
  const { t, locale } = usePage()
  const volume = row.metrics?.value.volume
  const organic = row.position?.organic
  const tags = row.tags ?? []
  if (volume == null && organic == null && tags.length === 0)
    return <span className="kb-facts sub">{t('klNoFigures')}</span>
  return (
    <span className="kb-facts">
      {volume != null && (
        <span title={t('klVolume')}>
          {volume.toLocaleString(locale)}
          <small> {t('klVolumeShort')}</small>
        </span>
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
