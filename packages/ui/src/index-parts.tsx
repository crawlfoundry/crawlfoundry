import { Icon } from './primitives.tsx'

// Filters shown as data: the parts of a bar, the rows of its legend and tiles for
// changes. A press sets the filter, a second press on the active one clears it.
export type Pick<T extends string> = {
  id: T
  label: string
  // Shown value, and the whole it is part of while another filter narrows it.
  value: string
  of?: string | undefined
  count: number
}

// The bar repeats the legend below it, which carries the names and the keyboard.
export function PickBar<T extends string>({
  parts,
  active,
  pick,
}: {
  parts: Pick<T>[]
  active: readonly T[] | undefined
  pick: (id: T) => void
}) {
  return (
    <div className="ix-bar" aria-hidden="true">
      {parts.map((part) =>
        part.count > 0 ? (
          <button
            key={part.id}
            type="button"
            tabIndex={-1}
            data-state={part.id}
            data-off={active ? !active.includes(part.id) : undefined}
            style={{ flexGrow: part.count }}
            title={part.label + ': ' + part.value}
            onClick={() => pick(part.id)}
          >
            <i />
          </button>
        ) : null,
      )}
    </div>
  )
}

export function PickList<T extends string>({
  label,
  items,
  active,
  pick,
}: {
  label: string
  items: Pick<T>[]
  active: T | undefined
  pick: (id: T) => void
}) {
  return (
    <ul className="ix-legend" aria-label={label}>
      {items.map((item) => {
        const on = active === item.id
        return (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={on}
              disabled={!item.count && !on}
              onClick={() => pick(item.id)}
            >
              <i className="ix-key" data-state={item.id} />
              <span>{item.label}</span>
              <b>{item.value}</b>
              {item.of && <small>{item.of}</small>}
              <Icon name={on ? 'close' : 'filter'} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export function PickTiles<T extends string>({
  label,
  items,
  active,
  pick,
}: {
  label: string
  items: Pick<T>[]
  active: T | undefined
  pick: (id: T) => void
}) {
  return (
    <div className="ix-tiles" role="group" aria-label={label}>
      {items.map((item) => {
        const on = active === item.id
        return (
          <button
            key={item.id}
            type="button"
            data-move={item.id}
            aria-pressed={on}
            disabled={!item.count && !on}
            onClick={() => pick(item.id)}
          >
            <b>
              {item.value}
              {item.of && <small> {item.of}</small>}
            </b>
            <span>{item.label}</span>
            <Icon name={on ? 'close' : 'filter'} />
          </button>
        )
      })}
    </div>
  )
}

// Gains above the line, losses below it, one column per day.
export function MoveChart({
  label,
  days,
  from,
  to,
}: {
  label: string
  days: { key: string; up: number; down: number; title: string }[]
  from: string
  to: string
}) {
  const most = Math.max(1, ...days.flatMap((day) => [day.up, day.down]))
  return (
    <div className="ix-chart" role="img" aria-label={label}>
      <div className="ix-days">
        {days.map((day) => (
          <span key={day.key} title={day.title}>
            <i className="up" style={{ height: (50 * day.up) / most + '%' }} />
            <i className="down" style={{ height: (50 * day.down) / most + '%' }} />
          </span>
        ))}
      </div>
      <div className="ix-axis sub">
        <span>{from}</span>
        <span>{to}</span>
      </div>
    </div>
  )
}

export function RoundBar({ label, done, total }: { label: string; done: number; total: number }) {
  return <progress className="ix-round" aria-label={label} value={done} max={Math.max(1, total)} />
}
