import type { ReactNode } from 'react'
import { Icon, type SymbolName } from './primitives.tsx'
import { ConnectMark, Curve, Mails, rise } from './setup-scenes.tsx'

function Mark({ icon }: { icon: SymbolName }) {
  return (
    <span className="su-mark" aria-hidden="true">
      <Icon name={icon} />
    </span>
  )
}
function Ready() {
  return (
    <span className="su-mini ok" aria-hidden="true">
      <Icon name="check" />
    </span>
  )
}
// What a card or a tile leaves out, on request only.
function Tip({ text }: { text: string }) {
  return (
    <span className="su-tip" role="img" tabIndex={0} aria-label={text} title={text}>
      <Icon name="info" />
    </span>
  )
}

// Everything Connect delivers to this installation, one tile each.
export type ConnectTile = {
  id: 'seo' | 'answers' | 'texts' | 'agents' | 'mail'
  icon: SymbolName
  label: string
  text: string
  // Several suppliers behind one tile, each with a line of its own in place of the text.
  suppliers?: readonly { name: string; text: string }[]
  tip?: string | undefined
}
export function ConnectCard({
  title,
  text,
  tip,
  connected,
  preview = false,
  tiles,
  introduction,
  mails,
  note,
  refused = false,
  action,
}: {
  title: string
  text: string
  tip?: string | undefined
  connected: boolean
  // The tiles only show what Connect is made for. Nothing of it is confirmed.
  preview?: boolean
  introduction?: string | undefined
  tiles: readonly ConnectTile[]
  mails: readonly string[]
  note: string
  // The note says why connecting failed.
  refused?: boolean
  action: ReactNode
}) {
  return (
    <section
      className={
        'su-card solo ' +
        (tiles.length > 2 ? 'all' : 'some') +
        (connected ? ' on' : preview ? ' preview' : '')
      }
      data-tiles={tiles.length}
    >
      <header>
        <ConnectMark big />
        <div>
          <strong>
            {title}
            {tip && <Tip text={tip} />}
          </strong>
          <small>{text}</small>
        </div>
        {connected ? <Ready /> : <i className="su-dot" aria-hidden="true" />}
      </header>
      {introduction ? (
        <p className="su-intro">{introduction}</p>
      ) : (
        <ul>
          {tiles.map((tile) => (
            <li key={tile.id} data-use={preview ? undefined : tile.id}>
              <div>
                <Icon name={tile.icon} />
                <strong>{tile.label}</strong>
                {tile.tip && <Tip text={tile.tip} />}
              </div>
              {tile.suppliers?.length ? (
                tile.suppliers.map(({ name, text }) => (
                  <small key={name} className="su-supplier">
                    <b>{name}</b> <span>{text}</span>
                  </small>
                ))
              ) : (
                <small>{tile.text}</small>
              )}
              <span className="su-art" aria-hidden="true">
                <TileArt id={tile.id} mails={mails} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <footer>
        <span role={refused ? 'alert' : undefined} className={refused ? 'su-refused' : undefined}>
          {note}
        </span>
        {action}
      </footer>
    </section>
  )
}
function TileArt({ id, mails }: { id: ConnectTile['id']; mails: readonly string[] }) {
  switch (id) {
    case 'seo':
      return <Curve points={rise} tone="search-clicks" />
    case 'answers':
      return (
        <span className="su-lines">
          {[88, 64, 76].map((share) => (
            <span key={share}>
              <u style={{ width: share * 0.45 + '%' }} />
              <u className="a" style={{ width: share * 0.5 + '%' }} />
            </span>
          ))}
        </span>
      )
    case 'texts':
      return (
        <span className="su-reply">
          <span className="su-stars">
            {[1, 2, 3, 4, 5].map((star) => (
              <Icon key={star} name="star" />
            ))}
          </span>
          <span className="su-answer">
            <u style={{ width: '92%' }} />
            <u style={{ width: '58%' }} />
          </span>
        </span>
      )
    case 'agents':
      return (
        <span className="su-ticks">
          {[82, 64, 74].map((share, index) => (
            <span key={share}>
              <i className={index === 2 ? 'now' : undefined}>{index < 2 && <Icon name="check" />}</i>
              <u style={{ width: share + '%' }} />
            </span>
          ))}
        </span>
      )
    case 'mail':
      return <Mails lines={mails} />
  }
}

// One source with what delivers it: one line each with the recommended access first, small ones below.
export type SourceEntry = {
  label: string
  text: string
  // Without a symbol it is Connect.
  icon?: SymbolName | undefined
  tip?: string | undefined
  on: boolean
  action: ReactNode
}
export function SourceRow({ entry, next = false }: { entry: SourceEntry; next?: boolean }) {
  return (
    <div className={'su-source' + (entry.on ? ' on' : next ? ' best' : '')}>
      {entry.icon ? <Mark icon={entry.icon} /> : <ConnectMark />}
      <div>
        <strong>
          {entry.label}
          {entry.tip && <Tip text={entry.tip} />}
        </strong>
        <small>{entry.text}</small>
      </div>
      {entry.action}
      {entry.on && <Ready />}
    </div>
  )
}
// The other ways stand in one small line below the card of Connect.
export const OwnLine = ({ children }: { children: ReactNode }) => (
  <div className="su-below">{children}</div>
)
export function QuietWay({
  icon,
  label,
  text,
  open,
}: {
  icon: SymbolName
  label: string
  text?: string
  open: () => void
}) {
  return (
    <button type="button" className="su-small" onClick={open}>
      <Icon name={icon} />
      <span>{label}</span>
      {text && <small>{text}</small>}
      <Icon name="next" />
    </button>
  )
}
export function SourceCard({
  id,
  icon,
  label,
  text,
  ready,
  next,
  pick,
  entries,
  more = [],
  note,
}: {
  id: 'seo' | 'ai' | 'mail'
  icon: SymbolName
  label: string
  // Stands where nothing can be chosen.
  text?: string | undefined
  ready: boolean
  // The next thing to do stands on this card.
  next: boolean
  pick?: ReactNode
  entries: readonly SourceEntry[]
  more?: readonly { id: string; label: string; icon: SymbolName; on: boolean; open: () => void }[]
  note?: { icon: SymbolName; text: string } | undefined
}) {
  return (
    <section
      className={'su-card src' + (ready ? ' on' : next ? ' next' : '') + (pick ? '' : ' alone')}
      data-source={id}
      aria-label={label}
    >
      <header>
        <Mark icon={icon} />
        <div>
          <strong>{label}</strong>
          {text && <small>{text}</small>}
        </div>
        {pick ?? (ready && <Ready />)}
      </header>
      <div className="su-choice">
        {entries.map((entry) => (
          <SourceRow key={entry.label} entry={entry} />
        ))}
        {more.length > 0 && (
          <div className="su-more-sources">
            {more.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={'su-small' + (entry.on ? ' on' : '')}
                onClick={entry.open}
              >
                <Icon name={entry.icon} />
                <span>{entry.label}</span>
                <Icon name={entry.on ? 'check' : 'next'} />
              </button>
            ))}
          </div>
        )}
        {note && (
          <p className="su-kept">
            <Icon name={note.icon} />
            <span>{note.text}</span>
          </p>
        )}
      </div>
    </section>
  )
}

// Connections in a list, each with its own button.
export type SetupLink = {
  id: string
  icon: SymbolName
  label: string
  text: string
  on: boolean
  // The next thing to do.
  next?: boolean
  action: ReactNode
}
export function SetupLinks({ rows }: { rows: readonly SetupLink[] }) {
  return (
    <ul className={'su-ways n' + rows.length}>
      {rows.map((row) => (
        <li key={row.id} className={'su-source tall' + (row.on ? ' on' : row.next ? ' best' : '')}>
          <Mark icon={row.icon} />
          <div>
            <strong>{row.label}</strong>
            <small>{row.text}</small>
          </div>
          {row.action}
          {row.on && <Ready />}
        </li>
      ))}
    </ul>
  )
}
