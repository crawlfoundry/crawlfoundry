import './knowledge-brief.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AddStatement, type StatementArea } from '@crawlfoundry/contracts/website-knowledge'
import { Button, Icon, Panel, Tap, TextArea } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { countOf, keyOf, shownRows, type Board, type State } from './knowledge-brief-api.ts'
import {
  areaView,
  inlineLimit,
  isLong,
  pageLink,
  profileLimits,
  replaced,
  rowsOf,
  type Row,
  expired,
  type Suggested,
  editLabel,
  originOf,
} from './knowledge-brief-view.ts'

export type Told = { text: string; undo?: () => void; bad?: boolean }
export function Toast({ told, close }: { told: Told; close: () => void }) {
  const { t } = usePage()
  const end = useRef(close)
  end.current = close
  useEffect(() => {
    const timer = setTimeout(() => end.current(), 12000)
    return () => clearTimeout(timer)
  }, [told])
  return (
    <div className="kd-toasts" role="status">
      <div className="kd-toast">
        <Icon name={told.bad ? 'error' : 'done'} />
        <span>{told.text}</span>
        {told.undo && (
          <Button
            variant="link"
            onClick={() => {
              told.undo?.()
              close()
            }}
          >
            {t('kwUndo')}
          </Button>
        )}
        <Button variant="ghost" icon="close" aria-label={t('close')} onClick={close} />
      </div>
    </div>
  )
}

const allowed = (text: string, most: number) =>
  text.length <= most && AddStatement.shape.text.safeParse(text).success

// Writing in place: a new statement at the end of its area, or a new text for an old one.
export function StatementForm({
  label,
  hint,
  text: first = '',
  most = inlineLimit,
  busy = false,
  main = false,
  save,
  cancel,
}: {
  label: string
  hint?: string
  text?: string
  most?: number
  busy?: boolean
  // The only way on in a window. In the page it stands beside other actions.
  main?: boolean
  save: (text: string) => void
  cancel: () => void
}) {
  const { t } = usePage()
  const [text, write] = useState(first)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    const field = form.current?.querySelector('textarea')
    field?.focus()
    field?.setSelectionRange(field.value.length, field.value.length)
  }, [])
  const ready = !busy && allowed(text.trim(), most) && text.trim() !== first.trim()
  return (
    <form
      ref={form}
      className="kx-edit"
      onSubmit={(event) => {
        event.preventDefault()
        if (ready) save(text.trim())
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          cancel()
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && ready) save(text.trim())
      }}
    >
      <TextArea
        label={label}
        hiddenLabel
        {...(hint && { placeholder: hint })}
        value={text}
        rows={2}
        maxLength={most}
        disabled={busy}
        change={write}
      />
      <div className="actions end">
        <Button variant="ghost" disabled={busy} onClick={cancel}>
          {t('cancel')}
        </Button>
        <Button
          type="submit"
          variant={main ? 'primary' : 'plain'}
          icon={busy ? 'loading' : undefined}
          disabled={!ready}
        >
          {t('save')}
        </Button>
      </div>
    </form>
  )
}

// What a person can do with statements. Everything else follows from the row itself.
export type Hands = {
  canEdit: boolean
  canManage: boolean
  // The entry waits for the server, so a second change would hit an old version.
  waits: (row: Row) => boolean
  confirm: (row: Row, text?: string) => void
  reject: (row: Row) => void
  reopen: (row: Row) => void
  saving: boolean
  write: (row: Row, text: string, saved: () => void) => void
  move: (row: Row, area: StatementArea) => void
  // A long text or a long field of the company profile is edited where it has room.
  elsewhere: (row: Row) => void
}
// The company profile belongs to those who manage the website, also when a new statement replaces it.
export const mayChange = (row: Row, { canEdit, canManage }: Hands) =>
  canEdit && (canManage || !row.field)
export const mayConfirm = (row: Row, { canEdit, canManage }: Hands) =>
  canEdit && (canManage || !row.previous?.field)
export const mostOf = (row: Row) =>
  row.field ? Math.min(profileLimits[row.field], inlineLimit) : inlineLimit

export function useSource() {
  const { t, site } = usePage()
  return (row: Row) => {
    if (row.evidenceMissing === 'outdated') return t('kxOutdated')
    if (row.page && row.quote)
      return t('kxFound', {
        page: pageLink(row.page, site)
          ? site.domain + row.page.replace(/^https?:\/\/[^/]+/, '')
          : row.page,
        quote: row.quote,
      })
    return row.page ?? t(originOf(row))
  }
}

