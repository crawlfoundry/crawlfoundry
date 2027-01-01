import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { StatementArea } from '@crawlfoundry/contracts/website-knowledge'
import { Button, Icon, Loading, Segments, Select, type SymbolName } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import {
  areas,
  countOf,
  keyOf,
  perPage,
  useListing,
  type Board,
  type State,
} from './knowledge-brief-api.ts'
import {
  mayChange,
  mayConfirm,
  mostOf,
  StatementForm,
  StatementRow,
  type Hands,
} from './knowledge-brief-parts.tsx'
import {
  areaView,
  isLong,
  marked,
  pageLink,
  type Mark,
  type Row,
  confirmedCount,
  expired,
  editLabel,
  originOf,
} from './knowledge-brief-view.ts'

// Details stand to the right of the smaller list, in the same frame. On a phone they take its place.
export function Side({
  icon,
  title,
  tools,
  back,
  close,
  focus = true,
  className = '',
  children,
}: {
  icon: SymbolName
  title: string
  tools?: ReactNode
  // One level up inside the pane, such as from a statement to the list it was chosen from.
  back?: (() => void) | undefined
  close: () => void
  // Off where the pane puts the focus on its first button itself.
  focus?: boolean
  className?: string
  children: ReactNode
}) {
  const { t } = usePage()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focus) heading.current?.focus({ preventScroll: true })
  }, [title, focus])
  return (
    <section
      className={('kx-side ' + className).trim()}
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) close()
      }}
    >
      <header className="kx-h">
        <Button
          variant="ghost"
          icon="left"
          className={'icon-only kx-back' + (back ? ' inner' : '')}
          title={t('back')}
          aria-label={t('back')}
          onClick={back ?? close}
        />
        <Icon name={icon} />
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <span className="kx-tools">
          {tools}
          <Button
            variant="ghost"
            icon="close"
            className="icon-only kx-close"
            title={t('close')}
            aria-label={t('close')}
            onClick={close}
          />
        </span>
      </header>
      {children}
    </section>
  )
}

