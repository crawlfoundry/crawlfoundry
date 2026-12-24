// One part of an offer: switched on or off with its price. Styled in checks.css.
export function CheckTile({
  checked,
  name,
  price,
  hint,
  disabled,
  change,
}: {
  checked: boolean
  name: string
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
      <strong>{name}</strong>
      {hint && <span className="sub">{hint}</span>}
    </label>
  )
}
