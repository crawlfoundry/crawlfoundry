import { Icon, type SymbolName } from './primitives.tsx'
import {
  ConnectMark,
  CrawlScene,
  Door,
  Paper,
  type LegalPage,
  type PictureWords,
} from './setup-scenes.tsx'

export { SetupWay, type SetupPart } from './setup-way.tsx'
export type { PictureWord, PictureWords } from './setup-scenes.tsx'

export type SetupTileArt =
  | { kind: 'modules'; items: { icon: SymbolName; on: boolean }[] }
  | { kind: 'lamps'; items: { icon: SymbolName; state: 'on' | 'off' | 'bad' }[] }
  // Without a symbol it comes from Connect.
  | {
      kind: 'slots'
      // The short name stands where the full one does not fit.
      items: {
        label: string
        short?: string
        text: string
        on: boolean
        icon?: SymbolName | undefined
      }[]
    }
  | { kind: 'door'; access: 'closed' | 'code' | 'approval'; words: PictureWords }
  | { kind: 'papers'; items: { page: LegalPage; on: boolean }[] }
  | { kind: 'site'; on: boolean }
export type SetupTile<T extends string> = {
  id: T
  label: string
  // What applies, in one line.
  fact: string
  ready: boolean
  art: SetupTileArt
}

// What applies in this installation. Every tile opens its page. They close the first setup and
// stay in the settings of the operator, where they are a little smaller.
export function SetupBoard<T extends string>({
  tiles,
  open,
  compact = false,
}: {
  tiles: readonly SetupTile<T>[]
  open: (id: T) => void
  compact?: boolean
}) {
  return (
    <div className={'su-board' + (compact ? ' compact' : '')} data-tiles={tiles.length}>
      {tiles.map((tile) => (
        <button
          key={tile.id}
          type="button"
          className={'su-tile' + (tile.ready ? '' : ' open')}
          data-tile={tile.id}
          onClick={() => open(tile.id)}
        >
          <span className="su-tile-head">
            <strong>{tile.label}</strong>
            {tile.ready ? (
              <span className="su-tile-ok">
                <Icon name="check" />
              </span>
            ) : (
              <Icon name="next" />
            )}
          </span>
          <span className="su-tile-art" aria-hidden="true">
            <Art art={tile.art} />
          </span>
          <small>{tile.fact}</small>
        </button>
      ))}
    </div>
  )
}
function Art({ art }: { art: SetupTileArt }) {
  switch (art.kind) {
    case 'modules':
      return (
        <span className="su-lit">
          {art.items.map(({ icon, on }, index) => (
            <i key={index} className={on ? 'on' : undefined}>
              <Icon name={icon} />
            </i>
          ))}
        </span>
      )
    case 'lamps':
      return (
        <span className={'su-lamps n' + art.items.length}>
          {art.items.map(({ icon, state }, index) => (
            <i key={index} className={state}>
              <Icon name={icon} />
            </i>
          ))}
        </span>
      )
    case 'slots':
      return (
        <span className={'su-slots n' + art.items.length}>
          {art.items.map(({ icon, label, short, text, on }) => (
            <span key={label} className={on ? 'on' : undefined}>
              {icon ? (
                <span className="su-slot-mark">
                  <Icon name={icon} />
                </span>
              ) : (
                <ConnectMark />
              )}
              <span>
                <b className={short && 'su-long'}>{label}</b>
                {short && <b className="su-short">{short}</b>}
                <small>{text}</small>
              </span>
            </span>
          ))}
        </span>
      )
    case 'door':
      return <Door access={art.access} words={art.words} />
    case 'papers':
      return (
        <span className="su-papers">
          {art.items.map(({ page, on }) => (
            <Paper key={page} page={page} on={on} />
          ))}
        </span>
      )
    case 'site':
      return (
        <span className={'su-site' + (art.on ? ' on' : '')}>
          <CrawlScene />
        </span>
      )
  }
}
