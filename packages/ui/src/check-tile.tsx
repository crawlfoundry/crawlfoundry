import { ShortName } from './tool-parts.tsx'

// One part of an offer: switched on or off with its price. Styled in checks.css.
export function CheckTile({
  checked,
  name,
  short,
  price,
  hint,
  disabled,
  change,
}: {
  checked: boolean
  name: string
  // Stands for a long name, which stays the tooltip.
  short?: string | undefined
  price: string
  hint?: string | undefined
  disabled?: boolean | undefined
  change: () => void
}) {
  return (
    <label className={'dc-tile' + (checked ? ' on' : '')}>
      <span className="head">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={change} />
        <b>{price}</b>
      </span>
      <strong>
        <ShortName name={name} short={short} />
      </strong>
      {hint && <span className="sub">{hint}</span>}
    </label>
  )
}
