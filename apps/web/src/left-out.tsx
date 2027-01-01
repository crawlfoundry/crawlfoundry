import { usePage } from './context.ts'
import './left-out.css'

// What a change of several rows left as it was, one line for every reason. The names are shortened,
// so a window with it never scrolls.
export type LeftReason = { reason: string; names: string[] }
const named = 3

export function LeftOut({ groups }: { groups: LeftReason[] }) {
  const { t } = usePage()
  return (
    <ul className="left-out">
      {groups.map(({ reason, names }) => (
        <li key={reason}>
          <strong>{reason}</strong>
          <span className="sub">
            {names.slice(0, named).map((name, i) => (
              <span key={i}>
                {i > 0 && ', '}
                <bdi>{name}</bdi>
              </span>
            ))}
            {names.length > named && ' ' + t('kfAndMore', { count: names.length - named })}
          </span>
        </li>
      ))}
    </ul>
  )
}

// Rows with the same reason share a line.
export const byReason = (rows: readonly { reason: string; name: string }[]): LeftReason[] =>
  [...Map.groupBy(rows, (row) => row.reason)].map(([reason, some]) => ({
    reason,
    names: some.map((row) => row.name),
  }))
