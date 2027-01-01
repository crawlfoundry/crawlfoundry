import type { ReactNode } from 'react'
import { Icon, type SymbolName } from './primitives.tsx'

export type MailLine = {
  key: string
  icon: SymbolName
  name: string
  text: string
  who: ReactNode
  // null: nothing leaves by email and the small screen drops the cell.
  today: ReactNode
}

// Which emails leave, who sends them and how many did today.
export function MailTable({
  caption,
  heads,
  lines,
}: {
  caption: string
  heads: readonly [what: string, who: string, today: string]
  lines: MailLine[]
}) {
  return (
    <table className="ma-list">
      <caption className="sr">{caption}</caption>
      <thead>
        <tr>
          {heads.map((head) => (
            <th key={head} scope="col">
              {head}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {lines.map(({ key, icon, name, text, who, today }) => (
          <tr key={key} className={today === null ? 'ma-rest' : undefined}>
            <th scope="row">
              <div className="ma-what">
                <Icon name={icon} />
                <span>
                  <strong>{name}</strong>
                  <span className="sub">{text}</span>
                </span>
              </div>
            </th>
            <td>{who}</td>
            <td>{today ?? <span className="sub">–</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function MailSender({ own, name }: { own: boolean; name: string }) {
  return (
    <span className="ma-who">
      {own ? <Icon name="mail" /> : <span className="brand-mark" aria-hidden="true" />}
      {name}
    </span>
  )
}

export function MailCount({
  value,
  of,
  share,
  own,
  peers,
  title,
}: {
  value: string
  of?: string
  // Percent of the limit, 100 stops the sending.
  share?: number
  own?: number
  peers?: string
  title?: string | undefined
}) {
  const tone = share === undefined || share < 80 ? '' : share < 100 ? ' warn' : ' bad'
  return (
    <span className={'ma-count' + tone} title={title}>
      <span>
        <b>{value}</b> {of}
      </span>
      {peers && <small>{peers}</small>}
      {share !== undefined && (
        <span className="tone-meter" aria-hidden="true">
          <i style={{ width: share + '%' }}>
            <span style={{ width: (share ? (100 * (own ?? share)) / share : 0) + '%' }} />
          </i>
        </span>
      )}
    </span>
  )
}