export function StatementSide({
  row,
  hands,
  walk,
  later,
  back,
  close,
}: {
  row: Row
  hands: Hands
  // One open statement after the other: how many still wait, this one included.
  walk?: number | undefined
  later?: (() => void) | undefined
  back?: (() => void) | undefined
  close: () => void
}) {
  const { t, locale, site, go } = usePage()
  const said = useId()
  const first = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (walk) first.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [])
  const [editing, edit] = useState<Row>()
  const { name, icon } = areaView[row.area]
  const link = pageLink(row.page, site)
  const locked = hands.waits(row)
  const change = mayChange(row, hands)
  const proposed = row.state === 'proposed'
  const day = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
  // A confirmed one is a note, with a title, dates and tags on its own page.
  const note =
    !row.field && !proposed ? () => go('/wissen', { site: site.workspaceId, entry: row.id }) : undefined
  return (
    <Side
      icon={icon}
      title={t(name)}
      back={back}
      close={close}
      focus={!walk}
      tools={
        walk && (
          <>
            <span className="kx-n">{t('kxAreaOpen', { count: walk })}</span>
            {later && (
              <Button
                variant="ghost"
                icon="right"
                className="icon-only"
                title={t('kxLater')}
                aria-label={t('kxLater')}
                onClick={later}
              />
            )}
          </>
        )
      }
    >
      <div className="kx-one">
        {row.title && <strong>{row.title}</strong>}
        {editing ? (
          <StatementForm
            label={t('kxEditText')}
            text={editing.text}
            most={mostOf(editing)}
            busy={hands.saving}
            cancel={() => edit(undefined)}
            save={(text) => hands.write(editing, text, () => edit(undefined))}
          />
        ) : (
          <div className="big" id={said}>
            {row.previous && <del>{row.previous.text}</del>}
            <p>{row.text}</p>
            {expired(row) && <small>{t('kxExpiredEntry')}</small>}
          </div>
        )}
        {row.quote ? (
          <blockquote className="kx-quote" data-bad={row.evidenceMissing === 'outdated' || undefined}>
            <mark>{row.quote}</mark>
          </blockquote>
        ) : (
          row.origin === 'analysis' && <p className="sub">{t('kxNoQuote')}</p>
        )}
        {row.evidenceMissing === 'outdated' && (
          <p className="kx-warn">
            <Icon name="warning" />
            {t('kxOutdated')}
          </p>
        )}
        <dl className="kx-facts">
          {row.page && (
            <div>
              <dt>{t('kxPage')}</dt>
              <dd>
                {link ? (
                  <a href={link} target="_blank" rel="noreferrer" title={t('kxOpenPage')}>
                    <bdi>{row.page}</bdi>
                    <Icon name="external" />
                  </a>
                ) : (
                  <bdi>{row.page}</bdi>
                )}
              </dd>
            </div>
          )}
          <div>
            <dt>{t('kxFrom')}</dt>
            <dd>
              {t(originOf(row))}
              {row.edit && ' · ' + t(editLabel(row))}
            </dd>
          </div>
          <div>
            <dt>{t(row.readAt ? 'kxRead' : 'kxUpdated')}</dt>
            <dd>{day(row.readAt ?? row.updatedAt)}</dd>
          </div>
          {!row.field && (
            <div>
              <dt>{t('kxArea')}</dt>
              <dd>
                {hands.canEdit && row.state !== 'rejected' && !row.previous ? (
                  <Select<StatementArea>
                    label={t('kxArea')}
                    value={row.area}
                    disabled={locked}
                    options={areas.map((area) => ({ value: area, label: t(areaView[area].name) }))}
                    change={(area) => area !== row.area && hands.move(row, area)}
                  />
                ) : (
                  t(name)
                )}
              </dd>
            </div>
          )}
        </dl>
        {isLong(row) && change && <p className="sub">{t('kxLong')}</p>}
        {hands.canEdit && row.field && !hands.canManage && <p className="sub">{t('kxManagers')}</p>}
        {hands.canEdit && !editing && (
          <div className="actions kx-do" ref={first}>
            {proposed && (
              <>
                <Button
                  variant="primary"
                  icon="done"
                  disabled={locked || !mayConfirm(row, hands)}
                  aria-describedby={said}
                  title={mayConfirm(row, hands) ? undefined : t('kxManagers')}
                  onClick={() => hands.confirm(row)}
                >
                  {t(row.previous ? 'kxTake' : 'kxYes')}
                </Button>
                <Button
                  icon="edit"
                  disabled={locked}
                  onClick={() => (isLong(row) ? hands.elsewhere(row) : edit(row))}
                >
                  {t('kxEdit')}
                </Button>
                <Button icon="close" disabled={locked} onClick={() => hands.reject(row)}>
                  {t(row.previous ? 'kxKeep' : 'kxNo')}
                </Button>
              </>
            )}
            {row.state === 'confirmed' && (
              <>
                {change && (
                  <Button
                    icon="edit"
                    disabled={locked}
                    onClick={() => (isLong(row) ? hands.elsewhere(row) : edit(row))}
                  >
                    {t('kxEdit')}
                  </Button>
                )}
                {!row.field && (
                  <Button icon="close" disabled={locked} onClick={() => hands.reject(row)}>
                    {t('kxNo')}
                  </Button>
                )}
              </>
            )}
            {row.state === 'rejected' && (
              <Button icon="refresh" disabled={locked} onClick={() => hands.reopen(row)}>
                {t('kxReopen')}
              </Button>
            )}
            {note && row.state === 'confirmed' && (
              <Button variant="ghost" icon="book" onClick={note}>
                {t('kxNotePage')}
              </Button>
            )}
          </div>
        )}
      </div>
    </Side>
  )
}

// All statements of one area, or of the whole website, by what was decided.
export function ListSide({
  area,
  state,
  page,
  show,
  board,
  marks,
  hands,
  open,
  close,
}: {
  area: StatementArea | undefined
  state: State
  page: number
  show: (state: State, page: number) => void
  board: Board
  marks: ReadonlyMap<string, Mark>
  hands: Hands
  open: (row: Row) => void
  close: () => void
}) {
  const { t } = usePage()
  const query = useListing(state, page, area)
  const states = [
    ['proposed', 'kxOpenShort'],
    ['confirmed', 'kxConfirmed'],
    ['rejected', 'kxRejected'],
  ] as const
  const total = countOf(board.counts, state, area)
  const rows = query.data && marked(query.data, marks).items.filter((row) => row.state === state)
  return (
    <Side
      icon={area ? areaView[area].icon : 'book'}
      title={area ? t(areaView[area].name) : t('kxStatements')}
      close={close}
    >
      <div className="kx-pick">
        <Segments<State>
          label={t('kxStatements')}
          value={state}
          options={states.map(([value, label]) => ({
            value,
            label: t('kxTab', {
              label: t(label),
              count:
                value === 'confirmed'
                  ? confirmedCount(board.counts, area)
                  : countOf(board.counts, value, area),
            }),
          }))}
          change={(next) => show(next, 1)}
        />
      </div>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !rows ? (
        <Loading label={t('loading')} />
      ) : (
        <>
          <ul className="kx-l">
            {rows.map((row) => (
              <StatementRow key={keyOf(row)} row={row} hands={hands} active={false} open={open} />
            ))}
            {!rows.length && (
              <li className="kx-none">
                <p className="sub">{t('kxNoneHere')}</p>
              </li>
            )}
          </ul>
          <Pages page={page} total={total} limit={perPage} change={(next) => show(state, next)} />
        </>
      )}
    </Side>
  )
}