export function StatementRow({
  row,
  hands,
  active,
  open,
}: {
  row: Row
  hands: Hands
  active: boolean
  open: (row: Row) => void
}) {
  const { t } = usePage()
  const source = useSource()
  const [editing, edit] = useState<Row>()
  const { previous } = row
  const named = (label: string) => label + ': ' + (row.title ?? row.text).slice(0, 80)
  const locked = hands.waits(row)
  const tone = row.state === 'proposed' ? (previous ? 'kx-changed' : 'kx-new') : ''
  if (editing)
    return (
      <li className={tone}>
        <StatementForm
          label={t('kxEditText')}
          text={editing.text}
          most={mostOf(editing)}
          busy={hands.saving}
          cancel={() => edit(undefined)}
          save={(text) => hands.write(editing, text, () => edit(undefined))}
        />
      </li>
    )
  return (
    <li className={tone} data-active={active || undefined} data-row={keyOf(row)}>
      <Tap className="kx-text" aria-expanded={active} onClick={() => open(row)}>
        {row.title && <strong>{row.title}</strong>}
        {previous && <del>{previous.text}</del>}
        <span>{row.text}</span>
        {row.edit && <small>{t(editLabel(row))}</small>}
        {expired(row) && <small>{t('kxExpiredEntry')}</small>}
      </Tap>
      <span className="kx-act">
        <span
          className="kx-src"
          data-bad={row.evidenceMissing === 'outdated' || undefined}
          title={source(row)}
        >
          <Icon name={row.evidenceMissing === 'outdated' ? 'warning' : row.page ? 'link' : 'user'} />
        </span>
        {row.state === 'rejected' && hands.canEdit && (
          <Button
            variant="ghost"
            icon="refresh"
            className="icon-only"
            title={t('kxReopen')}
            aria-label={named(t('kxReopen'))}
            disabled={locked}
            onClick={() => hands.reopen(row)}
          />
        )}
        {row.state !== 'rejected' && mayChange(row, hands) && (
          <Button
            variant="ghost"
            icon="edit"
            className="icon-only"
            title={t('kxEdit')}
            aria-label={named(t('kxEdit'))}
            disabled={locked}
            onClick={() => (isLong(row) ? hands.elsewhere(row) : edit(row))}
          />
        )}
        {row.state === 'proposed' && hands.canEdit && (
          <>
            <Button
              variant="ghost"
              icon="close"
              className="icon-only"
              title={t(previous ? 'kxKeepHint' : 'kxNo')}
              aria-label={named(t(previous ? 'kxKeepHint' : 'kxNo'))}
              disabled={locked}
              onClick={() => hands.reject(row)}
            />
            <Button
              variant="ghost"
              icon="done"
              className="icon-only yes"
              title={t(!mayConfirm(row, hands) ? 'kxManagers' : previous ? 'kxTakeHint' : 'kxYes')}
              aria-label={named(t(previous ? 'kxTakeHint' : 'kxYes'))}
              disabled={locked || !mayConfirm(row, hands)}
              onClick={() => hands.confirm(row)}
            />
          </>
        )}
      </span>
    </li>
  )
}

export function AreaPanel({
  area,
  board,
  suggested,
  hands,
  active,
  adding,
  add,
  save,
  busy,
  open,
  propose,
  list,
  confirmAll,
}: {
  area: StatementArea
  board: Board
  // What the agents would change in this area.
  suggested: Suggested | undefined
  hands: Hands
  active: string | undefined
  adding: boolean
  add: (open: boolean) => void
  save: (area: StatementArea, text: string) => void
  busy: boolean
  open: (row: Row) => void
  propose: () => void
  list: (state: State) => void
  confirmAll: ((area: StatementArea) => void) | undefined
}) {
  const { t } = usePage()
  const { name, hint, icon } = areaView[area]
  const rows = rowsOf(board.items, area)
  const proposed = countOf(board.counts, 'proposed', area)
  const total = proposed + countOf(board.counts, 'confirmed', area) - replaced(board.items, area).length
  const waiting = proposed + (suggested ? 1 : 0)
  // The old text of a proposal of the agents stands in its row already.
  const shown = rows.filter((row) => !(suggested?.before && row.field === area)).slice(0, shownRows)
  return (
    <Panel className="kx-area">
      <header className="kx-h">
        <Icon name={icon} />
        <h2>{t(name)}</h2>
        {waiting > 0 && <span className="kx-n">{t('kxAreaOpen', { count: waiting })}</span>}
        <span className="kx-tools">
          {confirmAll && proposed > 1 && (
            <Button
              variant="ghost"
              icon="done"
              className="icon-only"
              title={t('kxConfirmArea', { area: t(name) })}
              aria-label={t('kxConfirmArea', { area: t(name) })}
              onClick={() => confirmAll(area)}
            />
          )}
          {hands.canEdit && (
            <Button
              variant="ghost"
              icon="plus"
              className="icon-only"
              title={t('kxAddTo', { area: t(name) })}
              aria-label={t('kxAddTo', { area: t(name) })}
              aria-expanded={adding}
              onClick={() => add(!adding)}
            />
          )}
        </span>
      </header>
      <ul className="kx-l">
        {suggested && <SuggestedRow item={suggested} active={active === 'proposal'} open={propose} />}
        {shown.map((row) => (
          <StatementRow
            key={keyOf(row)}
            row={row}
            hands={hands}
            active={active === keyOf(row)}
            open={open}
          />
        ))}
        {adding && (
          <li>
            <StatementForm
              label={t('kxNoteText')}
              hint={t(hint)}
              busy={busy}
              cancel={() => add(false)}
              save={(text) => save(area, text)}
            />
          </li>
        )}
        {!shown.length && !suggested && !adding && (
          <li className="kx-none">
            <p className="sub">{t('kxNone')}</p>
          </li>
        )}
      </ul>
      {total > shownRows && (
        <Button
          variant="link"
          className="kx-all"
          onClick={() => list(proposed ? 'proposed' : 'confirmed')}
        >
          {t('kxShowAll', { count: total })}
        </Button>
      )}
    </Panel>
  )
}

// A change the agents would like. It is decided as a whole, so its row leads to all of it.
export function SuggestedRow({
  item,
  active,
  open,
  label,
}: {
  item: Suggested
  active: boolean
  open: () => void
  label?: ReactNode
}) {
  const { t } = usePage()
  return (
    <li
      className={item.before ? 'kx-changed' : 'kx-new'}
      data-active={active || undefined}
      data-row={'proposal-' + item.id}
    >
      <Tap className="kx-text" aria-expanded={active} onClick={open}>
        {label && <strong>{label}</strong>}
        {item.before && <del>{item.before}</del>}
        <span>{item.text || item.question}</span>
      </Tap>
      <span className="kx-act">
        <Button
          variant="ghost"
          icon="bot"
          className="icon-only"
          title={t('fpView')}
          aria-label={t('fpView')}
          onClick={open}
        />
      </span>
    </li>
  )
}
